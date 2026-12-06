import { lexemes, parse, type LayoutHints } from "./syntax";

const lineWidth = 88;
const indent = "  ";
const openers = new Map([["(", ")"], ["[", "]"], ["?[", "]"], ["{", "}"]]);
const closers = new Set(openers.values());

type Token = ReturnType<typeof tokens>[number];
type Edit = { from: number; to: number; insert: string };
type Scope = { open: number; start: number; pipes: number[]; separators: number[]; wrapsPipe: boolean };

function tokens(source: string) {
  return [...lexemes(source)].filter(token => token.text && !/^\s/.test(token.text));
}

function spacing(left: Token, right: Token, hints: LayoutHints) {
  const a = left.text;
  const b = right.text;
  if (b.startsWith("--")) return " ";
  if (closers.has(b) || b === "," || b === ";") return "";
  if (openers.has(a)) return "";
  // Keep adjacent operators from becoming a comment, range, or combined modifier.
  if (a.endsWith("-") && b.startsWith("-") || a.endsWith(".") && b.startsWith(".") ||
      a === "$" && b.startsWith("@") || a === "." && /^[+*/%^<>=!-]/.test(b)) return " ";
  if (hints.tightBefore.has(right.offset) || hints.tightAfter.has(left.offset)) return "";
  if (b === ":" && !hints.ternaryColons.has(right.offset)) return "";
  if (a === ".." || a === "..<" || b === ".." || b === "..<") return "";
  return " ";
}

function isPipe(token: Token, hints: LayoutHints) {
  return (token.text === "|" || token.text === "?|") && !hints.pipelineStarts.has(token.offset);
}

function lineBreaks(input: Token[], spaces: string[], hints: LayoutHints, statementEnds: Set<number>) {
  const breaks = new Set<number>();
  const widths = [0];
  for (const [i, token] of input.entries()) widths.push(widths[i] + token.text.length + spaces[i].length);
  const makeScope = (open: number): Scope => ({ open, start: open + 1, pipes: [], separators: [], wrapsPipe: false });
  const scopes = [makeScope(-1)];

  function finishSegment(scope: Scope, end: number) {
    if (scope.pipes.length && widths[end] - widths[scope.start] + (scopes.length - 1) * indent.length > lineWidth) {
      for (const pipe of scope.pipes) breaks.add(pipe);
      scope.wrapsPipe = true;
    }
    scope.pipes = [];
    scope.start = end + 1;
  }

  for (const [i, token] of input.entries()) {
    const scope = scopes[scopes.length - 1];
    if (openers.has(token.text)) {
      scopes.push(makeScope(i));
    } else if (closers.has(token.text)) {
      finishSegment(scope, i);
      const block = hints.blocks.has(input[scope.open].offset);
      const wide = widths[i + 1] - widths[scope.open] + (scopes.length - 2) * indent.length > lineWidth;
      if (i > scope.open + 1 && (block || scope.wrapsPipe || wide && scope.separators.length)) {
        breaks.add(scope.open + 1);
        breaks.add(i);
        for (const separator of scope.separators) breaks.add(separator + 1);
      }
      scopes.pop();
    } else if (token.text === "," || token.text === ";" || token.text === "->" || token.text === "=" || token.text === "<-") {
      finishSegment(scope, i);
      if (token.text === "," || token.text === ";") scope.separators.push(i);
      if (token.text === ";" && scopes.length === 1) breaks.add(i + 1);
    } else if (isPipe(token, hints)) {
      scope.pipes.push(i);
    }
    if (scopes.length === 1 && statementEnds.has(token.offset + token.text.length)) {
      finishSegment(scopes[0], i + 1);
      scopes[0].start = i + 1;
    }
  }
  return breaks;
}

function render(source: string, input: Token[], spaces: string[], hints: LayoutHints, breaks: Set<number>) {
  const parts: string[] = [];
  const frames: number[] = [];
  let lineIndent = 0;
  for (const [i, token] of input.entries()) {
    const previous = input[i - 1];
    const gap = previous ? source.slice(previous.offset + previous.text.length, token.offset) : "";
    const newlines = gap.match(/\r\n|[\r\n]/g)?.length ?? 0;
    const closingIndent = closers.has(token.text) ? frames.pop() : undefined;
    const bodyIndent = (frames.at(-1) ?? -1) + 1;
    if (previous && (newlines || breaks.has(i) && !token.text.startsWith("--"))) {
      lineIndent = closingIndent ?? (isPipe(token, hints) ? bodyIndent + 1 :
        previous.text === "->" ? Math.max(bodyIndent, lineIndent + 1) : bodyIndent);
      parts.push(newlines > 1 ? "\n\n" : "\n", indent.repeat(lineIndent));
    } else {
      parts.push(spaces[i]);
    }
    parts.push(token.text);
    if (openers.has(token.text)) frames.push(lineIndent);
  }
  if (parts.length) parts.push("\n");
  return parts.join("");
}

function structure(statements: ReturnType<typeof parse>) {
  return JSON.stringify(statements, (key, value) => {
    if (key === "offset" || key === "end" && typeof value === "number") return undefined;
    return typeof value === "bigint" ? ["Int", value.toString()] : value;
  });
}

function whitespaceEdits(source: string, formatted: string, before: Token[], after: Token[]) {
  const changes: Edit[] = [];
  let from = 0;
  let start = 0;
  for (let i = 0; i <= before.length; i++) {
    const to = before[i]?.offset ?? source.length;
    const end = after[i]?.offset ?? formatted.length;
    const insert = formatted.slice(start, end);
    if (insert !== source.slice(from, to)) changes.push({ from, to, insert });
    from = to + (before[i]?.text.length ?? 0);
    start = end + (after[i]?.text.length ?? 0);
  }
  return changes;
}

export function formatProgram(source: string): { source: string; changes: Edit[] } {
  const hints: LayoutHints = {
    tightBefore: new Set(), tightAfter: new Set(), ternaryColons: new Set(), blocks: new Set(), pipelineStarts: new Set(),
  };
  const statements = parse(source, false, hints);
  const original = structure(statements);
  const input = tokens(source);
  const spaces = input.map((token, i) => i ? spacing(input[i - 1], token, hints) : "");
  const breaks = lineBreaks(input, spaces, hints, new Set(statements.map(statement => statement.end)));
  for (const layout of [breaks, new Set<number>()]) {
    const formatted = render(source, input, spaces, hints, layout);
    if (formatted === source) return { source, changes: [] };
    const output = tokens(formatted);
    if (output.length !== input.length || output.some((token, i) => token.text !== input[i].text)) continue;
    try {
      if (structure(parse(formatted)) === original) {
        return { source: formatted, changes: whitespaceEdits(source, formatted, input, output) };
      }
    } catch {
      // Retry without additional line breaks if the parser interprets the new layout differently.
    }
  }
  throw new Error("The formatter could not preserve this program’s syntax.");
}
