export class LanguageError extends Error {
  constructor(message: string, readonly offset: number) { super(message); }
}

export type Expr = { offset: number } & (
  | { kind: "literal"; value: string | bigint | number | boolean | null | RegExp }
  | { kind: "name"; name: string }
  | { kind: "slot"; index: number }
  | { kind: "group"; body: Expr }
  | { kind: "list" | "tuple"; items: Expr[] }
  | { kind: "spread"; body: Expr }
  | { kind: "map"; entries: [Expr, Expr][] }
  | { kind: "call"; callee: Expr; args: Expr[] }
  | { kind: "pipe"; head: Expr; stages: { optional: boolean; stage: Expr }[] }
  | { kind: "pipeline"; body: Expr }
  | { kind: "operator"; op: string }
  | { kind: "unary"; op: string; body: Expr }
  | { kind: "binary"; op: string; left: Expr; right: Expr }
  | { kind: "compare"; left: Expr; comparisons: { op: string; right: Expr }[] }
  | { kind: "conditional"; test: Expr; yes: Expr; no?: Expr }
  | { kind: "lookup"; body: Expr; key?: Expr; end?: Expr; slice: boolean; optional: boolean }
  | { kind: "with"; body: Expr; updates: { path: Expr[]; value: Expr; offset: number }[] }
  | { kind: "lambda"; params: Expr[]; body: Expr }
  | { kind: "let"; pattern: Expr; value: Expr; body: Expr; optional: boolean }
  | { kind: "switch"; subject: Expr; cases: { test?: Expr; result: Expr }[] }
);

type Token = { text: string; offset: number; newline: boolean };
type Statement = { pattern?: Expr; expression: Expr; end: number };
export type LayoutHints = {
  tightBefore: Set<number>;
  tightAfter: Set<number>;
  ternaryColons: Set<number>;
  blocks: Set<number>;
  pipelineStarts: Set<number>;
};
const precedence = new Map([
  ["?", 1], ["??", 2], ["|", 3], ["?|", 3], ["or", 4], ["and", 5],
  ["==", 6], ["!=", 6], ["<", 6], ["<=", 6], [">", 6], [">=", 6], ["in", 6],
  ["..", 7], ["..<", 7], ["+", 8], ["-", 8], ["*", 9], ["/", 9], ["//", 9], ["%", 9], ["^", 10],
]);
const operators = new Set(["+", "-", "*", "/", "//", "%", "^", "==", "!=", "<", "<=", ">", ">=", "in", "and", "or"]);
const identifier = /^[a-zA-Z_][a-zA-Z_0-9]*$/;
const slot = /^_(\d*)$/;
const empty = new Set<string>();
const bindingOperators = new Set(["=", "<-"]);
export const tokensPattern = /\s+|--[^\r\n]*|<-|->|\.\.\.|\.\.<|\.\.|\?\[|\?\||\?\?|\$@|\.(?:==|!=|<=|>=|\/\/|[\/+*%^<>-])|\/\/|==|!=|<=|>=|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_][a-zA-Z_0-9]*|"(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*'|\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[dgimsuvy]*|[^\s]/gy;
export const startsNumber = /^(?:\d|\.\d)/;
export const decimalNumber = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export function isRegexLiteral(token: string) { return token.startsWith("/") && token.length > 2; }

