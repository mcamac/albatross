import { LanguageError, parse, type Expr } from "./syntax";
import { applyOperator, binary, broadcast, builtin, enumerate, fold, isCallback, mapEach } from "./stdlib";
import {
  callable, equal, fail, fields, fn, format, integer, invoke, iterable, lookup, modifyAtPath, numberValue, table, tagged, truth, tuple,
  type Callable, type TailCall, type Value,
} from "./values";

export { reference } from "./stdlib";
export { format, type Value } from "./values";

type Fanout = { type: "fanout"; values: Value[] };
type Result = Value | Fanout | TailCall;
export type Preview = { type: string; value: string; inline?: string };
export type EditorTrace = {
  definitions: { offset: number; value: Preview }[];
  reads: { offset: number; definition?: number; value: Preview }[];
  stages: { offset: number; outputs: Preview[] }[];
  output?: { end: number; values: Preview[] };
};
type Trace = {
  bindings: { name: string; line: number; value: Preview }[];
  stages: { label: string; line: number; column: number; inputs: Preview[]; outputs: Preview[] }[];
  truncated: boolean;
  editor: EditorTrace;
};
type Context = {
  input: Callable;
  record?: (stage: Expr, inputs: Value[], output: Result) => void;
  observe?: {
    definition(offset: number, value: Value): void;
    read(offset: number, value: Value, definition?: number): void;
    stage(offset: number, result: Result): void;
  };
};
type Env = { names: Map<string, Value>; sites?: Map<string, number>; parent?: Env; context: Context };

function group(node: Expr): Expr {
  while (node.kind === "group") node = node.body;
  return node;
}

function local(env: Env): Env {
  return { names: new Map(), sites: env.sites && new Map(), parent: env, context: env.context };
}

function bind(pattern: Expr, value: Value, env: Env) {
  const node = group(pattern);
  if (node.kind === "name") {
    env.names.set(node.name, value);
    env.sites?.set(node.name, node.offset);
    return;
  }
  if (node.kind === "slot" && node.index === 1) return;
  if (node.kind !== "list" && node.kind !== "tuple") fail("Expected a binding pattern.");
  if (node.kind === "tuple" && !tagged(value, "tuple") || node.kind === "list" && !Array.isArray(value)) {
    fail("Value does not match the " + node.kind + " pattern.");
  }
  const items = fields(value);
  const rest = node.items.at(-1)?.kind === "spread";
  const fixed = node.items.length - Number(rest);
  if (rest ? items.length < fixed : items.length !== fixed) fail("Value does not match the pattern length.");
  for (let i = 0; i < fixed; i++) bind(node.items[i], items[i], env);
  const suffix = node.items.at(-1);
  if (suffix?.kind === "spread") bind(suffix.body, items.slice(fixed), env);
}

function recordDefinitions(env: Env) {
  if (!env.sites) return;
  for (const [id, offset] of env.sites) env.context.observe?.definition(offset, env.names.get(id)!);
}

function name(env: Env, id: string, offset: number): Value {
  for (let scope: Env | undefined = env; scope; scope = scope.parent) {
    if (scope.names.has(id)) {
      const value = scope.names.get(id)!;
      env.context.observe?.read(offset, value, scope.sites?.get(id));
      return value;
    }
  }
  if (id === "input") return env.context.input;
  return builtin(id) ?? fail("Unknown stage '" + id + "'.");
}

function isTail(value: Result): value is TailCall {
  return value !== null && typeof value === "object" && "type" in value && value.type === "tail";
}

function isFanout(value: Result): value is Fanout {
  return value !== null && typeof value === "object" && "type" in value && value.type === "fanout";
}

function one(value: Result): Value {
  if (isTail(value)) return invoke(value.fn, value.args);
  if (isFanout(value)) fail("Expected one value, got " + value.values.length + " pipeline outputs.");
  return value;
}

function outputs(result: Result): Value[] { return isFanout(result) ? result.values : [one(result)]; }

function call(fn: Callable, args: Value[], tail: boolean): Value | TailCall {
  return tail ? { type: "tail", fn, args } : invoke(fn, args);
}

function callee(node: Expr, env: Env, slots?: Value[]) {
  return callable(node.kind === "name" ? name(env, node.name, node.offset) : one(evaluate(node, env, slots)));
}

const slotCounts = new WeakMap<Expr, number>();

function slotsIn(node: Expr): number {
  const saved = slotCounts.get(node);
  if (saved !== undefined) return saved;
  const count = countSlots(node);
  slotCounts.set(node, count);
  return count;
}

