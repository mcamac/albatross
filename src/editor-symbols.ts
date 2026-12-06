import { parse, type Expr } from "./syntax";

export type Definition = {
  name: string;
  offset: number;
  kind: "binding" | "local" | "parameter";
};

export function analyzeSymbols(source: string) {
  const definitions = new Map<number, Definition>();
  const references = new Map<number, Definition>();
  const globals = new Map<string, Definition>();
  const firstGlobal = new Map<string, Definition>();
  const declarations = new Map<Expr, Definition[]>();
  const statements = parse(source, true);

  function declare(pattern: Expr, kind: Definition["kind"]): Definition[] {
    switch (pattern.kind) {
      case "name": {
        const definition = { name: pattern.name, offset: pattern.offset, kind };
        definitions.set(pattern.offset, definition);
        return [definition];
      }
      case "group": case "spread": return declare(pattern.body, kind);
      case "list": case "tuple": return pattern.items.flatMap(item => declare(item, kind));
      default: return [];
    }
  }

  function add(scope: Map<string, Definition>, items: Definition[]) {
    for (const item of items) scope.set(item.name, item);
  }

  for (const { pattern } of statements) {
    if (!pattern) continue;
    const bindings = declare(pattern, "binding");
    declarations.set(pattern, bindings);
    for (const item of bindings) if (!firstGlobal.has(item.name)) firstGlobal.set(item.name, item);
  }

  function visit(node: Expr, scope: Map<string, Definition>, deferred: boolean) {
    const walk = (item: Expr | undefined) => {
      if (item) visit(item, scope, deferred);
    };
    switch (node.kind) {
      case "name": {
        const found = scope.get(node.name) ?? (deferred ? firstGlobal.get(node.name) : undefined);
        if (found) references.set(node.offset, found);
        break;
      }
      case "lambda": {
        const inner = new Map(scope);
        for (const pattern of node.params) add(inner, declare(pattern, "parameter"));
        visit(node.body, inner, true);
        break;
      }
      case "let": {
        walk(node.value);
        const inner = new Map(scope);
        add(inner, declare(node.pattern, "local"));
        visit(node.body, inner, deferred);
        break;
      }
      case "pipeline": visit(node.body, scope, true); break;
      case "group": case "spread": case "unary": walk(node.body); break;
      case "tuple": case "list": node.items.forEach(walk); break;
      case "map": node.entries.forEach(([k, v]) => { walk(k); walk(v); }); break;
      case "call": walk(node.callee); node.args.forEach(walk); break;
      case "pipe": walk(node.head); node.stages.forEach(({ stage }) => walk(stage)); break;
      case "lookup": walk(node.body); walk(node.key); walk(node.end); break;
      case "with":
        walk(node.body);
        node.updates.forEach(({ path, value }) => { path.forEach(walk); walk(value); });
        break;
      case "binary": walk(node.left); walk(node.right); break;
      case "compare": walk(node.left); node.comparisons.forEach(({ right }) => walk(right)); break;
      case "conditional": walk(node.test); walk(node.yes); walk(node.no); break;
      case "switch":
        walk(node.subject);
        node.cases.forEach(({ test, result }) => { walk(test); walk(result); });
        break;
    }
  }

  for (const { pattern, expression } of statements) {
    visit(expression, globals, false);
    if (pattern) add(globals, declarations.get(pattern)!);
  }
  return { definitions, references };
}
