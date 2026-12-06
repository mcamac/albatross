export type Numeric = bigint | number;
export type Value = string | Numeric | boolean | null | RegExp | Value[] | Tuple | Grid | Interval | Seq | Table | Unique | Queue | Callable;
export type Tuple = { type: "tuple"; items: Value[] };
export type Grid = { type: "grid"; rows: Value[][]; width: number };
export type Interval = { type: "interval"; start: bigint; end: bigint };
export type Seq = { type: "seq"; [Symbol.iterator](): Iterator<Value> };
export type Table = { type: "map"; entries: Map<string, [Value, Value]> };
export type Unique = { type: "set"; entries: Map<string, Value> };
export type Heap = { priority: bigint; item: Value; children?: HeapChild };
export type HeapChild = { node: Heap; next?: HeapChild };
export type Queue = { type: "queue"; root?: Heap };
export type Callable = {
  type: "function";
  name: string;
  min: number;
  max: number;
  call(args: Value[]): Value | TailCall;
};
export type TailCall = { type: "tail"; fn: Callable; args: Value[] };

export function fail(message: string): never { throw new Error(message); }

export function tagged<T extends "tuple" | "grid" | "interval" | "seq" | "map" | "set" | "queue" | "function">(
  value: Value, type: T,
): value is Extract<Value, { type: T }> {
  return value !== null && typeof value === "object" && "type" in value && value.type === type;
}

export function integer(value: Value): bigint {
  return typeof value === "bigint" ? value : fail("Expected an integer.");
}
export function isNumeric(value: Value): value is Numeric {
  return typeof value === "bigint" || typeof value === "number";
}
export function numberValue(value: Value): Numeric {
  return isNumeric(value) ? value : fail("Expected a number.");
}
export function finite(value: number): number {
  if (!Number.isFinite(value)) fail("Float is outside the finite range.");
  return value === 0 ? 0 : value;
}
export function floating(value: Value): number {
  return finite(Number(numberValue(value)));
}
export function text(value: Value): string {
  return typeof value === "string" ? value : fail("Expected text.");
}
export function list(value: Value): Value[] {
  return Array.isArray(value) ? value : fail("Expected a list.");
}
export function fields(value: Value): Value[] { return tagged(value, "tuple") ? value.items : list(value); }
export function natural(value: Value, positive = false): bigint {
  const n = integer(value);
  if (n < (positive ? 1n : 0n)) fail(positive ? "Expected a positive count." : "The count must be nonnegative.");
  return n;
}

export function tuple(...items: Value[]): Tuple { return { type: "tuple", items }; }
export function seq(iterate: () => IterableIterator<Value>): Seq { return { type: "seq", [Symbol.iterator]: iterate }; }
export function interval(start: bigint, end: bigint): Interval {
  return { type: "interval", start, end: end < start ? start : end };
}

export function region(value: Value): Interval {
  return tagged(value, "interval") ? value : fail("Expected an interval.");
}

export function iterable(value: Value): Iterable<Value> {
  if (typeof value === "string" || Array.isArray(value) || tagged(value, "seq")) return value;
  if (tagged(value, "tuple")) return value.items;
  if (tagged(value, "grid")) return value.rows;
  if (tagged(value, "set")) return { [Symbol.iterator]: () => value.entries.values() };
  if (tagged(value, "interval")) return seq(function* () {
    for (let i = value.start; i < value.end; i++) yield i;
  });
  return fail("Expected an iterable value.");
}

export function transform(value: Value, iterate: (items: Iterable<Value>) => IterableIterator<Value>): Value {
  const items = iterable(value);
  const result = seq(() => iterate(items));
  return tagged(value, "seq") ? result : [...result];
}

export function truth(value: Value): boolean {
  if (value === null || value === false || value === 0n || value === 0 || value === "") return false;
  return true;
}