const beforeOperand = new Set(["let", "switch", "else", "in", "and", "or", "not"]);
export function canStartRegex(previous: string) {
  if (beforeOperand.has(previous)) return true;
  return !(identifier.test(previous) || startsNumber.test(previous) || /^['")\]}]/.test(previous) || isRegexLiteral(previous));
}

export function* lexemes(source: string): Generator<Token> {
  const pattern = new RegExp(tokensPattern);
  let newline = false;
  let previous = "";
  let offset = 0;
  while (offset < source.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(source);
    if (!match) throw new LanguageError("Invalid token.", offset);
    let text = match[0];
    if (!newline && isRegexLiteral(text) && !canStartRegex(previous)) {
      text = "/";
      pattern.lastIndex = offset + 1;
    }
    yield { text, offset, newline };
    if (/^\s/.test(text)) {
      newline ||= /[\r\n]/.test(text);
    } else if (!text.startsWith("--")) {
      previous = text;
      newline = false;
    }
    offset = pattern.lastIndex;
  }
  yield { text: "", offset, newline };
}

function readText(text: string): string {
  if (text.startsWith('"')) return JSON.parse(text);
  return text.slice(1, -1).replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|.)/g, (_, escaped: string) => {
    if (escaped.startsWith("u") && escaped.length > 1) {
      return String.fromCodePoint(parseInt(escaped.replace(/[u{}]/g, ""), 16));
    }
    const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "0": "\0" };
    return escapes[escaped] ?? escaped;
  });
}

class Parser {
  private index = 0;
  private readonly tokens: Token[];

  constructor(source: string, private readonly layout?: LayoutHints) {
    this.tokens = [...lexemes(source)].filter(({ text }) => !/^\s/.test(text) && !text.startsWith("--"));
  }
  private get token() { return this.tokens[this.index]; }
  private get text() { return this.token.text; }
  private read() {
    const token = this.token;
    if (token.text) this.index++;
    return token;
  }
  private eat(text: string) {
    if (this.text !== text) return false;
    this.read();
    return true;
  }
  private eatBinding() {
    if (!bindingOperators.has(this.text)) return false;
    this.read();
    return true;
  }
  private expect(text: string) {
    if (!this.eat(text)) throw new LanguageError("Expected '" + text + "'.", this.token.offset);
  }

  private separated(close: string): Expr[] {
    const items: Expr[] = [];
    while (!this.eat(close)) {
      items.push(this.expression());
      if (!this.eat(",")) {
        this.expect(close);
        break;
      }
    }
    return items;
  }

  private readIndex() {
    let key = this.text === ":" ? undefined : this.expression(1, new Set([":"]));
    if (key && this.eat(",")) {
      key = { kind: "list", items: [key, ...this.separated("]")], offset: key.offset };
      return { key, slice: false };
    }
    const colon = this.token.offset;
    const slice = this.eat(":");
    if (slice) {
      this.layout?.tightBefore.add(colon);
      this.layout?.tightAfter.add(colon);
    }
    const end = slice && this.text !== "]" ? this.expression() : undefined;
    this.expect("]");
    return { key, end, slice };
  }

  private withUpdates(body: Expr, offset: number): Expr {
    this.layout?.blocks.add(this.token.offset);
    this.expect("{");
    const updates: Extract<Expr, { kind: "with" }>["updates"] = [];
    while (!this.eat("}")) {
      const offset = this.token.offset;
      const path: Expr[] = [];
      do {
        this.expect("[");
        const { key, slice } = this.readIndex();
        if (!key || slice) throw new LanguageError("Expected a single update key or coordinate.", offset);
        path.push(key);
        if (this.text === "[") this.layout?.tightBefore.add(this.token.offset);
      } while (this.text === "[");
      this.expect("=");
      updates.push({ path, value: this.expression(), offset });
      if (this.eat(",") || (this.text && this.token.newline)) continue;
      this.expect("}");
      break;
    }
    return { kind: "with", body, updates, offset };
  }

  private parens(offset: number): Expr {
    if (this.eat(")")) return { kind: "tuple", items: [], offset };
    const first = this.expression(1, new Set(["->"]), false);
    const items = [first];
    let tuple = false;
    while (this.eat(",")) {
      tuple = true;
      if (this.eat(")")) return { kind: "tuple", items, offset };
      items.push(this.expression(1, new Set(["->"]), false));
    }
    if (this.eat("->")) {
      const body = this.expression();
      this.expect(")");
      return { kind: "lambda", params: items, body, offset };
    }
    this.expect(")");
    return tuple ? { kind: "tuple", items, offset } : { kind: "group", body: first, offset };
  }

  private brackets(offset: number): Expr {
    const items = this.separated("]");
    return { kind: "list", items, offset };
  }