function countSlots(node: Expr): number {
  const max = (items: Expr[]) => items.reduce((n, item) => Math.max(n, slotsIn(item)), 0);
  switch (node.kind) {
    case "slot": return node.index;
    case "pipe": return slotsIn(node.head);
    case "group": case "spread": return slotsIn(node.body);
    case "unary": return ["$", "$@", "@", "&", "~", "."].includes(node.op) ? 0 : slotsIn(node.body);
    case "list": case "tuple": return max(node.items);
    case "map": return max(node.entries.flat());
    case "call": {
      const callee = node.callee;
      const args = node.args.filter((_, i) => callee.kind !== "name" ||
        !(isCallback(callee.name, i, node.args.length) || isCallback(callee.name, i + 1, node.args.length + 1)));
      return max([callee, ...args]);
    }
    case "binary": return max([node.left, node.right]);
    case "compare": return max([node.left, ...node.comparisons.map(item => item.right)]);
    case "conditional": return max([node.test, node.yes, ...(node.no ? [node.no] : [])]);
    case "lookup": return max([node.body, ...(node.key ? [node.key] : []), ...(node.end ? [node.end] : [])]);
    case "with": return max([node.body, ...node.updates.flatMap(update => update.path)]);
    case "let": return max([node.value, node.body]);
    case "switch": return max([node.subject, ...node.cases.flatMap(item => item.test ? [item.test, item.result] : [item.result])]);
    default: return 0;
  }
}

function stageFunction(node: Expr, env: Env): Callable {
  const body = group(node);
  return fn("stage", 0, args => {
    const result = stage(body, args, env, true);
    return isFanout(result) ? fail("Expected one callback result.") : result;
  }, Infinity);
}

function callback(node: Expr, env: Env, slots?: Value[]): Value {
  const body = group(node);
  if (body.kind === "pipe" || slotsIn(body)) return stageFunction(body, env);
  return one(evaluate(body, env, slots));
}

function argsFor(node: Extract<Expr, { kind: "call" }>, incoming: Value[], env: Env, slots?: Value[]) {
  const args = [...incoming];
  const callee = node.callee;
  for (let i = 0; i < node.args.length; i++) {
    const arg = node.args[i];
    if (arg.kind === "spread") args.push(...iterable(one(evaluate(arg.body, env, slots))));
    else if (callee.kind === "name" && isCallback(callee.name, incoming.length + i, incoming.length + node.args.length)) {
      args.push(callback(arg, env, slots));
    } else {
      args.push(one(evaluate(arg, env, slots)));
    }
  }
  return args;
}

function pipe(node: Extract<Expr, { kind: "pipe" }>, current: Result, env: Env, tail: boolean): Result {
  for (let i = 0; i < node.stages.length; i++) {
    const { stage: next, optional } = node.stages[i];
    const args = outputs(current);
    if (optional && args.length !== 1) fail("An optional pipe expects exactly one input.");
    if (!optional || args[0] !== null) current = stage(next, args, env, tail && i === node.stages.length - 1);
  }
  return current;
}

function section(f: Callable, right: Value): Callable {
  return fn(f.name, 1, ([left]) => call(f, [left, right], true));
}

function modifier(node: Extract<Expr, { kind: "unary" }>, env: Env, slots?: Value[]): Value {
  const arg = group(node.body);
  switch (node.op) {
    case "$": return fn("$", 1, ([items]) => mapEach(items, stageFunction(arg, env), "map"));
    case "$@": return fn("$@", 1, ([items]) => mapEach(items, stageFunction(arg, env), "filterMap"));
    case "@": return fn("@", 1, ([items]) => {
      const mask = ["list", "compare", "binary", "lookup"].includes(arg.kind) && slotsIn(arg) === 0;
      const value = mask || arg.kind === "name" ? one(evaluate(arg, env, slots)) : stageFunction(arg, env);
      return mapEach(items, value, "filter");
    });
    case "~": return fn("~", 1, ([items]) => call(stageFunction(arg, env), fields(items), true));
    case "&": {
      const seeded = arg.kind === "tuple" && arg.items.length === 2;
      const step = stageFunction(seeded ? arg.items[1] : arg, env);
      return fn("&", 1, ([items]) => fold(items, step, seeded ? [one(evaluate(arg.items[0], env, slots))] : []));
    }
    case ".": {
      const f = arg.kind === "list"
        ? arg.items.map(item => stageFunction(item, env))
        : stageFunction(arg, env);
      return fn(".", 1, args => broadcast(f, args), Infinity);
    }
    case "#": return enumerate(one(evaluate(arg, env, slots)));
    case "-": return -numberValue(one(evaluate(arg, env, slots)));
    case "!": case "not": {
      const result = one(evaluate(arg, env, slots));
      return tagged(result, "function")
        ? fn("!", result.min, args => !truth(invoke(result, args)), result.max)
        : !truth(result);
    }
    default: return fail("Unknown modifier '" + node.op + "'.");
  }
}

