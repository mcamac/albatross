import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { adventDate, daysIn, firstAdventYear, type Progress } from "./advent-calendar";

type Options = {
  session?: string;
  contact?: string;
  cacheDir: string;
  fetch?: typeof fetch;
  requestGap?: number;
};

type Puzzle = { articles: string[]; solved: number; fetchedAt: number };

const aoc = "https://adventofcode.com";
const refreshInterval = 60_000;
const progressInterval = 15 * 60_000;

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

class AdventError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function articleText(html: string) {
  return html.replace(/<[^>]*>/g, " ").replace(/&(?:#39|#x27|apos);/gi, "'")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function parsePuzzle(html: string): Puzzle {
  const articles = Array.from(
    html.matchAll(/<article\b[^>]*\bclass=["'][^"']*\bday-desc\b[^"']*["'][^>]*>([\s\S]*?)<\/article>/gi),
    match => match[1],
  ).slice(0, 2);
  if (!articles.length) throw new AdventError(502, "Advent of Code did not return a puzzle statement.");
  const answered = [...html.matchAll(/Your puzzle answer was\s*<code>/gi)].length;
  const solved = /Both parts of this puzzle are complete/i.test(html) ? 2 : Math.max(answered, articles.length - 1);
  return { articles, solved: Math.min(2, solved), fetchedAt: Date.now() };
}

function parseAnswer(html: string) {
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  if (!article) throw new AdventError(502, "Advent of Code did not return an answer verdict. Check the official puzzle page.");
  const message = articleText(article);
  if (/that's the right answer/i.test(message)) return { status: "correct", message };
  if (/you gave an answer too recently|left to wait/i.test(message)) {
    const duration = message.match(/(?:(\d+)m\s*)?(?:(\d+)s\s*)?left to wait/i);
    const waitSeconds = Number(duration?.[1] ?? 0) * 60 + Number(duration?.[2] ?? 0) || 60;
    return { status: "wait", message, waitSeconds };
  }
  if (/that's not the right answer/i.test(message)) return { status: "incorrect", message };
  if (/right level|already complete/i.test(message)) return { status: "level", message };
  return { status: "unknown", message };
}

async function parseCalendar(year: number, html: string): Promise<Progress> {
  const days: Progress["days"] = Array(daysIn(year)).fill(null);
  const dayLink = new RegExp(`^/${year}/day/(\\d{1,2})$`);
  let signedIn = false;
  await new HTMLRewriter()
    .on("header .user", { element() { signedIn = true; } })
    .on(".calendar a[href]", {
      element(link) {
        const match = dayLink.exec(link.getAttribute("href") ?? "");
        if (!match) return;
        const day = Number(match[1]);
        if (day < 1 || day > days.length) return;
        const classes = (link.getAttribute("class") ?? "").split(/\s+/);
        days[day - 1] = classes.includes("calendar-verycomplete") ? 2 : classes.includes("calendar-complete") ? 1 : 0;
      },
    })
    .transform(new Response(html)).arrayBuffer();
  if (!signedIn) throw new AdventError(401, "Advent of Code requires a valid session to read your stars.");
  if (days.every(day => day === null)) throw new AdventError(502, "Advent of Code did not return a progress calendar.");
  return { year, days, fetchedAt: Date.now() };
}

export function createAdventHandler(options: Options) {
  const session = options.session?.trim() ?? "";
  const contact = options.contact?.trim() ?? "";
  const configured = /^[A-Za-z0-9_-]+$/.test(session) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
  const accountDir = join(options.cacheDir, createHash("sha256").update(session).digest("hex"));
  const pending = new Map<string, Promise<unknown>>();
  const upstream = options.fetch ?? fetch;
  let nextRequestAt = 0;
  let pipeline: Promise<unknown> = Promise.resolve();
  let submitting = false;
  let waitUntil = 0;

  async function request(path: string, form?: URLSearchParams) {
    const operation = pipeline.then(async () => {
      const delay = nextRequestAt - Date.now();
      if (delay > 0) await Bun.sleep(delay);
      nextRequestAt = Date.now() + (options.requestGap ?? 3000);
      const response = await upstream(aoc + path, {
        method: form ? "POST" : "GET",
        body: form?.toString(),
        headers: {
          "User-Agent": `Albatross private puzzle workspace (contact: ${contact})`,
          Cookie: `session=${session}`,
          ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 429) {
        const retry = response.headers.get("Retry-After");
        const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : 60;
        nextRequestAt = Math.max(nextRequestAt, Date.now() + seconds * 1000);
        throw new AdventError(429, "Advent of Code is rate-limiting requests. Wait before trying again.");
      }
      const redirect = response.status >= 300 && response.status < 400;
      const loginRedirect = redirect && /\/auth\/login(?:[/?#]|$)/i.test(response.headers.get("location") ?? "");
      const loginRequired = response.status === 400 && /please log in|log in to (?:submit|get your puzzle input)/i.test(await response.text());
      if (response.status === 401 || response.status === 403 || loginRedirect || loginRequired) {
        throw new AdventError(401, "Advent of Code requires a valid session. Update AOC_SESSION and restart the Bun server.");
      }
      if (form && (response.status === 400 || redirect)) {
        throw new AdventError(502, `Advent of Code did not return a submission verdict (HTTP ${response.status}). Check the official puzzle page before retrying.`);
      }
      if (response.status === 404) throw new AdventError(404, "This puzzle or input is unavailable on Advent of Code.");
      if (!response.ok) throw new AdventError(502, "Advent of Code returned an unexpected response. Try again later.");
      return { text: await response.text(), type: response.headers.get("content-type") ?? "" };
    });
    pipeline = operation.catch(() => {});
    return operation;
  }

  async function cache(path: string, content: string) {
    await mkdir(accountDir, { recursive: true, mode: 0o700 });
    const temporary = path + "." + crypto.randomUUID();
    try {
      await writeFile(temporary, content, { mode: 0o600 });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function cached(path: string) {
    try { return await readFile(path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  function once<T>(key: string, fetchData: () => Promise<T>): Promise<T> {
    const existing = pending.get(key);
    if (existing) return existing as Promise<T>;
    const promise = fetchData().finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }

  const progressFile = (year: number) => join(accountDir, `progress-${year}.json`);

  async function savedProgress(year: number): Promise<Progress | undefined> {
    const saved = await cached(progressFile(year));
    if (!saved) return;
    try {
      const snapshot = JSON.parse(saved) as Progress;
      if (snapshot?.year === year && Number.isFinite(snapshot.fetchedAt) &&
          Array.isArray(snapshot.days) && snapshot.days.length === daysIn(year) &&
          snapshot.days.every(day => day === null || day === 0 || day === 1 || day === 2)) return snapshot;
    } catch { /* Replace an unreadable progress snapshot on the next fetch. */ }
  }

  async function loadProgress(year: number, refresh: boolean) {
    const file = progressFile(year);
    const updating = pending.get(file + ":update");
    if (updating) await updating.catch(() => {});
    return once(file, async () => {
      const saved = await savedProgress(year);
      if (saved && Date.now() - saved.fetchedAt < (refresh ? refreshInterval : progressInterval)) return saved;
      try {
        const progress = await parseCalendar(year, (await request(`/${year}`)).text);
        await cache(file, JSON.stringify(progress));
        return progress;
      } catch (error) {
        if (saved) return { ...saved, stale: true };
        throw error;
      }
    });
  }

  async function markProgress(year: number, day: number, part: 1 | 2) {
    const file = progressFile(year);
    const refreshing = pending.get(file);
    await once(file + ":update", async () => {
      await refreshing?.catch(() => {});
      const snapshot = await savedProgress(year);
      if (snapshot && day <= snapshot.days.length && (snapshot.days[day - 1] ?? 0) < part) {
        snapshot.days[day - 1] = part;
        await cache(file, JSON.stringify(snapshot));
      }
    });
  }

  return async (req: Request) => {
    const url = new URL(req.url);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        req.headers.get("Sec-Fetch-Site") === "cross-site") {
      return json({ error: "This workspace is available on the local server." }, 403);
    }
    if (url.pathname === "/api/aoc/status" && req.method === "GET") return json({ configured });
    const progress = /^\/api\/aoc\/progress\/(20\d{2})$/.exec(url.pathname);
    if (progress || url.pathname === "/api/aoc/progress") {
      const latestYear = adventDate().year;
      const year = progress ? Number(progress[1]) : undefined;
      if (year !== undefined && (year < firstAdventYear || year > latestYear)) return json({ error: "Choose a released Advent of Code year." }, 404);
      if (req.method !== "GET") return json({ error: "Method not allowed." }, 405);
      if (!configured) return json({ error: "Set AOC_SESSION and AOC_CONTACT on the Bun server to see your progress." }, 503);
      try {
        if (year === undefined) {
          const snapshots = await Promise.all(Array.from(
            { length: latestYear - firstAdventYear + 1 }, (_, index) => savedProgress(latestYear - index),
          ));
          return json(snapshots.filter(snapshot => snapshot !== undefined));
        }
        return json(await loadProgress(year, url.searchParams.has("refresh")));
      } catch (error) {
        if (error instanceof AdventError) return json({ error: error.message }, error.status);
        return json({ error: "Could not load your Advent of Code progress." }, 502);
      }
    }
    const route = /^\/api\/aoc\/(20\d{2})\/(\d{1,2})(?:\/(input|answer))?$/.exec(url.pathname);
    if (!route || Number(route[1]) < 2015 || Number(route[2]) < 1 || Number(route[2]) > 25) {
      return json({ error: "Choose a valid Advent of Code year and day." }, 404);
    }
    const [, year, rawDay, action] = route;
    const day = Number(rawDay);
    const isAnswer = action === "answer";
    if (req.method !== (isAnswer ? "POST" : "GET")) return json({ error: "Method not allowed." }, 405);
    if (isAnswer && req.headers.get("Origin") !== url.origin) return json({ error: "Open the local Advent workspace to submit." }, 403);
    if (!configured) return json({ error: "Set AOC_SESSION and AOC_CONTACT on the Bun server, then restart it." }, 503);
    const base = `/${year}/day/${day}`;
    const puzzleFile = join(accountDir, `${year}-${day}.json`);

    try {
      if (action === "input") {
        const file = join(accountDir, `${year}-${day}.txt`);
        if (url.searchParams.has("cached")) return json({ input: await cached(file) ?? null });
        return json({ input: await once(file, async () => {
          const saved = await cached(file);
          if (saved !== undefined) return saved;
          const input = await request(base + "/input");
          if (!input.type.startsWith("text/plain") || !input.text.length) {
            throw new AdventError(502, "Advent of Code did not return plain-text puzzle input.");
          }
          await cache(file, input.text);
          return input.text;
        }) });
      }

      if (!isAnswer) {
        const saved = await cached(puzzleFile);
        if (saved) {
          try {
            const puzzle = JSON.parse(saved) as Puzzle;
            if (!url.searchParams.has("refresh") || Date.now() - puzzle.fetchedAt < refreshInterval) {
              return json(puzzle);
            }
          } catch { /* Replace an unreadable cache entry at the next fetch. */ }
        }
        return json(await once(puzzleFile, async () => {
          const puzzle = parsePuzzle((await request(base)).text);
          await cache(puzzleFile, JSON.stringify(puzzle));
          return puzzle;
        }));
      }

      if (!req.headers.get("Content-Type")?.startsWith("application/json")) {
        return json({ error: "Expected a JSON answer." }, 400);
      }
      let body: { part?: unknown; answer?: unknown } | undefined;
      try { body = JSON.parse(await req.text()); } catch { /* Invalid input is handled below. */ }
      if (!body || (body.part !== 1 && body.part !== 2) || typeof body.answer !== "string" ||
          !/^[^\s\u0000-\u001f\u007f]{1,256}$/.test(body.answer)) {
        return json({ error: "Choose a part and enter a single answer without spaces." }, 400);
      }
      if (submitting) return json({ error: "An answer is already being submitted." }, 409);
      if (waitUntil > Date.now()) {
        const waitSeconds = Math.ceil((waitUntil - Date.now()) / 1000);
        return json({ status: "wait", waitSeconds, message: `Advent of Code asked you to wait ${waitSeconds}s.` });
      }
      submitting = true;
      try {
        const form = new URLSearchParams({ level: String(body.part), answer: body.answer });
        const result = parseAnswer((await request(base + "/answer", form)).text);
        if (result.waitSeconds) waitUntil = Date.now() + result.waitSeconds * 1000;
        if (result.status === "correct") await markProgress(Number(year), day, body.part).catch(() => {});
        if (result.status === "correct" || result.status === "level") {
          await pending.get(puzzleFile)?.catch(() => {});
          await rm(puzzleFile, { force: true }).catch(() => {});
        }
        return json(result);
      } finally {
        submitting = false;
      }
    } catch (error) {
      if (error instanceof AdventError) return json({ error: error.message }, error.status);
      return json({ error: "Could not reach Advent of Code or write the private cache. Try again." }, 502);
    }
  };
}
