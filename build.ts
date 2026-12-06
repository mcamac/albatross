import { relative, resolve } from "node:path";
import { reference, run } from "./src/language";
import { createAdventHandler } from "./src/advent-server";

const referenceRows = reference.map(({ name, signature, description, example }) => {
  const escape = Bun.escapeHTML;
  const cells = `<tr id="builtin-${escape(name)}"><td><code>${escape(signature)}</code></td><td>${escape(description)}`;
  if (!example) return cells + "</td></tr>";
  const result = run(example.source, example.input);
  if (!result.ok || result.output !== example.output) {
    throw new Error("Reference example failed: " + example.source + "\n" + (result.ok ? result.output : result.message));
  }
  const input = example.input === undefined ? "" : `<br>Input <code>${escape(example.input)}</code>`;
  return cells + `<br><code>${escape(example.source)}</code>${input}<br>Result <code>${escape(result.output)}</code></td></tr>`;
}).join("\n");

const outdir = resolve("dist");
const bundles = await Promise.all([
  Bun.build({
    entrypoints: ["index.html", "reference.html", "advent.html", "progress.html"],
    external: ["./assets/vercel-brand.css"],
    target: "browser",
    minify: true,
    outdir,
    plugins: [{
      name: "albatross-reference",
      setup(build) {
        build.onLoad({ filter: /[\\/]reference\.html$/ }, async ({ path }) => ({
          contents: (await Bun.file(path).text()).replace("<!-- BUILTIN_STAGES -->", () => referenceRows),
          loader: "html",
        }));
      },
    }],
  }),
  Bun.build({
    entrypoints: ["src/worker.ts"],
    naming: "runner.js",
    target: "browser",
    minify: true,
    outdir,
  }),
]);

// Serve the published stylesheet verbatim and include each font's license.
const assets = ["assets/vercel-brand.css", "assets/geist-OFL.txt", "assets/geist-mono-OFL.txt"];
await Promise.all(assets.map(path => Bun.write(resolve(outdir, path), Bun.file(path))));
const files = [...bundles.flatMap(bundle => bundle.outputs.map(output => relative(outdir, output.path))), ...assets];

if (Bun.argv.includes("--serve")) {
  const routes = new Map(files.map(path => ["/" + path, Bun.file(resolve(outdir, path))]));
  const advent = createAdventHandler({
    session: Bun.env.AOC_SESSION,
    contact: Bun.env.AOC_CONTACT,
    cacheDir: resolve(".aoc-cache"),
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(Bun.env.PORT ?? 3210),
    maxRequestBodySize: 4096,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/api/aoc/")) return advent(request);
      const file = routes.get(path === "/" ? "/index.html" : path);
      return file ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });
  console.log("Albatross is running at " + server.url);
} else {
  console.log("Built " + files.length + " files in " + outdir);
}