function stage(expression: Expr, args: Value[], env: Env, tail = false): Result {
  const node = group(expression);
  try {
    const arity = slotsIn(node);
    let result: Result;
    if (node.kind === "pipe") {
      const head = stage(node.head, args, env);
      result = pipe(node, head, env, tail);
    } else if (arity > 0) {
      if (arity !== args.length) fail("Stage expects " + arity + " input(s), got " + args.length + ".");
      result = evaluate(node, env, args, tail);
    } else if (node.kind === "call") {
      result = call(callee(node.callee, env), argsFor(node, args, env), tail);
    } else if (node.kind === "tuple" || node.kind === "list") {
      if (node.kind === "tuple" && node.items.length < 2) fail("Fan-out needs at least two branches.");
      const values = node.items.map(branch => one(stage(branch, args, env)));
      result = node.kind === "list" ? values : { type: "fanout", values };
    } else {
      result = call(callable(one(evaluate(node, env))), args, tail);
    }
    if (!isTail(result)) {
      env.context.record?.(node, args, result);
      env.context.observe?.stage(node.offset, result);
    }
    return result;
  } catch (error) {
    throw atNode(error, node);
  }
}

function expanded(items: Expr[], env: Env, slots?: Value[]) {
  const values: Value[] = [];
  for (const item of items) {
    if (item.kind === "spread") values.push(...iterable(one(evaluate(item.body, env, slots))));
    else values.push(one(evaluate(item, env, slots)));
  }
  return values;
}

function atNode(error: unknown, node: { offset: number }) {
  return error instanceof LanguageError ? error : new LanguageError(error instanceof Error ? error.message : String(error), node.offset);
}

function evaluate(expression: Expr, env: Env, slots?: Value[], tail = false): Result {
  const node = group(expression);
  const value = (item: Expr) => one(evaluate(item, env, slots));
  try {
    switch (node.kind) {
      case "literal": return node.value;
      case "slot": {
        if (!slots || node.index > slots.length) fail("Placeholder requires a pipeline stage or a callback.");
        const item = slots[node.index - 1];
        env.context.observe?.read(node.offset, item);
        return item;
      }
      case "name": {
        const result = name(env, node.name, node.offset);
        if (result !== env.context.input) return result;
        const input = invoke(env.context.input, []);
        env.context.observe?.read(node.offset, input);
        return input;
      }
      case "list": {
        if (node.items.length === 1 && node.items[0].kind === "binary" && node.items[0].op === "..") return value(node.items[0]);
        return expanded(node.items, env, slots);
      }
      case "tuple": return tuple(...expanded(node.items, env, slots));
      case "map": return table(node.entries.map(([k, v]) => tuple(value(k), value(v))));
      case "operator": return binary(node.op);
      case "unary": return modifier(node, env, slots);
      case "call": {
        const f = callee(node.callee, env, slots);
        const args = argsFor(node, [], env, slots);
        if (node.callee.kind === "operator" && args.length === 1) return section(f, args[0]);
        const result = call(f, args, tail);
        if (!isTail(result)) env.context.observe?.stage(node.offset, result);
        return result;
      }
      case "pipe": return pipe(node, evaluate(node.head, env, slots), env, tail);
      case "pipeline": return stageFunction(node.body, env);
      case "lookup": {
        const from = value(node.body);
        if (node.slice) {
          const items = typeof from === "string" ? [...from] : fields(from);
          const start = node.key ? Number(integer(value(node.key))) : 0;
          const end = node.end ? Number(integer(value(node.end))) : items.length;
          const result = items.slice(start, end);
          return typeof from === "string" ? result.join("") : tagged(from, "tuple") ? tuple(...result) : result;
        }
        if (!node.key) fail("Expected an index.");
        const item = lookup(from, value(node.key));
        return item !== undefined ? item : node.optional ? null : fail("Index or key not found.");
      }
      case "with": {
        let result = value(node.body);
        for (const update of node.updates) {
          try {
            const path = update.path.map(value);
            result = modifyAtPath(result, path, current => one(evaluate(update.value, env, [current])));
          } catch (error) {
            throw atNode(error, update);
          }
        }
        return result;
      }
      case "binary": {
        const a = value(node.left);
        if (node.op === "??") return a === null ? evaluate(node.right, env, slots, tail) : a;
        if (node.op === "and" && !truth(a)) return false;
        if (node.op === "or" && truth(a)) return true;
        return applyOperator(node.op, a, value(node.right));
      }
      case "compare": {
        let a = value(node.left);
        for (const { op, right } of node.comparisons) {
          const b = value(right);
          if (!truth(applyOperator(op, a, b))) return false;
          a = b;
        }
        return true;
      }
      case "conditional": {
        const branch = truth(value(node.test)) ? node.yes : node.no;
        return branch ? evaluate(branch, env, slots, tail) : null;
      }
      case "switch": {
        const subject = value(node.subject);
        for (const { test, result } of node.cases) {
          if (!test || equal(subject, value(test))) return evaluate(result, env, slots, tail);
        }
        return null;
      }
      case "lambda": return fn("function", node.params.length, args => {
        const scope = local(env);
        for (let i = 0; i < args.length; i++) bind(node.params[i], args[i], scope);
        recordDefinitions(scope);
        const result = evaluate(node.body, scope, undefined, true);
        return isFanout(result) ? fail("Expected one function result.") : result;
      });
      case "let": {
        const item = value(node.value);
        if (node.optional && item === null) return null;
        const scope = local(env);
        bind(node.pattern, item, scope);
        recordDefinitions(scope);
        return evaluate(node.body, scope, slots, tail);
      }
      case "spread": return fail("Spread needs a list, tuple, or argument list.");
      default: return fail("Invalid expression.");
    }
  } catch (error) {
    throw atNode(error, node);
  }
}

