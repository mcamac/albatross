import {
  callable, equal, fail, fields, finite, floating, fn, format, integer, interval, invoke, isNumeric, iterable, key, list, lookup,
  makeGrid, matches, natural, numberValue, order, region, seq, table, tagged, text, toGrid, transform, truth, tuple, unique, updated, updatedAtPath,
  type Callable, type Heap, type Numeric, type Value,
} from "./values";
import { decimalNumber } from "./syntax";

type Example = { source: string; input?: string; output: string };
type Builtin = {
  name: string;
  signature: string;
  description: string;
  example?: Example;
  min: number;
  max: number;
  evaluate: (args: Value[]) => Value;
};
const library: Builtin[] = [];
function add(name: string, arity: number | [number, number], signature: string, description: string,
  evaluate: Builtin["evaluate"], example?: Example) {
  const [min, max] = typeof arity === "number" ? [arity, arity] : arity;
  library.push({ name, min, max, signature: name + signature, description, evaluate, example });
}
const ex = (source: string, output: string, input?: string): Example => ({ source, output, input });
const lineEnd = /\r\n|[\r\n]/;
function lines(value: Value) {
  const source = text(value);
  if (!source) return [];
  const rows = source.split(lineEnd);
  if (rows.at(-1) === "") rows.pop();
  return rows;
}

