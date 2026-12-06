import { run } from "./language";

const [programPath, inputPath] = Bun.argv.slice(2);
if (!programPath) {
  console.error("Usage: bun run solve program.alb [input.txt]");
  process.exit(1);
}

try {
  const source = await Bun.file(programPath).text();
  const input = inputPath === undefined ? undefined : await Bun.file(inputPath).text();
  const result = run(source, input);
  if (result.ok) {
    console.log(result.output);
  } else {
    console.error([programPath, result.line, result.column].join(":") + ": " + result.message);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