  private switchExpression(offset: number, stop: Set<string>): Expr {
    const subject = this.expression(1, new Set([...stop, "{"]));
    this.layout?.blocks.add(this.token.offset);
    this.expect("{");
    const cases: { test?: Expr; result: Expr }[] = [];
    while (!this.eat("}")) {
      const test = this.eat("else") ? undefined : this.expression(1, new Set(["->"]), false);
      this.expect("->");
      const result = this.expression();
      cases.push({ test, result });
      if (this.eat(",") || this.eat(";")) continue;
      if (this.text !== "}" && !this.token.newline) this.expect("}");
    }
    return { kind: "switch", subject, cases, offset };
  }

  private prefix(stop: Set<string>, allowLambda: boolean, min: number): Expr {
    const { text, offset } = this.read();
    if (text === "(") return this.parens(offset);
    if (text === "[") return this.brackets(offset);
    if (text === "{") {
      const entries: [Expr, Expr][] = [];
      while (!this.eat("}")) {
        const key = this.expression(1, new Set([":"]));
        this.expect(":");
        entries.push([key, this.expression()]);
        if (!this.eat(",")) {
          this.expect("}");
          break;
        }
      }
      return { kind: "map", entries, offset };
    }
    if (text === "let") {
      if (this.text === "?") this.layout?.tightBefore.add(this.token.offset);
      const optional = this.eat("?");
      const pattern = this.expression(1, bindingOperators);
      if (!this.eatBinding()) throw new LanguageError("Expected '='.", this.token.offset);
      const value = this.expression(1, new Set([...stop, "in"]));
      this.expect("in");
      return { kind: "let", pattern, value, body: this.expression(1, stop), optional, offset };
    }
    if (text === "switch") return this.switchExpression(offset, stop);
    if (text === "|") {
      this.layout?.pipelineStarts.add(offset);
      return { kind: "pipeline", body: this.expression(1, stop), offset };
    }
    if (text === "...") {
      this.layout?.tightAfter.add(offset);
      return { kind: "spread", body: this.expression(1, stop), offset };
    }
    if (startsNumber.test(text)) {
      if (/^\d+$/.test(text)) return { kind: "literal", value: BigInt(text), offset };
      const value = Number(text);
      if (!Number.isFinite(value)) throw new LanguageError("Float is outside the finite range.", offset);
      return { kind: "literal", value, offset };
    }
    if (text[0] === '"' || text[0] === "'") {
      try { return { kind: "literal", value: readText(text), offset }; }
      catch { throw new LanguageError("Invalid text literal.", offset); }
    }
    if (isRegexLiteral(text)) {
      try {
        const end = text.lastIndexOf("/");
        return { kind: "literal", value: new RegExp(text.slice(1, end), text.slice(end + 1)), offset };
      } catch { throw new LanguageError("Invalid regex literal.", offset); }
    }
    if (text === "None" || text === "true" || text === "false") {
      return { kind: "literal", value: text === "None" ? null : text === "true", offset };
    }
    if (["$", "$@", "@", "&", "~", "#", ".", "!", "not"].includes(text)) {
      if (text !== "not") this.layout?.tightAfter.add(offset);
      const binding = text === "not" ? 6 : text === "." ? 13 : 12;
      return { kind: "unary", op: text, body: this.expression(binding, stop, allowLambda), offset };
    }
    if (text.startsWith(".") && operators.has(text.slice(1))) return { kind: "operator", op: text, offset };
    if (text === "-" && this.text !== "(" && this.text !== "," && this.text !== ")" &&
        this.text !== "]" && this.text !== "|" && this.text !== "" && !stop.has(this.text)) {
      if (min < 12 || !this.token.newline) {
        this.layout?.tightAfter.add(offset);
        return { kind: "unary", op: "-", body: this.expression(10, stop, allowLambda), offset };
      }
    }
    if (operators.has(text)) {
      const operator: Expr = { kind: "operator", op: text, offset };
      if (precedence.get(text) === 6 && (this.text.startsWith("'") || this.text.startsWith('"')) &&
          this.token.offset === offset + text.length) {
        this.layout?.tightAfter.add(offset);
        const right = this.prefix(stop, false, 13);
        return { kind: "call", callee: operator, args: [right], offset };
      }
      return operator;
    }
    const hole = text.match(slot);
    if (hole) {
      const index = Number(hole[1] || 1);
      if (index < 1 || !Number.isSafeInteger(index)) throw new LanguageError("Invalid placeholder index.", offset);
      return { kind: "slot", index, offset };
    }
    if (identifier.test(text)) {
      const name: Expr = { kind: "name", name: text, offset };
      if (allowLambda && this.eat("->")) {
        return { kind: "lambda", params: [name], body: this.expression(1, stop), offset };
      }
      return name;
    }
    throw new LanguageError(text ? "Unexpected '" + text + "'." : "Expected an expression.", offset);
  }