function clipPreview(text: string, budget: number) {
  return text.length <= budget ? text : text.slice(0, budget - 1) + "…";
}

function previewItems<T>(
  items: Iterable<T>, size: number, open: string, close: string, budget: number,
  render: (item: T, budget: number) => string,
) {
  if (budget <= open.length + close.length) return "…";
  const parts: string[] = [];
  let remaining = budget - open.length - close.length;
  for (const item of items) {
    const hasMore = parts.length + 1 < size;
    const available = remaining - (hasMore ? 3 : 0);
    if (parts.length === 8 || available < 1) break;
    // Give early children space for real values while reserving room to sample siblings.
    const share = hasMore ? Math.max(10, Math.ceil(budget * .55)) : available;
    const part = render(item, Math.min(available, share));
    parts.push(part);
    remaining -= part.length + 2;
  }
  if (parts.length < size) parts.push("…");
  return open + parts.join(", ") + close;
}

function showPreview(item: Value, budget: number, depth: number): string {
  if (!depth || budget < 1) return "…";
  const render = (value: Value, room: number) => showPreview(value, room, depth - 1);
  if (Array.isArray(item) || tagged(item, "tuple")) {
    const items = fields(item);
    const open = Array.isArray(item) ? "[" : "(";
    const close = Array.isArray(item) ? "]" : items.length === 1 ? ",)" : ")";
    return previewItems(items, items.length, open, close, budget, render);
  }
  if (typeof item === "string") {
    let length = Math.min(item.length, budget);
    let quoted = JSON.stringify(item.slice(0, length) + (length < item.length ? "…" : ""));
    while (quoted.length > budget && length > 0) {
      length = Math.floor(length / 2);
      quoted = JSON.stringify(item.slice(0, length) + "…");
    }
    return quoted.length <= budget ? quoted : "…";
  }
  if (tagged(item, "map")) {
    return previewItems(item.entries.values(), item.entries.size, "{", "}", budget, ([k, v], room) => {
      if (room < 5) return "…";
      const left = render(k, Math.floor(room / 2));
      return left + ": " + render(v, room - left.length - 2);
    });
  }
  if (tagged(item, "set")) return previewItems(item.entries.values(), item.entries.size, "Set(", ")", budget, render);
  if (tagged(item, "grid")) return showPreview(item.rows, budget, depth);
  return clipPreview(format(item), budget);
}