export function key(value: Value): string {
  if (value === null) return "N";
  if (typeof value === "bigint") return "I" + value;
  if (typeof value === "number") return Number.isInteger(value) ? "I" + BigInt(value) : "F" + value;
  if (typeof value === "boolean") return "B" + value;
  if (typeof value === "string") return "T" + JSON.stringify(value);
  if (value instanceof RegExp) return "R" + value;
  if (Array.isArray(value)) return "L" + compoundKey(value.map(key));
  switch (value.type) {
    case "tuple": return "U" + compoundKey(value.items.map(key));
    case "grid": return "G" + value.width + ":" + key(value.rows);
    case "interval": return "V" + value.start + ":" + value.end;
    case "map": return "M" + compoundKey([...value.entries].map(([k, [, v]]) => compoundKey([k, key(v)])).sort());
    case "set": return "S" + compoundKey([...value.entries.keys()].sort());
    default: return fail("Functions, sequences, and queues cannot be structural keys.");
  }
}

function compoundKey(parts: string[]): string {
  return parts.map(part => part.length + ":" + part).join("");
}

export function equal(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (isNumeric(a) && isNumeric(b)) return order(a, b) === 0;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (tagged(a, "seq") || tagged(b, "seq") || tagged(a, "function") || tagged(b, "function") ||
      tagged(a, "queue") || tagged(b, "queue")) return false;
  return key(a) === key(b);
}

export function order(a: Value, b: Value): number {
  if (isNumeric(a) && isNumeric(b) || typeof a === "string" && typeof b === "string" ||
      typeof a === "boolean" && typeof b === "boolean") return a < b ? -1 : a > b ? 1 : 0;
  if (Array.isArray(a) && Array.isArray(b) || tagged(a, "tuple") && tagged(b, "tuple")) {
    const x = fields(a);
    const y = fields(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const result = order(x[i], y[i]);
      if (result) return result;
    }
    return x.length - y.length;
  }
  if (a === null && b === null) return 0;
  return fail("Cannot order values of these types.");
}

export function matches(test: Value, value: Value) {
  return tagged(test, "function") ? truth(invoke(test, [value])) : equal(test, value);
}

export function fn(name: string, min: number, call: Callable["call"], max = min): Callable {
  return { type: "function", name, min, max, call };
}

export function callable(value: Value): Callable {
  return tagged(value, "function") ? value : fail("Expected a callable stage.");
}

export function invoke(initial: Callable, supplied: Value[]): Value {
  let current = initial;
  let args = supplied;
  while (true) {
    if (args.length < current.min || args.length > current.max) {
      const expected = current.min === current.max ? String(current.min)
        : current.max === Infinity ? "at least " + current.min : current.min + " to " + current.max;
      fail(current.name + " expects " + expected + " input(s), got " + args.length + ".");
    }
    const value = current.call(args);
    if (value !== null && typeof value === "object" && "type" in value && value.type === "tail") {
      current = value.fn;
      args = value.args;
    } else {
      return value;
    }
  }
}

export function table(pairs: Iterable<Value>): Table {
  const entries = new Map<string, [Value, Value]>();
  for (const pair of pairs) {
    const items = fields(pair);
    if (items.length !== 2) fail("Expected a key-value pair.");
    const hash = key(items[0]);
    if (entries.has(hash)) fail("Duplicate map key.");
    entries.set(hash, [items[0], items[1]]);
  }
  return { type: "map", entries };
}

export function unique(items: Iterable<Value>): Unique {
  return { type: "set", entries: new Map(Array.from(items, item => [key(item), item])) };
}

export function makeGrid(rows: Value[][], width = rows[0]?.length ?? 0): Grid {
  if (rows.some(row => row.length !== width)) fail("Grid rows must have equal lengths.");
  return { type: "grid", rows, width };
}

export function toGrid(value: Value): Grid {
  if (tagged(value, "grid")) return value;
  return makeGrid(list(value).map(row => typeof row === "string" ? [...row] : list(row)));
}

export function lookup(value: Value, index: Value, fromEnd = true): Value | undefined {
  if (tagged(value, "map")) return value.entries.get(key(index))?.[1];
  if (Array.isArray(index) || tagged(index, "tuple")) {
    const pos = fields(index);
    if (pos.length !== 2) fail("Expected a coordinate with two components.");
    const rows = tagged(value, "grid") ? value.rows : list(value);
    const col = integer(pos[1]);
    const row = at(rows, pos[0], fromEnd);
    return row === undefined ? undefined : lookup(row, col, fromEnd);
  }
  if (tagged(value, "grid")) return at(value.rows, index, fromEnd);
  if (tagged(value, "interval")) {
    const count = value.end - value.start;
    let i = integer(index);
    if (fromEnd && i < 0n) i += count;
    return i < 0n || i >= count ? undefined : value.start + i;
  }
  const items = typeof value === "string" ? [...value] : fields(value);
  return at(items, index, fromEnd);
}