  private expression(min = 1, stop = empty, allowLambda = true): Expr {
    let left = this.prefix(stop, allowLambda, min);
    if (allowLambda && left.kind === "tuple" && !stop.has("->") && this.eat("->")) {
      return { kind: "lambda", params: [left], body: this.expression(1, stop), offset: left.offset };
    }
    while (this.text && !stop.has(this.text)) {
      const op = this.text;
      if ((op === "(" || op === "[" || op === "?[") && min <= 12) {
        // Across a newline these can start a separate expression.
        if (this.token.newline) break;
        this.layout?.tightBefore.add(this.token.offset);
        this.read();
        if (op === "(") {
          left = { kind: "call", callee: left, args: this.separated(")"), offset: left.offset };
          continue;
        }
        left = { kind: "lookup", body: left, ...this.readIndex(), optional: op === "?[", offset: left.offset };
        continue;
      }
      if (op === "with" && min <= 12 && !this.token.newline) {
        left = this.withUpdates(left, this.read().offset);
        continue;
      }
      const power = precedence.get(op) ?? (op.startsWith(".") ? precedence.get(op.slice(1)) : undefined);
      if (power === undefined || power < min) break;
      const { offset } = this.read();
      if (op === "?") {
        const yes = this.expression(1, new Set([...stop, ":"]), allowLambda);
        if (this.text === ":") this.layout?.ternaryColons.add(this.token.offset);
        const no = this.eat(":") ? this.expression(1, stop, allowLambda) : undefined;
        left = { kind: "conditional", test: left, yes, no, offset };
      } else if (op === "|" || op === "?|") {
        const stage = { optional: op === "?|", stage: this.expression(power + 1, stop, allowLambda) };
        if (left.kind === "pipe") left.stages.push(stage);
        else left = { kind: "pipe", head: left, stages: [stage], offset };
      } else {
        const right = this.expression(power + (op === "^" || op === "??" ? 0 : 1), stop, allowLambda);
        if (power === 6 && !op.startsWith(".")) {
          if (left.kind === "compare") left.comparisons.push({ op, right });
          else left = { kind: "compare", left, comparisons: [{ op, right }], offset };
        } else {
          left = { kind: "binary", op, left, right, offset };
        }
      }
    }
    return left;
  }

  parse(partial: boolean): Statement[] {
    const statements: Statement[] = [];
    while (this.text) {
      try {
        const first = this.expression(1, bindingOperators);
        const statement = this.eatBinding() ? { pattern: first, expression: this.expression() } : { expression: first };
        const previous = this.tokens[this.index - 1];
        if (this.text && !this.token.newline && !this.eat(";")) {
          throw new LanguageError("Expected a new line between statements.", this.token.offset);
        }
        statements.push({ ...statement, end: previous.offset + previous.text.length });
      } catch (error) {
        if (!partial || !(error instanceof LanguageError)) throw error;
        break;
      }
    }
    return statements;
  }
}

export function parse(source: string, partial = false, layout?: LayoutHints) {
  return new Parser(source, layout).parse(partial);
}
