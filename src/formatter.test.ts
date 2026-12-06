import { expect, test } from "bun:test";
import { formatProgram } from "./formatter";
import { run } from "./language";

test("formats blocks, adds consistent spaces, and is idempotent", () => {
  const source = "  m={'count':1};x=m with{['count']=(_??0)+1,['new']=3}\n  x";
  const expected = [
    "m = {'count': 1};",
    "x = m with {",
    "  ['count'] = (_ ?? 0) + 1,",
    "  ['new'] = 3",
    "}",
    "x",
    "",
  ].join("\n");
  const formatted = formatProgram(source);
  expect(formatted.source).toBe(expected);
  const edited = [...formatted.changes].reverse().reduce((program, { from, to, insert }) =>
    program.slice(0, from) + insert + program.slice(to), source);
  expect(edited).toBe(expected);
  expect(formatProgram(expected).changes).toEqual([]);
  expect(run(expected).output).toBe(run(source).output);
});

test("wraps long pipelines without reflowing comments or literal contents", () => {
  const source = String.raw`-- literal | and [ stay here
input|replace(/\s+/, " ")|split(' ')|@!isEmpty|$int|@(10000000<_)|sort|sum -- total
`;
  const formatted = formatProgram(source).source;
  expect(formatted.startsWith("-- literal | and [ stay here\ninput\n  | replace(/\\s+/, \" \")\n  | split(' ')")).toBe(true);
  expect(formatted.endsWith("\n  | sum -- total\n")).toBe(true);
  expect(formatProgram(formatted).source).toBe(formatted);
  expect(run(formatted, "10000001  9 20000000").output).toBe("30000001");
});

test("preserves tight sections, slice syntax, unary minus, and separate statements", () => {
  const source = "a=['O','X']\n( a |count(=='O'),a[ 0 : 1 ], a ?[ 2 ],true ? [5- -2]: [] )\n [9]";
  const formatted = formatProgram(source).source;
  expect(formatted).toBe("a = ['O', 'X']\n(a | count(=='O'), a[0:1], a?[2], true ? [5 - -2] : [])\n[9]\n");
  expect(run(formatted).output).toBe("[9]");
});

test("reports invalid syntax before producing edits", () => {
  expect(() => formatProgram("value=[1,2\n")).toThrow("Expected ']'.");
});