function regex(value: Value, global: boolean): RegExp {
  const pattern = value instanceof RegExp ? value : new RegExp(text(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u");
  const flags = pattern.flags.replace(/[gy]/g, "");
  return new RegExp(pattern.source, flags + (/[uv]/.test(flags) ? "" : "u") + (global ? "g" : ""));
}

function length(value: Value): bigint {
  if (typeof value === "string") return BigInt([...value].length);
  if (Array.isArray(value)) return BigInt(value.length);
  if (tagged(value, "tuple")) return BigInt(value.items.length);
  if (tagged(value, "grid")) return BigInt(value.rows.length);
  if (tagged(value, "map") || tagged(value, "set")) return BigInt(value.entries.size);
  if (tagged(value, "interval")) return value.end - value.start;
  let count = 0n;
  for (const _ of iterable(value)) count++;
  return count;
}

function frequency(items: Value) {
  const counts = new Map<string, { value: Value; count: bigint }>();
  for (const value of iterable(items)) {
    const hash = key(value);
    const entry = counts.get(hash);
    if (entry) entry.count++;
    else counts.set(hash, { value, count: 1n });
  }
  return [...counts.values()];
}

function* indexed(value: Value): IterableIterator<[Value, Value]> {
  let i = 0n;
  for (const item of iterable(value)) yield [i++, item];
}

export function enumerate(value: Value): Value {
  if (tagged(value, "map")) return Array.from(value.entries.values(), pair => tuple(...pair));
  if (tagged(value, "seq")) return seq(function* () {
    for (const pair of indexed(value)) yield tuple(...pair);
  });
  return Array.from(indexed(value), pair => tuple(...pair));
}

function* search(value: Value): IterableIterator<[Value, Value]> {
  if (!tagged(value, "grid")) {
    yield* indexed(value);
    return;
  }
  for (let r = 0; r < value.rows.length; r++) {
    for (let c = 0; c < value.width; c++) yield [[BigInt(r), BigInt(c)], value.rows[r][c]];
  }
}

export function fold(items: Value, callback: Value, seeds: Value[]): Value {
  const step = callable(callback);
  let state = seeds[0] ?? null;
  let started = seeds.length > 0;
  for (const item of iterable(items)) {
    state = started ? invoke(step, [state, item]) : item;
    started = true;
  }
  return state;
}

export function mapEach(items: Value, callback: Value, mode: "map" | "filter" | "filterMap" | "flatMap"): Value {
  if (mode === "filter" && Array.isArray(callback)) {
    const values = list(items);
    if (values.length !== callback.length) fail("The mask and list must have equal lengths.");
    if (!callback.every(flag => typeof flag === "boolean")) fail("Expected a Boolean mask.");
    return values.filter((_, i) => callback[i]);
  }
  const step = callable(callback);
  return transform(items, function* (values) {
    for (const item of values) {
      const result = invoke(step, [item]);
      if (mode === "map") yield result;
      else if (mode === "filter" && truth(result)) yield item;
      else if (mode === "filterMap" && result !== null) yield result;
      else if (mode === "flatMap") yield* list(result);
    }
  });
}

export function broadcast(step: Value, args: Value[]): Value {
  if (Array.isArray(step)) {
    if (args.length !== 1) fail("Positionwise broadcasting expects one list.");
    const items = list(args[0]);
    if (items.length !== step.length) fail("The items and functions must have equal lengths.");
    return items.map((value, i) => invoke(callable(step[i]), [value]));
  }
  const collections = args.filter(value => Array.isArray(value) || tagged(value, "grid")).length;
  return broadcastLeaves(callable(step), args, collections);
}

function broadcastLeaves(step: Callable, args: Value[], collections: number): Value {
  const inputs = args.map(value => tagged(value, "grid") ? value.rows : Array.isArray(value) ? value : undefined);
  const arrays = inputs.filter(rows => rows !== undefined);
  if (!arrays.length) return invoke(step, args);
  if (arrays.length !== collections) fail("Broadcast collections must have the same nested shape.");
  const first = arrays[0];
  if (arrays.some(rows => rows.length !== first.length)) fail("Broadcast lists must have equal lengths at each level.");

  const grids = args.filter(value => tagged(value, "grid"));
  const grid = grids[0];
  if (grid && grids.some(value => value.width !== grid.width)) fail("Broadcast grids must have equal widths.");

  const result = first.map((_, i) => broadcastLeaves(step, args.map((value, j) => inputs[j] ? inputs[j][i] : value), collections));
  return grid ? makeGrid(result.map(list), grid.width) : result;
}

const abs = (n: bigint) => n < 0n ? -n : n;
function gcd(x: bigint, y: bigint): bigint {
  while (y !== 0n) [x, y] = [y, x % y];
  return abs(x);
}

function joinHeap(a: Heap | undefined, b: Heap | undefined): Heap | undefined {
  if (!a || !b) return a ?? b;
  if (b.priority < a.priority) [a, b] = [b, a];
  return { ...a, children: { node: b, next: a.children } };
}

function popHeap(root: Heap): Heap | undefined {
  const pairs: Heap[] = [];
  for (let child = root.children; child; child = child.next?.next) {
    pairs.push(joinHeap(child.node, child.next?.node)!);
  }
  return pairs.reduceRight<Heap | undefined>((rest, node) => joinHeap(node, rest), undefined);
}

function* weightedWalk(
  seed: Value, neighbors: Callable, rememberParent?: (child: string, parent: string, node: Value) => void,
) {
  const best = new Map([[key(seed), 0n]]);
  let queue: Heap | undefined = { priority: 0n, item: seed };
  while (queue) {
    const { priority: distance, item: node } = queue;
    queue = popHeap(queue);
    const hash = key(node);
    if (best.get(hash) !== distance) continue;
    yield { distance, node, hash };
    for (const edge of iterable(invoke(neighbors, [node]))) {
      const pair = fields(edge);
      if (pair.length !== 2) fail("Dijkstra expects (neighbor, weight) pairs.");
      const [neighbor, weight] = pair;
      const cost = integer(weight);
      if (cost < 0n) fail("Dijkstra requires nonnegative edge weights.");
      const candidate = distance + cost;
      const next = key(neighbor);
      const previous = best.get(next);
      if (previous === undefined || candidate < previous) {
        best.set(next, candidate);
        rememberParent?.(next, hash, node);
        queue = joinHeap(queue, { priority: candidate, item: neighbor });
      }
    }
  }
}

function zip(items: Value[]): Value {
  const rows = items.map(value => typeof value === "string" ? [...value] : list(value));
  const size = rows[0].length;
  if (rows.some(row => row.length !== size)) fail("Zip inputs must have equal lengths.");
  return Array.from({ length: size }, (_, i) => tuple(...rows.map(row => row[i])));
}

function transpose(value: Value): Value {
  const grid = toGrid(value);
  const rows = transposeRows(grid.rows, grid.width);
  return tagged(value, "grid") ? makeGrid(rows, grid.rows.length) : rows;
}

function transposeRows<T>(rows: T[][], width: number): T[][] {
  return Array.from({ length: width }, (_, i) => rows.map(row => row[i]));
}

function memberKeys(value: Value) {
  return tagged(value, "set") ? value.entries : unique(iterable(value)).entries;
}

function intersection(items: Value[]): Value {
  if (items.every(value => tagged(value, "interval"))) {
    const [first, ...rest] = items;
    let lo = first.start;
    let hi = first.end;
    for (const item of rest) {
      if (item.start > lo) lo = item.start;
      if (item.end < hi) hi = item.end;
    }
    return items.length === 1 ? first : hi <= lo ? null : interval(lo, hi);
  }

  const [first, ...rest] = items;
  const entries = new Map(memberKeys(first));
  for (const item of rest) {
    const right = memberKeys(item);
    for (const k of entries.keys()) if (!right.has(k)) entries.delete(k);
  }
  return tagged(first, "set") ? { type: "set", entries } : [...entries.values()];
}

function difference(a: Value, b: Value): Value {
  if (tagged(a, "interval") && tagged(b, "interval")) {
    const lo = a.start > b.start ? a.start : b.start;
    const hi = a.end < b.end ? a.end : b.end;
    if (hi <= lo) return a.end === a.start ? [] : [a];
    return [interval(a.start, lo), interval(hi, a.end)].filter(part => part.start < part.end);
  }
  const right = memberKeys(b);
  const entries = new Map([...memberKeys(a)].filter(([k]) => !right.has(k)));
  return tagged(a, "set") ? { type: "set", entries } : [...entries.values()];
}

export function builtin(name: string, input?: string) {
  if (name === "input") return fn("input", 0, () => input ?? fail("Pass an input file after the program path."));
  return dictionary.get(name);
}

const callbackLast = new Set([
  "sortBy", "count", "find", "findIndex", "findIndices", "all", "any", "takeWhile", "takeThrough", "firstTrue",
  "filterMap", "flatMap", "prefix", "reduce", "iterate", "iterateN", "unfold", "bfs", "dijkstra", "shortestPath", "outer",
]);

export function isCallback(name: string, index: number, length: number): boolean {
  return index === length - 1 && length >= 2 && callbackLast.has(name);
}

export function contains(container: Value, item: Value) {
  if (tagged(container, "interval")) {
    const n = integer(item);
    return n >= container.start && n < container.end;
  }
  if (tagged(container, "map") || tagged(container, "set")) return container.entries.has(key(item));
  if (typeof container === "string") return container.includes(text(item));
  for (const value of iterable(container)) if (equal(value, item)) return true;
  return false;
}

function numeric(op: string, x: Numeric, y: Numeric): Numeric {
  if ((op === "/" || op === "//" || op === "%") && (y === 0n || y === 0)) fail("Cannot divide by zero.");
  if (op === "/" || typeof x === "number" || typeof y === "number") {
    const a = floating(x);
    const b = floating(y);
    switch (op) {
      case "+": return finite(a + b);
      case "-": return finite(a - b);
      case "*": return finite(a * b);
      case "/": return finite(a / b);
      case "//": return BigInt(Math.floor(finite(a / b)));
      case "^": return finite(a ** b);
      case "%": {
        const remainder = a % b;
        return finite(remainder < 0 ? remainder + Math.abs(b) : remainder);
      }
      default: return fail("Unknown numeric operator '" + op + "'.");
    }
  }
  switch (op) {
    case "+": return x + y;
    case "-": return x - y;
    case "*": return x * y;
    case "^": return x ** y;
    case "//": {
      const q = x / y;
      return x % y && (x < 0n) !== (y < 0n) ? q - 1n : q;
    }
    case "%": {
      const r = x % y;
      return r < 0n ? r + abs(y) : r;
    }
    default: return fail("Unknown operator '" + op + "'.");
  }
}

export function applyOperator(op: string, a: Value, b: Value): Value {
  if (op.startsWith(".") && !op.startsWith("..")) return broadcast(binary(op.slice(1)), [a, b]);
  switch (op) {
    case "==": return equal(a, b);
    case "!=": return !equal(a, b);
    case "<": return order(a, b) < 0;
    case "<=": return order(a, b) <= 0;
    case ">": return order(a, b) > 0;
    case ">=": return order(a, b) >= 0;
    case "in": return contains(b, a);
    case "and": return truth(a) && truth(b);
    case "or": return truth(a) || truth(b);
  }
  if (op === "+") {
    if (typeof a === "string" && typeof b === "string") return a + b;
    if (Array.isArray(a)) return [...a, ...(Array.isArray(b) ? b : [b])];
    if (tagged(a, "interval")) return interval(a.start + integer(b), a.end + integer(b));
    if (tagged(b, "interval")) return interval(b.start + integer(a), b.end + integer(a));
  }
  if (op === "-" && tagged(a, "interval")) return interval(a.start - integer(b), a.end - integer(b));
  if (op === "*" && Array.isArray(a)) {
    const n = natural(b);
    if (!a.length || !n) return [];
    if (n * BigInt(a.length) > 0xffffffffn) fail("Repeated list is too large.");
    return Array.from({ length: Number(n) }, () => a).flat();
  }
  if (op === "..<") return interval(integer(a), integer(b));
  if (op === "..") return [...iterable(interval(integer(a), integer(b)))];
  return numeric(op, numberValue(a), numberValue(b));
}

export function binary(op: string) { return fn(op, 2, ([a, b]) => applyOperator(op, a, b)); }

add("lines", 1, "(Text) → List<Text>", "Split on line terminators while preserving interior blank lines.",
  ([s]) => lines(s), ex("input | lines", '["one", "", "two"]', "one\r\n\r\ntwo\r\n"));
add("sections", 1, "(Text) → List<List<Text>>", "Group lines into nonempty blocks separated by blank lines.", ([s]) => {
  const blocks: Value[][] = [];
  let current: Value[] = [];
  for (const line of lines(s)) {
    if (line.trim()) current.push(line);
    else if (current.length) { blocks.push(current); current = []; }
  }
  if (current.length) blocks.push(current);
  return blocks;
});
add("split", [1, 2], "(Text, Text | Pattern?) → List<Text> / (List<T>, T) → List<List<T>>",
  "Split on a separator and preserve empty fields. Bare split on text uses whitespace.", ([value, separator]) => {
    if (Array.isArray(value)) {
      if (separator === undefined) fail("A list split needs a separator.");
      const segments: Value[][] = [[]];
      for (const item of value) {
        if (equal(item, separator)) segments.push([]);
        else segments.at(-1)!.push(item);
      }
      return segments;
    }
    const source = text(value);
    if (separator === undefined) return source.trim().split(/\s+/).filter(Boolean);
    if (!(separator instanceof RegExp)) return separator === "" ? [...source] : source.split(text(separator));
    const parts: Value[] = [];
    let start = 0;
    for (const match of source.matchAll(regex(separator, true))) {
      const end = match.index;
      if (end === start && !match[0] || end === source.length && !match[0]) continue;
      parts.push(source.slice(start, end));
      start = end + match[0].length;
    }
    parts.push(source.slice(start));
    return parts;
  }, ex('"a  b " | split', '["a", "b"]'));
add("chars", 1, "(Text) → List<Char>", "Materialize the Unicode code points as characters.", ([s]) => [...text(s)]);
add("concat", 1, "(Iterable<Text>) → Text", "Join text fragments with no separator.", ([s]) => Array.from(iterable(s), text).join(""));
add("join", 2, "(Iterable<Text>, Text) → Text", "Join text fragments with a separator.", ([s, sep]) => Array.from(iterable(s), text).join(text(sep)));
add("intersperse", 2, "(Iterable<T>, T) → Iterable<T>", "Insert a separator between items.", ([s, sep]) =>
  transform(s, function* (items) { let first = true; for (const item of items) { if (!first) yield sep; yield item; first = false; } }));
add("strip", 1, "(Text) → Text", "Trim surrounding whitespace.", ([s]) => text(s).trim());
add("isdigit", 1, "(Char) → Bool", "Test for a character from 0 through 9.", ([s]) => /^[0-9]$/.test(text(s)));
add("int", 1, "(Text | Number) → Int", "Parse a whole signed decimal token or truncate a number toward zero.", ([s]) => {
  if (typeof s === "bigint") return s;
  if (typeof s === "number") return BigInt(Math.trunc(s));
  const word = text(s);
  if (!/^[+-]?\d+$/.test(word)) fail("Expected a signed decimal integer.");
  return BigInt(word);
});
add("float", 1, "(Text | Number) → Float", "Parse a decimal number or convert a number to floating-point precision.", ([value]) => {
  if (typeof value !== "string") return floating(value);
  if (!decimalNumber.test(value)) fail("Expected a signed decimal number.");
  return finite(Number(value));
}, ex("'1.25e-2' | float", "0.0125"));
add("ints", 1, "(Text) → List<Int>", "Extract signed decimal integers from text.",
  ([s]) => Array.from(text(s).matchAll(/[+-]?\d+/g), match => BigInt(match[0])),
  ex('"x=-12; y=+7" | ints', "[-12, 7]"));
add("str", 1, "(T) → Text", "Render a value as text.", ([v]) => format(v));
add("ord", 1, "(Char) → Int", "Return a character’s Unicode code point.", ([s]) => {
  const chars = [...text(s)];
  if (chars.length !== 1) fail("Expected one character.");
  return BigInt(chars[0].codePointAt(0)!);
});
add("replace", 3, "(Text, Text | Pattern, Text) → Text", "Replace every non-overlapping match.",
  ([s, pattern, replacement]) => text(s).replace(regex(pattern, true), () => text(replacement)));
add("scan", 2, "(Text, Pattern) → List<(Text, (Int, Int))>", "Return non-overlapping matches and their half-open character spans.", ([s, pattern]) => {
  const source = text(s);
  const offsets = new Map<number, bigint>();
  let units = 0;
  let i = 0n;
  for (const char of source) { offsets.set(units, i++); units += char.length; }
  offsets.set(units, i);
  const re = regex(pattern, true);
  const codePointOffset = (unit: number) => offsets.get(unit) ?? BigInt([...source.slice(0, unit)].length);
  return Array.from(source.matchAll(re), match => tuple(match[0], tuple(codePointOffset(match.index), codePointOffset(match.index + match[0].length))));
});
add("parse", 2, "(Text, Pattern) → List<Text | None> | None", "Return the first match’s capture groups.", ([s, pattern]) => {
  const match = regex(pattern, false).exec(text(s));
  return match ? match.slice(1).map(value => value ?? null) : null;
});

add("id", 1, "(T) → T", "Return the argument.", ([v]) => v);
add("isNone", 1, "(T | None) → Bool", "Test for None.", ([v]) => v === null);
add("isEmpty", 1, "(Collection<T>) → Bool", "Check whether a collection has any items.", ([v]) => {
  if (tagged(v, "map")) return v.entries.size === 0;
  for (const _ of iterable(v)) return false;
  return true;
});
add("first", 1, "(Iterable<T>) → T | None", "Return the first item or None.", ([v]) => {
  for (const item of iterable(v)) return item;
  return null;
});
add("last", 1, "(Iterable<T>) → T | None", "Return the last item of a finite input or None.", ([v]) => {
  let result: Value = null;
  for (const item of iterable(v)) result = item;
  return result;
});
add("len", 1, "(Collection<T>) → Int", "Count the items in a finite input.", ([v]) => length(v),
  ex('[[1], "two"] | len', "2"));
add("indices", 1, "(Iterable<T>) → List<Int>", "List the zero-based indices.", ([v]) => Array.from(indexed(v), ([i]) => i));
add("rev", 1, "(List<T>) → List<T>", "Reverse a list.", ([v]) => list(v).slice().reverse());
add("take", 2, "(Iterable<T>, Int) → Iterable<T>", "Keep up to n items, preserving laziness for sequences.", ([v, count]) => {
  const n = natural(count);
  return transform(v, function* (items) {
    let remaining = n;
    if (remaining === 0n) return;
    for (const item of items) {
      yield item;
      if (--remaining === 0n) return;
    }
  });
}, ex("[9, 7, 5, 3] | take(3)", "[9, 7, 5]"));
add("drop", 2, "(Iterable<T>, Int) → Iterable<T>", "Skip up to n items.", ([v, count]) => {
  const n = natural(count);
  return transform(v, function* (items) {
    let remaining = n;
    for (const item of items) {
      if (remaining > 0n) remaining--;
      else yield item;
    }
  });
});
add("takeWhile", 2, "(Iterable<T>, (T → Bool)) → Iterable<T>", "Stop before the first item that fails.", ([v, test]) =>
  transform(v, function* (items) { for (const item of items) { if (!matches(test, item)) break; yield item; } }));
add("takeThrough", 2, "(Iterable<T>, Test<T>) → Iterable<T>", "Keep items through the first match, including that item.", ([v, test]) =>
  transform(v, function* (items) {
    for (const item of items) {
      const stop = matches(test, item);
      yield item;
      if (stop) break;
    }
  }), ex("[1, 4, 6, 2] | takeThrough(_ >= 5)", "[1, 4, 6]"));
add("zip", [2, Infinity], "(List<A>, List<B>, …) → List<(A, B, …)>", "Pair equal-length lists or text by position.", zip);
add("groups", 2, "(Iterable<T>, Int) → List<List<T>>", "Split into chunks and keep a short final chunk.", ([v, size]) => {
  const input = [...iterable(v)];
  const n = Number(natural(size, true));
  const out: Value[] = [];
  for (let i = 0; i < input.length; i += n) out.push(input.slice(i, i + n));
  return out;
});
add("windows", 2, "(Iterable<T>, Int) → List<List<T>>", "Emit each complete overlapping window.", ([v, size]) => {
  const input = [...iterable(v)];
  const n = Number(natural(size, true));
  const out: Value[] = [];
  for (let i = 0; i + n <= input.length; i++) out.push(input.slice(i, i + n));
  return out;
});
add("cycles", 2, "(Iterable<T>, Int) → List<List<T>>",
  "Return one window per starting item. Wrap as many times as needed to fill each window.", ([v, size]) => {
    const count = natural(size, true);
    const items = [...iterable(v)];
    if (!items.length) return [];
    if (count > 0xffffffffn) fail("Window is too large.");
    return items.map((_, start) => Array.from({ length: Number(count) }, (_, offset) => items[(start + offset) % items.length]));
  }, ex("[2, 7] | cycles(3)", "[[2, 7, 2], [7, 2, 7]]"));
function* flattenItems(items: Iterable<Value>): IterableIterator<Value> {
  for (const item of items) yield* tagged(item, "seq") ? item : list(item);
}
add("flatten", 1, "(List<List<T>>) → List<T> / (List<List<T> | Seq<T>> | Seq<List<T> | Seq<T>>) → Seq<T>",
  "Remove one layer of lists or sequences. A sequence in either layer makes the result lazy.", ([v]) => {
    if (tagged(v, "seq")) return seq(() => flattenItems(v));
    const items = list(v);
    return items.some(item => tagged(item, "seq")) ? seq(() => flattenItems(items)) : items.flatMap(list);
  }, ex("[[1], [2, 3] | repeat(2)] | flatten | collect", "[1, 2, 3, 2, 3]"));
add("flatMap", 2, "(Iterable<A>, (A → List<B>)) → Iterable<B>", "Map over the items and concatenate the results.", ([v, f]) => mapEach(v, f, "flatMap"));
add("filterMap", 2, "(Iterable<A>, (A → B | None)) → Iterable<B>", "Map and keep each result other than None.", ([v, f]) => mapEach(v, f, "filterMap"));
add("find", 2, "(Iterable<T>, Test<T>) → T | None", "Return the first matching item.", ([v, test]) => {
  for (const item of iterable(v)) if (matches(test, item)) return item;
  return null;
});
add("findIndex", 2, "(Iterable<T> | Grid<T>, Test<T>) → Int | List<Int> | None", "Return the first matching index or grid coordinate.", ([v, test]) => {
  for (const [i, item] of search(v)) if (matches(test, item)) return i;
  return null;
});
add("findIndices", 2, "(Iterable<T> | Grid<T>, Test<T>) → List<Index>", "Return all matching indices or grid coordinates.", ([v, test]) => {
  const result: Value[] = [];
  for (const [i, item] of search(v)) if (matches(test, item)) result.push(i);
  return result;
});
add("count", [1, 2], "(Iterable<T>, Test<T>?) → Int", "Count truthy items, predicate matches, or items equal to a value.", ([v, test]) => {
  let count = 0n;
  for (const item of iterable(v)) if (test === undefined ? truth(item) : matches(test, item)) count++;
  return count;
});
for (const all of [true, false]) {
  add(all ? "all" : "any", [1, 2], "(Iterable<T>, Test<T>?) → Bool",
    all ? "Test every item, including true on empty input." : "Test for a successful item, including false on empty input.",
    ([v, test]) => {
      for (const item of iterable(v)) if ((test === undefined ? truth(item) : matches(test, item)) !== all) return !all;
      return all;
    });
}
add("toSet", 1, "(Iterable<T>) → Set<T>", "Deduplicate by structural identity.", ([v]) => unique(iterable(v)));
add("union", [1, Infinity], "(Iterable<T>, …) → List<T> | Set<T>",
  "Combine distinct items in first-occurrence order. A leading set produces a set.", items => {
    const entries = new Map<string, Value>();
    for (const input of items) {
      for (const item of iterable(input)) {
        const hash = key(item);
        if (!entries.has(hash)) entries.set(hash, item);
      }
    }
    return tagged(items[0], "set") ? { type: "set", entries } : [...entries.values()];
  }, ex("[[[0, 0], [0, 1]] | toSet, [[0, 1], [1, 1]]] | ~union", "Set([0, 0], [0, 1], [1, 1])"));
add("intersection", [1, Infinity], "(Collection<T>, …) → Collection<T> / (Interval, …) → Interval | None",
  "Keep distinct items present in every collection, in first-input order. One interval is returned unchanged. Disjoint intervals return None.",
  intersection, ex("[[3, 1, 2, 3], [2, 3], [3, 2, 4]] | ~intersection", "[3, 2]"));
add("difference", 2, "(Collection<T>, Collection<T>) → Collection<T>", "Keep distinct items on the left that are absent on the right.", ([a, b]) => difference(a, b));
add("distinct", 1, "(Iterable<T>) → Iterable<T>", "Keep the first occurrence of each item.", ([v]) =>
  transform(v, function* (items) {
    const seen = new Set<string>();
    for (const item of items) {
      const hash = key(item);
      if (!seen.has(hash)) { seen.add(hash); yield item; }
    }
  }));
add("fromPairs", 1, "(Iterable<(K, V)>) → Map<K, V>", "Build a map from pairs. Duplicate keys raise an error.", ([v]) => table(iterable(v)));
add("toPairs", 1, "(Map<K, V>) → List<(K, V)>", "Read key-value tuples in map iteration order.", ([m]) => {
  if (!tagged(m, "map")) fail("Expected a map.");
  return enumerate(m);
}, ex("{7: [8], 6: [9, 8]} | toPairs", "[(7, [8]), (6, [9, 8])]"));
add("keys", 1, "(Map<K, V>) → List<K>", "Read keys in map iteration order.", ([m]) => {
  if (!tagged(m, "map")) fail("Expected a map.");
  return Array.from(m.entries.values(), ([key]) => key);
}, ex("{7: [8], 6: [9, 8]} | keys", "[7, 6]"));
add("values", 1, "(Map<K, V>) → List<V>", "Read values in map iteration order.", ([m]) => {
  if (!tagged(m, "map")) fail("Expected a map.");
  return Array.from(m.entries.values(), pair => pair[1]);
});
add("get", [2, 3], "(Collection<T>, Index, T?) → T", "Read an index or key. Use the fallback only if it is absent.", ([v, i, fallback]) => {
  const result = lookup(v, i);
  return result !== undefined ? result : fallback !== undefined ? fallback : fail("Index or key not found.");
});
add("set", 3, "(C, Index, T) → C", "Replace an item or insert a map key in a new collection.", ([v, i, item]) => updated(v, [i], item));
add("setIn", 3, "(C, List<Index>, T) → C | T",
  "Update a nested position without mutating the original. Intermediate positions must exist. An empty path replaces the root.",
  ([value, path, item]) => updatedAtPath(value, list(path), item),
  ex("('/', {'/': []}) | setIn([1, '/'], ['a'])", '("/", {"/": ["a"]})'));
add("setMany", 3, "(C, Iterable<Index>, T) → C", "Assign one value to several positions in a new collection.", ([v, indices, item]) => updated(v, iterable(indices), item));
add("gather", 2, "(List<T>, Iterable<Int>) → List<T>", "Select list items by index in order, preserving repeats.", ([v, indices]) =>
  Array.from(iterable(indices), i => {
    const item = lookup(list(v), integer(i));
    return item === undefined ? fail("Index out of bounds.") : item;
  }));
add("sortBy", 2, "(Iterable<T>, (T → K)) → List<T>", "Sort by the key, keeping input order on ties.", ([v, f]) =>
  Array.from(iterable(v), item => ({ item, key: invoke(callable(f), [item]) })).sort((a, b) => order(a.key, b.key)).map(x => x.item));
add("sort", 1, "(Iterable<T>) → List<T>", "Sort items in ascending order, keeping input order on ties.",
  ([v]) => [...iterable(v)].sort(order), ex("[[2, 1], [1, 9], [1, 2]] | sort", "[[1, 2], [1, 9], [2, 1]]"));
add("counter", 1, "(Iterable<T>) → List<(Int, T)>", "Rank by decreasing frequency, then increasing item value.", ([v]) =>
  frequency(v).sort((a, b) => order(b.count, a.count) || order(a.value, b.value)).map(entry => tuple(entry.count, entry.value)));
add("common", 1, "(Iterable<T>) → List<T>", "Rank distinct items by frequency, breaking ties by first appearance.", ([v]) =>
  frequency(v).sort((a, b) => order(b.count, a.count)).map(entry => entry.value));

for (const name of ["sum", "product"] as const) {
  const product = name === "product";
  add(name, 1, "(Iterable<Number>) → Number", product ? "Multiply items. The empty product is 1." : "Add items. The empty sum is 0.", ([v]) => {
    let result: Numeric = product ? 1n : 0n;
    for (const item of iterable(v)) result = numeric(product ? "*" : "+", result, numberValue(item));
    return result;
  }, product ? ex("[2, -3, 4] | product", "-24") : ex("[2, 4, 9] | sum", "15"));
}
for (const smallest of [true, false]) {
  add(smallest ? "min" : "max", [1, Infinity], "(Iterable<T>) → T | None / (T, T, …) → T", "Return an extreme item, or None for an empty input.", args => {
    const items = args.length === 1 ? iterable(args[0]) : args;
    let result: Value | undefined;
    for (const item of items) if (result === undefined || order(item, result) * (smallest ? 1 : -1) < 0) result = item;
    return result ?? null;
  });
}
add("reduce", 3, "(Iterable<A>, S, ((S, A) → S)) → S", "Fold left from an explicit seed.", ([items, seed, step]) => fold(items, step, [seed]));
add("prefix", [2, 3], "(Iterable<A>, S?, Step) → Iterable<S>", "Emit the initial state and successive states of a left fold.", ([v, ...args]) => {
  const step = callable(args.at(-1)!);
  const seeded = args.length === 2;
  return transform(v, function* (items) {
    let current = seeded ? args[0] : null;
    let started = seeded;
    if (started) yield current;
    for (const item of items) {
      current = started ? invoke(step, [current, item]) : item;
      started = true;
      yield current;
    }
  });
});
add("repeat", [1, 2], "(Iterable<T>) → Seq<T> / (Iterable<T>, Int) → Seq<T>", "Cycle the input, optionally limiting the number of cycles.", ([v, count]) => {
  const items = iterable(v);
  const n = count === undefined ? undefined : natural(count);
  return seq(function* () {
    for (let loops = 0n; n === undefined || loops < n; loops++) {
      let empty = true;
      for (const item of items) { empty = false; yield item; }
      if (empty) return;
    }
  });
});
add("iterate", 2, "(S, (S → S)) → Seq<S>", "Emit the seed then repeatedly apply the step.", ([seed, f]) => seq(function* () {
  const step = callable(f);
  let state = seed;
  while (true) { yield state; state = invoke(step, [state]); }
}));
add("iterateN", 3, "(S, Int, (S → S)) → S", "Apply the step exactly n times.", ([seed, count, f]) => {
  const step = callable(f);
  let state = seed;
  for (let i = natural(count); i > 0n; i--) state = invoke(step, [state]);
  return state;
});
add("unfold", 2, "(S, (S → (T, S) | None)) → Seq<T>", "Emit a value and carry state until the step returns None.", ([seed, f]) => seq(function* () {
  const step = callable(f);
  let state = seed;
  while (true) {
    const result = invoke(step, [state]);
    if (result === null) break;
    const pair = fields(result);
    if (pair.length !== 2) fail("Unfold expects a pair of output and next state.");
    yield pair[0];
    state = pair[1];
  }
}));
add("bfs", 2, "(T, (T → Iterable<T>)) → Seq<T>", "Visit the seed and reachable values once in breadth-first order.", ([seed, adjacent]) => seq(function* () {
  const neighbors = callable(adjacent);
  const visited = new Set([key(seed)]);
  let frontier: Value[] = [seed];
  while (frontier.length) {
    const next: Value[] = [];
    for (const item of frontier) {
      yield item;
      for (const node of iterable(invoke(neighbors, [item]))) {
        const hash = key(node);
        if (!visited.has(hash)) { visited.add(hash); next.push(node); }
      }
    }
    frontier = next;
  }
}));
add("dijkstra", 2, "(T, (T → Iterable<(T, Int)>)) → Seq<(Int, T)>",
  "Visit reachable nodes once in shortest-distance order, starting at distance zero. The callback yields (neighbor, weight) pairs with nonnegative integer weights.",
  ([seed, adjacent]) => {
    const neighbors = callable(adjacent);
    return seq(function* () {
      for (const { distance, node } of weightedWalk(seed, neighbors)) yield tuple(distance, node);
    });
  },
  ex("g = {'a': [('b', 4), ('c', 1)], 'c': [('b', 1)]}\n'a' | dijkstra(g?[_] ?? []) | collect",
    '[(0, "a"), (1, "c"), (2, "b")]'));
add("shortestPath", 3, "(T, T, (T → Iterable<(T, Int)>)) → (Int, List<T>) | None",
  "Return (distance, path) from the start to the target, including both endpoints. The callback uses Dijkstra's (neighbor, weight) pairs. An unreachable target gives None.",
  ([seed, target, adjacent]) => {
    const goal = key(target);
    const parents = new Map<string, { hash: string; node: Value }>();
    const walk = weightedWalk(seed, callable(adjacent), (child, hash, node) => {
      parents.set(child, { hash, node });
    });
    for (const { distance, node, hash } of walk) {
      if (hash !== goal) continue;
      const path = [node];
      for (let parent = parents.get(hash); parent; parent = parents.get(parent.hash)) path.push(parent.node);
      return tuple(distance, path.reverse());
    }
    return null;
  },
  ex("g = {'a': [('b', 4), ('c', 1)], 'c': [('b', 1)]}\n'a' | shortestPath('b', g?[_] ?? [])",
    '(2, ["a", "c", "b"])'));
add("collect", 1, "(Iterable<T>) → List<T>", "Materialize one layer of a finite iterable.", ([v]) => [...iterable(v)]);

function deepCollect(value: Value): Value {
  if (Array.isArray(value)) return value.map(deepCollect);
  if (tagged(value, "seq")) return Array.from(value, deepCollect);
  if (tagged(value, "tuple")) return tuple(...value.items.map(deepCollect));
  if (tagged(value, "grid")) return makeGrid(value.rows.map(row => row.map(deepCollect)), value.width);
  if (tagged(value, "map")) {
    return table(Array.from(value.entries.values(), ([k, v]) => tuple(k, deepCollect(v))));
  }
  return value;
}

add("deepCollect", 1, "(T) → DeepCollected<T>",
  "Replace every finite sequence with a list, recursing through lists, tuples, grid cells, and map values.", ([v]) => deepCollect(v),
  ex("[[1, 2] | repeat(2), [3] | repeat(2)] | deepCollect", "[[1, 2, 1, 2], [3, 3]]"));
add("diffs", 1, "(Iterable<Number>) → List<Number>", "Return successive differences.", ([v]) => {
  const result: Value[] = [];
  let previous: Numeric | undefined;
  for (const item of iterable(v)) {
    const n = numberValue(item);
    if (previous !== undefined) result.push(numeric("-", n, previous));
    previous = n;
  }
  return result;
});
add("bounds", 1, "(Interval) → List<Int>", "Read the start and exclusive end.", ([v]) => {
  const { start, end } = region(v); return [start, end];
});
add("splitAt", 2, "(Interval, Iterable<Int>) → List<Interval>", "Split at distinct interior cut points.", ([v, points]) => {
  const { start, end } = region(v);
  const cuts = [...new Set(Array.from(iterable(points), integer).filter(p => p > start && p < end))].sort(order);
  const endpoints = [start, ...cuts, end];
  return endpoints.slice(1).map((p, i) => interval(endpoints[i], p));
});
add("cut", 2, "(Interval, Int) → (Interval, Interval)", "Return the two halves at a clamped cut position.", ([v, split]) => {
  const { start, end } = region(v);
  const n = integer(split);
  const i = n < start ? start : n > end ? end : n;
  return tuple(interval(start, i), interval(i, end));
});
add("firstTrue", 2, "(Interval, (Int → Bool)) → Int | None", "Find the first true point of a monotone predicate by binary search.", ([v, test]) => {
  const { start, end } = region(v);
  let lo = start;
  let hi = end;
  while (lo < hi) {
    const mid = lo + (hi - lo) / 2n;
    if (matches(test, mid)) hi = mid;
    else lo = mid + 1n;
  }
  return lo === end ? null : lo;
});
add("div", 2, "(Int, Int) → Int", "Divide with truncation toward zero.", ([a, b]) => {
  const divisor = integer(b);
  if (divisor === 0n) fail("Cannot divide by zero.");
  return integer(a) / divisor;
}, ex("-7 | div(2)", "-3"));
add("floor", [1, 2], "(Number, Number?) → Int", "Round down to an integer. With a divisor, floor the quotient like //.", ([a, b]) => {
  const n = numberValue(a);
  if (b !== undefined) return numeric("//", n, numberValue(b));
  return typeof n === "bigint" ? n : BigInt(Math.floor(n));
}, ex("-7 | floor(2)", "-4"));
add("round", 1, "(Number) → Int", "Round to the nearest integer, with halfway values rounded away from zero.", ([value]) => {
  const n = numberValue(value);
  if (typeof n === "bigint") return n;
  const magnitude = BigInt(Math.round(Math.abs(n)));
  return n < 0 ? -magnitude : magnitude;
}, ex("[-2.5, 2.4, 2.5] | $round", "[-3, 2, 3]"));
add("sqrt", 1, "(Int) → Int / (Float) → Float", "Take the square root of a nonnegative number. Integer inputs round down exactly.", ([value]) => {
  const n = numberValue(value);
  if (typeof n === "number") {
    if (n < 0) fail("Square root requires a nonnegative number.");
    return Math.sqrt(n);
  }
  if (n < 0n) fail("Square root requires a nonnegative integer.");
  if (n < 2n) return n;

  const bits = n.toString(2).length;
  let root = 1n << BigInt(Math.ceil(bits / 2));
  while (true) {
    const next = (root + n / root) / 2n;
    if (next >= root) return root;
    root = next;
  }
}, ex("20 | sqrt", "4"));
add("gcd", 2, "(Int, Int) → Int", "Return the nonnegative greatest common divisor.", ([a, b]) => gcd(integer(a), integer(b)));
add("lcm", 2, "(Int, Int) → Int", "Return the nonnegative least common multiple.", ([a, b]) => {
  const x = integer(a);
  const y = integer(b);
  return x && y ? abs(x / gcd(x, y) * y) : 0n;
});
add("abs", 1, "(Number) → Number", "Return the absolute value.", ([v]) => {
  const n = numberValue(v);
  return typeof n === "bigint" ? abs(n) : Math.abs(n);
});

function matrix(value: Value): Numeric[][] {
  const { rows, width } = toGrid(value);
  if (!rows.length || !width) fail("Expected a nonempty matrix.");
  return rows.map(row => row.map(numberValue));
}

add("matmul", 2, "(Matrix, Matrix) → List<List<Number>> / (Matrix, List<Number>) → List<Number>",
  "Multiply numeric grids or rectangular lists. A list of numbers on the right is treated as a column vector.", ([left, right]) => {
    const rows = matrix(left);
    const vector = Array.isArray(right) && right.length > 0 && right.every(isNumeric);
    const rightRows = vector ? right.map(item => [item]) : matrix(right);
    const columns = transposeRows(rightRows, rightRows[0].length);
    if (rows[0].length !== columns[0].length) fail("Matrix multiplication requires matching inner dimensions.");
    const dot = (row: Numeric[], col: Numeric[]) => {
      let sum: Numeric = 0n;
      for (let k = 0; k < row.length; k++) sum = numeric("+", sum, numeric("*", row[k], col[k]));
      return sum;
    };
    return vector ? rows.map(row => dot(row, columns[0])) : rows.map(row => columns.map(col => dot(row, col)));
  }, ex("[[1, 2], [3, 4]] | matmul([[2, 0], [1, 2]])", "[[4, 4], [10, 8]]"));

add("inverse", 1, "(Matrix) → List<List<Float>>",
  "Invert a nonempty square numeric grid or list using partial pivoting. Singular matrices raise an error.", ([value]) => {
    const rows = matrix(value);
    const size = rows.length;
    if (rows[0].length !== size) fail("Matrix inverse requires a square matrix.");
    const scales = Array<number>(size).fill(0);
    const augmented = rows.map((row, i) => {
      const numbers = row.map((item, j) => {
        const n = floating(item);
        scales[j] = Math.max(scales[j], Math.abs(n));
        return n;
      });
      return numbers.concat(rows.map((_, j) => i === j ? 1 : 0));
    });
    for (let col = 0; col < size; col++) {
      let pivotRow = col;
      for (let row = col + 1; row < size; row++) {
        if (Math.abs(augmented[row][col]) > Math.abs(augmented[pivotRow][col])) pivotRow = row;
      }
      const pivot = augmented[pivotRow][col];
      if (pivot === 0 || Math.abs(pivot) / scales[col] <= Number.EPSILON * size) {
        fail("Matrix is singular at floating-point precision.");
      }
      [augmented[col], augmented[pivotRow]] = [augmented[pivotRow], augmented[col]];
      const normalized = augmented[col];
      for (let j = col; j < normalized.length; j++) normalized[j] = finite(normalized[j] / pivot);
      for (const [i, row] of augmented.entries()) {
        if (i === col || row[col] === 0) continue;
        const factor = row[col];
        for (let j = col + 1; j < row.length; j++) row[j] = finite(row[j] - factor * normalized[j]);
        row[col] = 0;
      }
    }
    return augmented.map(row => row.slice(size));
  }, ex("[[0, 2], [4, 0]] | inverse", "[[0.0, 0.25], [0.5, 0.0]]"));

add("grid", 1, "(Text | List<Row>) → Grid<T>", "Build a rectangular grid from rows.", ([v]) => toGrid(typeof v === "string" ? lines(v) : v));
add("shape", 1, "(Grid<T> | List<T>) → List<Int>", "Return the grid dimensions or dimensions of a rectangular nested list.", ([v]) => {
  if (tagged(v, "grid")) return [BigInt(v.rows.length), BigInt(v.width)];
  if (!Array.isArray(v)) return [];
  if (!v.length) return [0n];
  let depth = 0;
  let rows: Value[] = [v];
  const dimensions: Value[] = [];
  while (rows.length && rows.some(Array.isArray)) {
    if (!rows.every(Array.isArray)) fail("Expected a rectangular array.");
    depth = rows[0].length;
    if (!rows.every(row => row.length === depth)) fail("Expected a rectangular array.");
    dimensions.push(BigInt(depth));
    rows = rows.flat();
  }
  return dimensions;
});
add("transpose", 1, "(Grid<T> | List<Row>) → Grid<T> | List<List<T>>", "Swap rows and columns. Preserve the grid type.", ([v]) => transpose(v));
add("cols", 1, "(Grid<T> | List<Row>) → List<List<T>>", "Return the columns as a list.", ([v]) => {
  const columns = transpose(v);
  return tagged(columns, "grid") ? columns.rows : columns;
});
add("flip", 2, "(Grid<T>, Int) → Grid<T>", "Reverse the rows on axis 0 or columns on axis 1.", ([v, axis]) => {
  const grid = toGrid(v);
  if (axis === 0n) return makeGrid(grid.rows.slice().reverse(), grid.width);
  if (axis === 1n) return makeGrid(grid.rows.map(row => row.slice().reverse()), grid.width);
  return fail("Expected grid axis 0 or 1.");
});
add("cell", 2, "(Grid<T>, List<Int>) → T | None", "Read a literal grid position. Off-grid positions return None.", ([v, pos]) => lookup(v, [...point(pos)], false) ?? null);
add("cells", 1, "(Grid<T> | List<Row>) → List<([Int, Int], T)>", "Enumerate zero-based coordinates and cell values in row order.",
  ([v]) => Array.from(search(toGrid(v)), ([position, item]) => tuple(position, item)),
  ex("['AB'] | grid | cells", '[([0, 0], "A"), ([0, 1], "B")]'));
function point(v: Value) {
  const [r, c, ...extra] = fields(v);
  if (extra.length || r === undefined || c === undefined) fail("Expected a coordinate with two components.");
  return [integer(r), integer(c)] as const;
}
add("neighbors", 3, "(Grid<T>, List<Int>, Iterable<List<Int>>) → List<List<Int>>", "List in-bounds offsets in the supplied order.", ([v, pos, offsets]) => {
  const [r, c] = point(pos);
  return Array.from(iterable(offsets), step => { const [dr, dc] = point(step); return [r + dr, c + dc]; })
    .filter(next => lookup(v, next, false) !== undefined);
});
function traceRay(v: Value, pos: Value, dir: Value, includeOrigin: boolean): Value {
  const [r, c] = point(pos);
  const [dr, dc] = point(dir);
  if (!dr && !dc) fail("Ray step must be nonzero.");
  return seq(function* () {
    let row = includeOrigin ? r : r + dr;
    let col = includeOrigin ? c : c + dc;
    while (true) {
      const next = [row, col];
      const item = lookup(v, next, false);
      if (item === undefined) break;
      yield tuple(next, item);
      row += dr;
      col += dc;
    }
  });
}
const raySignature = "(Grid<T>, List<Int>, List<Int>) → Seq<(List<Int>, T)>";
add("ray", 3, raySignature, "Traverse in-bounds positions after the origin along a nonzero step.",
  ([v, pos, dir]) => traceRay(v, pos, dir, false));
add("rayFrom", 3, raySignature, "Traverse from the origin along a nonzero step. An off-grid origin yields an empty sequence.",
  ([v, pos, dir]) => traceRay(v, pos, dir, true),
  ex("['ABC'] | grid | rayFrom([0, 1], [0, 1]) | $last | collect", '["B", "C"]'));
add("pairs", 1, "(Iterable<T>) → List<(T, T)>", "Return each pair in input order with its earlier item first.", ([v]) => {
  const items = [...iterable(v)];
  const result: Value[] = [];
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) result.push(tuple(items[i], items[j]));
  return result;
});
add("cartesian", [0, Infinity], "(List<A>, …) → Seq<(A, …)>", "Emit the Cartesian product lazily, with the last input varying fastest.", args => {
  const lists = args.map(list);
  return seq(function* () {
    if (lists.some(items => !items.length)) return;
    const positions = lists.map(() => 0);
    while (true) {
      yield tuple(...lists.map((items, i) => items[positions[i]]));
      let i = lists.length - 1;
      while (i >= 0 && ++positions[i] === lists[i].length) { positions[i] = 0; i--; }
      if (i < 0) return;
    }
  });
});
add("outer", 3, "(List<A>, List<B>, ((A, B) → C)) → List<List<C>>", "Build a row of pairwise results per left item.", ([a, b, f]) =>
  list(a).map(x => list(b).map(y => invoke(callable(f), [x, y]))));
add("minQueue", 0, "() → MinQueue<T>", "Create an empty persistent min-priority queue.", () => ({ type: "queue" }));
add("push", 3, "(MinQueue<T>, Int, T) → MinQueue<T>", "Insert an entry while keeping the original queue.", ([queue, priority, item]) => {
  if (!tagged(queue, "queue")) fail("Expected a min-priority queue.");
  return { type: "queue", root: joinHeap(queue.root, { priority: integer(priority), item }) };
});
add("popMin", 1, "(MinQueue<T>) → ((Int, T), MinQueue<T>) | None", "Remove a lowest-priority entry or return None.", ([queue]) => {
  if (!tagged(queue, "queue")) fail("Expected a min-priority queue.");
  const root = queue.root;
  return root ? tuple(tuple(root.priority, root.item), { type: "queue", root: popHeap(root) }) : null;
});

const dictionary = new Map(library.map(item => [
  item.name, fn(item.name, item.min, item.evaluate, item.max),
]));

export const reference = [
  { name: "input", signature: "input() → Text", description: "Read the supplied puzzle input.", example: ex("input", "hello", "hello") },
  ...library.map(({ name, signature, description, example }) => ({ name, signature, description, example })),
];