function preview(value: Value): Preview {
  const rendered = showPreview(value, 400, 10);
  let type: string;
  let size = "";
  if (Array.isArray(value)) {
    type = "List · " + value.length;
    size = value.length + " items · ";
  } else if (tagged(value, "grid")) {
    const shape = value.rows.length + "×" + value.width;
    type = "Grid · " + shape;
    size = shape + " · ";
  } else if (tagged(value, "map") || tagged(value, "set")) {
    type = (value.type === "map" ? "Map" : "Set") + " · " + value.entries.size;
    size = value.entries.size + " entries · ";
  } else if (value === null) type = "None";
  else if (typeof value === "bigint") type = "Int";
  else if (typeof value === "number") type = "Float";
  else if (typeof value === "boolean") type = "Bool";
  else if (typeof value === "string") type = "Text";
  else if (value instanceof RegExp) type = "Pattern";
  else type = value.type[0].toUpperCase() + value.type.slice(1);
  const inline = rendered.length > 57 ? size + showPreview(value, 57 - size.length, 10) : undefined;
  return { type, value: rendered, inline };
}

function location(source: string, offset: number) {
  const lines = source.slice(0, offset).split(/\r\n?|\n/);
  return { line: lines.length, column: lines.at(-1)!.length + 1 };
}

function editorObservations() {
  const definitions = new Map<number, Value>();
  const reads = new Map<number, { value: Value; definition?: number }>();
  const stages = new Map<number, Result>();
  // Retain the latest value per source position and format it only once after evaluation.
  function remember<T>(sites: Map<number, T>, offset: number, value: T) {
    if (sites.size < 512 || sites.has(offset)) sites.set(offset, value);
  }
  const observe: NonNullable<Context["observe"]> = {
    definition: (offset, value) => remember(definitions, offset, value),
    read: (offset, value, definition) => remember(reads, offset, { value, definition }),
    stage: (offset, result) => remember(stages, offset, result),
  };
  const finish = (): EditorTrace => ({
    definitions: Array.from(definitions, ([offset, value]) => ({ offset, value: preview(value) })),
    reads: Array.from(reads, ([offset, { definition, value }]) => ({ offset, definition, value: preview(value) })),
    stages: Array.from(stages, ([offset, result]) => ({ offset, outputs: outputs(result).map(preview) })),
  });
  return { observe, finish };
}

export function run(source: string, input?: string, debug = false) {
  const start = performance.now();
  const observations = debug ? editorObservations() : undefined;
  const trace: Trace | undefined = debug ? {
    bindings: [], stages: [], truncated: false, editor: { definitions: [], reads: [], stages: [] },
  } : undefined;
  try {
    const env: Env = {
      context: { input: builtin("input", input)!, observe: observations?.observe },
      names: new Map(), sites: debug ? new Map() : undefined,
    };
    if (trace) env.context.record = (node, inputs, result) => {
      if (trace.stages.length >= 160) { trace.truncated = true; return; }
      const label = node.kind === "name" ? node.name
        : node.kind === "call" && node.callee.kind === "name" ? node.callee.name
        : node.kind === "unary" || node.kind === "operator" || node.kind === "binary" ? node.op
        : node.kind === "list" || node.kind === "tuple" ? "Fan-out" : node.kind;
      trace.stages.push({ label, ...location(source, node.offset), inputs: inputs.map(preview), outputs: outputs(result).map(preview) });
    };
    const bound = new Map<string, Trace["bindings"][number]>();
    let output = "";
    for (const { pattern, expression, end } of parse(source)) {
      const result = evaluate(expression, env);
      if (pattern) {
        const bindings = local(env);
        try { bind(pattern, one(result), bindings); } catch (error) { throw atNode(error, pattern); }
        recordDefinitions(bindings);
        for (const [id, value] of bindings.names) {
          env.names.set(id, value);
          const offset = bindings.sites?.get(id);
          if (trace && offset !== undefined) {
            env.sites!.set(id, offset);
            bound.set(id, { name: id, line: location(source, offset).line, value: preview(value) });
          }
        }
        if (trace) trace.bindings = [...bound.values()];
      } else {
        const values = outputs(result);
        output = values.map(value => format(value)).join("\n");
        if (trace) trace.editor.output = { end, values: values.map(preview) };
      }
    }
    return { ok: true as const, output, elapsed: performance.now() - start, trace };
  } catch (error) {
    const offset = error instanceof LanguageError ? error.offset : 0;
    return {
      ok: false as const,
      message: error instanceof Error ? error.message : String(error),
      ...location(source, offset),
      elapsed: performance.now() - start,
      trace,
    };
  } finally {
    if (trace && observations) Object.assign(trace.editor, observations.finish());
  }
}
