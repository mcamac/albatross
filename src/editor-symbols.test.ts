import { expect, test } from "bun:test";
import { analyzeSymbols } from "./editor-symbols";
import { run } from "./language";

test("resolves shadowed parameters, locals, reassignment, and recursive definitions", () => {
  const source = `x <- 1
f = (x -> let y = x in y == 0 ? x : f(y - 1))
x = 4
f(x)`;
  const { definitions, references } = analyzeSymbols(source);
  const at = (fragment: string, shift = 0) => source.indexOf(fragment) + shift;
  expect(definitions.get(at("(x", 1))?.kind).toBe("parameter");
  expect(references.get(at("= x", 2))?.offset).toBe(at("(x", 1));
  expect(references.get(at("in y", 3))?.offset).toBe(at("let y", 4));
  expect(references.get(at(": f(", 2))?.offset).toBe(at("f ="));
  expect(references.get(at("\nf(x)", 3))?.offset).toBe(at("x = 4"));
});

test("keeps definitions from the complete statements before an unfinished edit", () => {
  const { definitions, references } = analyzeSymbols("x <- 1\ny <- x + 2\nz <- (");
  expect(definitions.get(0)?.name).toBe("x");
  expect(references.get(12)?.offset).toBe(0);
});

test("resolves with update keys and values and records the previous value for hover", () => {
  const source = "key = 'a'\ndelta = 2\n{'a': 1} with { [key] = _ + delta }";
  const { references } = analyzeSymbols(source);
  expect(references.get(source.indexOf("[key]") + 1)?.name).toBe("key");
  expect(references.get(source.lastIndexOf("delta"))?.name).toBe("delta");
  const result = run(source, "", true);
  expect(result.output).toBe('{"a": 3}');
  expect(result.trace?.editor.reads.find(read => read.offset === source.indexOf("_"))?.value.value).toBe("1");
});

test("debug values preserve the occurrence and latest callback observation", () => {
  const source = `x <- 2
f <- n -> let total <- n + x in total
before <- f(1)
x <- 9
[1, 3] | $f`;
  const result = run(source, "", true);
  expect(result.output).toBe("[10, 12]");
  const trace = result.trace!.editor;
  const definition = (fragment: string) => trace.definitions.find(item => item.offset === source.indexOf(fragment));
  const read = (fragment: string, shift = 0) => trace.reads.find(item => item.offset === source.indexOf(fragment) + shift);
  expect(definition("x <- 2")?.value.value).toBe("2");
  expect(definition("x <- 9")?.value.value).toBe("9");
  expect(definition("n ->")?.value.value).toBe("3");
  expect(definition("total <-")?.value.value).toBe("12");
  expect(read("+ x", 2)).toMatchObject({ definition: source.indexOf("x <- 9"), value: { value: "9" } });
  expect(read("in total", 3)?.value.value).toBe("12");
  expect(trace.stages.find(stage => stage.offset === source.indexOf("| $f") + 2)?.outputs[0].value).toBe("[10, 12]");
  expect(trace.output).toMatchObject({ end: source.length, values: [{ value: "[10, 12]" }] });
});

test("nested debug previews show representative items and stay within their display budgets", () => {
  const source = "c <- input | lines | $(l -> l | groups(len(l) // 2))\nc";
  const result = run(source, "vJrwpWtwJgWrhcsFMMfFFhFp\n".repeat(300), true);
  const sample = result.trace!.bindings[0].value;
  expect(sample.type).toBe("List · 300");
  expect(sample.inline).toMatch(/^300 items · \[\[\["v", "J", …\], \["h", …\]\]/);
  expect(sample.inline!.endsWith("]")).toBe(true);
  expect(sample.inline!.length).toBeLessThanOrEqual(57);
  expect(sample.value).toContain('"v", "J", "r", "w"');
  expect(sample.value.length).toBeLessThanOrEqual(400);
});
