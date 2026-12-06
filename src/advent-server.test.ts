import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdventHandler } from "./advent-server";

const origin = "http://127.0.0.1:3210";

function submit(upstream: (request: Request) => Response | Promise<Response>) {
  const handler = createAdventHandler({
    session: "fixture",
    contact: "fixture@example.com",
    cacheDir: "/tmp/albatross-unused-cache",
    fetch: (async (url, init) => upstream(new Request(url, init))) as typeof fetch,
  });
  return handler(new Request(origin + "/api/aoc/2022/1/answer", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ part: 1, answer: "+42" }),
  }));
}

test("forwards an answer as an explicitly encoded form", async () => {
  const response = await submit(async request => {
    expect(request.url).toBe("https://adventofcode.com/2022/day/1/answer");
    expect(request.headers.get("Content-Type")).toBe("application/x-www-form-urlencoded");
    expect(request.headers.get("Cookie")).toBe("session=fixture");
    expect(request.method).toBe("POST");
    expect(await request.text()).toBe("level=1&answer=%2B42");
    return new Response("<article>That's not the right answer.</article>");
  });
  expect(await response.json()).toMatchObject({ status: "incorrect" });
});

test("separates submission failures from login failures", async () => {
  const rejected = await submit(() => new Response("Bad request", { status: 400 }));
  expect(rejected.status).toBe(502);
  expect(await rejected.json()).toMatchObject({ error: expect.stringContaining("HTTP 400") });

  const login = await submit(() => new Response("Please log in to submit.", { status: 400 }));
  expect(login.status).toBe(401);
  expect(await login.json()).toMatchObject({ error: expect.stringContaining("restart the Bun server") });
});

test("restores real input across server restarts without fetching on a cache miss", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "albatross-input-test-"));
  let requests = 0;
  const handlerFor = (session: string) => createAdventHandler({
    session, cacheDir, contact: "fixture@example.com",
    fetch: (async () => {
      requests++;
      return new Response("fixture input\n", { headers: { "Content-Type": "text/plain" } });
    }) as typeof fetch,
  });
  const input = (day: number, cached = true) => new Request(origin + `/api/aoc/2022/${day}/input` + (cached ? "?cached=1" : ""));
  try {
    const first = handlerFor("account_one");
    expect(await (await first(input(1))).json()).toEqual({ input: null });
    expect(requests).toBe(0);
    await first(input(1, false));

    const restarted = handlerFor("account_one");
    expect(await (await restarted(input(1))).json()).toEqual({ input: "fixture input\n" });
    expect(await (await restarted(input(2))).json()).toEqual({ input: null });
    expect(await (await handlerFor("account_two")(input(1))).json()).toEqual({ input: null });
    expect(requests).toBe(1);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("caches one authenticated calendar per year and records correct submissions", async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), "albatross-progress-test-"));
  const upstream: string[] = [];
  const handlerFor = (session: string) => createAdventHandler({
    session, cacheDir, contact: "fixture@example.com", requestGap: 0,
    fetch: (async (url, init) => {
      const request = new Request(url, init);
      const path = new URL(request.url).pathname;
      upstream.push(path);
      if (path.endsWith("/answer")) return new Response("<article>That's the right answer!</article>");
      const signedIn = request.headers.get("Cookie") === "session=account_one";
      return new Response(`
        <header>${signedIn ? '<div class="user">Fixture</div>' : ""}</header>
        <pre class="calendar">
          <a href="${path}/day/1" class="calendar-day1 calendar-verycomplete">01</a>
          <a class="calendar-complete calendar-day2" href="${path}/day/2">02</a>
          <a href="${path}/day/3">03</a>
        </pre>`);
    }) as typeof fetch,
  });
  const calendar = (year: number, query = "") => new Request(origin + `/api/aoc/progress/${year}` + query);
  try {
    const first = handlerFor("account_one");
    const results = await Promise.all([first(calendar(2022)), first(calendar(2022))]);
    expect(results.map(result => result.status)).toEqual([200, 200]);
    const { days } = await results[0].json();
    expect(days.length).toBe(25);
    expect(days.slice(0, 5)).toEqual([2, 1, 0, null, null]);
    expect(upstream).toEqual(["/2022"]);

    const restarted = handlerFor("account_one");
    const overview = new Request(origin + "/api/aoc/progress");
    expect(await (await restarted(overview)).json()).toMatchObject([{ year: 2022 }]);
    expect(await (await handlerFor("account_two")(overview)).json()).toEqual([]);
    expect((await restarted(calendar(2022, "?refresh=1"))).status).toBe(200);
    expect(upstream).toEqual(["/2022"]);
    await restarted(new Request(origin + "/api/aoc/2022/2/answer", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ part: 2, answer: "42" }),
    }));
    expect((await (await restarted(calendar(2022))).json()).days.slice(0, 4)).toEqual([2, 2, 0, null]);
    expect((await restarted(calendar(2021))).status).toBe(200);
    expect((await handlerFor("account_two")(calendar(2022))).status).toBe(401);
    expect(upstream).toEqual(["/2022", "/2022/day/2/answer", "/2021", "/2022"]);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});