function at<T>(items: T[], index: Value, fromEnd: boolean) {
  let i = integer(index);
  if (fromEnd && i < 0n) i += BigInt(items.length);
  return i < 0n || i >= items.length ? undefined : items[Number(i)];
}

export function updated(value: Value, indices: Iterable<Value>, item: Value): Value {
  if (tagged(value, "map")) {
    const entries = new Map(value.entries);
    for (const index of indices) entries.set(key(index), [index, item]);
    return { type: "map", entries };
  }
  const grid = tagged(value, "grid");
  const rows = grid ? value.rows.slice() : undefined;
  const items = grid ? [] : fields(value).slice();
  const copied = new Set<number>();
  const position = (index: Value, length: number) => {
    let i = integer(index);
    if (i < 0n) i += BigInt(length);
    if (i < 0n || i >= length) fail("Index out of bounds.");
    return Number(i);
  };
  for (const index of indices) {
    if (rows && grid) {
      const coords = fields(index);
      if (coords.length !== 2) fail("Expected a coordinate with two components.");
      const row = position(coords[0], rows.length);
      const col = position(coords[1], value.width);
      if (!copied.has(row)) {
        rows[row] = rows[row].slice();
        copied.add(row);
      }
      rows[row][col] = item;
    } else {
      items[position(index, items.length)] = item;
    }
  }
  if (rows && grid) return makeGrid(rows, value.width);
  return tagged(value, "tuple") ? tuple(...items) : items;
}

function replaceAtPath(value: Value, path: Value[], replacement: (container: Value, index: Value | undefined) => Value): Value {
  const parents: { container: Value; index: Value }[] = [];
  let container = value;
  for (let step = 0; step < path.length; step++) {
    const index = path[step];
    parents.push({ container, index });
    if (step === path.length - 1) break;
    const child = lookup(container, index);
    if (child === undefined) fail(`Index or key not found at path step ${step + 1}.`);
    container = child;
  }
  const item = replacement(container, path.at(-1));
  return parents.reduceRight((child, { container, index }) => updated(container, [index], child), item);
}

export function updatedAtPath(value: Value, path: Value[], item: Value): Value {
  return replaceAtPath(value, path, () => item);
}

export function modifyAtPath(value: Value, path: Value[], modify: (current: Value) => Value): Value {
  return replaceAtPath(value, path, (container, index) => {
    if (index === undefined) return modify(container);
    const current = lookup(container, index);
    if (current === undefined && !tagged(container, "map")) fail("Index out of bounds.");
    return modify(current ?? null);
  });
}

export function format(value: Value, nested = false): string {
  if (value === null) return "None";
  if (typeof value === "number") {
    const rendered = String(value);
    return /[.e]/.test(rendered) ? rendered : rendered + ".0";
  }
  if (typeof value === "string" && nested) return JSON.stringify(value);
  if (typeof value !== "object" || value instanceof RegExp) return String(value);
  const joined = (items: Iterable<Value>) => Array.from(items, item => format(item, true)).join(", ");
  if (Array.isArray(value)) return "[" + joined(value) + "]";
  switch (value.type) {
    case "tuple": return "(" + joined(value.items) + (value.items.length === 1 ? "," : "") + ")";
    case "map": return "{" + Array.from(value.entries.values(), ([k, v]) => format(k, true) + ": " + format(v, true)).join(", ") + "}";
    case "set": return "Set(" + joined(value.entries.values()) + ")";
    case "grid": return format(value.rows, true);
    case "interval": return value.start + "..<" + value.end;
    case "function": return "<" + value.name + ">";
    case "seq": return "<Seq>";
    case "queue": return "<MinQueue>";
  }
}
