import { autocompletion, completionStatus, type CompletionSource } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { EditorState, RangeSet, StateEffect, StateField, type Range, type Text } from "@codemirror/state";
import {
  activateHover, closeHoverTooltips, Decoration, EditorView, gutterLineClass, GutterMarker, hasHoverTooltips,
  highlightActiveLine, highlightActiveLineGutter, hoverTooltip, keymap, lineNumbers, placeholder, showPanel,
  tooltips, WidgetType,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { analyzeSymbols, type Definition } from "./editor-symbols";
import { formatProgram } from "./formatter";
import type { EditorTrace, Preview } from "./language";
import { reference } from "./stdlib";
import { canStartRegex, isRegexLiteral, LanguageError, lexemes, startsNumber, tokensPattern } from "./syntax";
import "./editor.css";

const builtins = new Map(reference.map(entry => [entry.name, entry]));
const keywords = new Set(["let", "in", "switch", "else", "and", "or", "not"]);
const tokenPattern = new RegExp(tokensPattern.source);
const bracketTokens: Record<string, string> = {
  "(": "paren", ")": "paren", "[": "squareBracket", "]": "squareBracket", "{": "brace", "}": "brace",
};
const standardName = tags.standard(tags.variableName);
const slotName = tags.special(tags.variableName);
const language = StreamLanguage.define({
  name: "albatross",
  languageData: { commentTokens: { line: "--" } },
  tokenTable: { builtin: standardName, slot: slotName },
  startState: () => ({ previous: "" }),
  token(stream, state) {
    if (stream.sol()) state.previous = "";
    const match = stream.match(tokenPattern);
    let token = typeof match === "object" ? match?.[0] : undefined;
    if (!token) { stream.next(); return null; }
    if (/^\s/.test(token)) return null;
    if (token.startsWith("--")) return "lineComment";
    if (isRegexLiteral(token) && !canStartRegex(state.previous)) {
      stream.backUp(token.length - 1);
      token = "/";
    }
    state.previous = token;
    if (token === "?[") { stream.backUp(1); return "operator"; }
    if (Object.hasOwn(bracketTokens, token)) return bracketTokens[token];
    if (keywords.has(token) || token === "with" && stream.match(/\s*\{/, false)) return "keyword";
    if (token === "true" || token === "false" || token === "None") return "atom";
    if (/^_\d*$/.test(token)) return "slot";
    if (startsNumber.test(token)) return "number";
    if (token.startsWith("'") || token.startsWith('"')) return "string";
    if (isRegexLiteral(token)) return "regexp";
    if (builtins.has(token)) return "builtin";
    if (/^[a-zA-Z_]/.test(token)) return "variableName";
    return "operator";
  },
});
const highlight = HighlightStyle.define([
  { tag: tags.comment, class: "alb-token-comment" },
  { tag: [tags.keyword, tags.atom], class: "alb-token-keyword" },
  { tag: [tags.string, tags.regexp], class: "alb-token-string" },
  { tag: tags.number, class: "alb-token-number" },
  { tag: standardName, class: "alb-token-builtin" },
  { tag: slotName, class: "alb-token-slot" },
  { tag: [tags.operator, tags.paren, tags.squareBracket, tags.brace], class: "alb-token-operator" },
]);

const symbols = StateField.define({
  create: state => analyzeSymbols(state.doc.toString()),
  update: (value, tr) => tr.docChanged ? analyzeSymbols(tr.newDoc.toString()) : value,
});

type Observations = {
  definitions: Map<number, EditorTrace["definitions"][number]>;
  reads: Map<number, EditorTrace["reads"][number]>;
  stages: Map<number, EditorTrace["stages"][number]>;
  output?: EditorTrace["output"];
};
export type ProgramError = { message: string; line: number; column: number };
const setRunDetails = StateEffect.define<{ trace?: EditorTrace; error?: ProgramError }>();
const invalidateRunDetails = StateEffect.define<null>();
const programError = StateField.define<ProgramError | undefined>({
  create: () => undefined,
  update(current, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setRunDetails)) return effect.value.error;
      if (effect.is(invalidateRunDetails)) return undefined;
    }
    return tr.docChanged ? undefined : current;
  },
});
const observations = StateField.define<Observations | undefined>({
  create: () => undefined,
  update(current, tr) {
    for (const effect of tr.effects) {
      if (effect.is(invalidateRunDetails)) return undefined;
      if (!effect.is(setRunDetails)) continue;
      const trace = effect.value.trace;
      if (!trace) return undefined;
      return {
        definitions: new Map(trace.definitions.map(item => [item.offset, item])),
        reads: new Map(trace.reads.map(item => [item.offset, item])),
        stages: new Map(trace.stages.map(item => [item.offset, item])),
        output: trace.output,
      };
    }
    return tr.docChanged ? undefined : current;
  },
});

function summary(text: string) {
  const compact = text.replace(/[\r\n]+/g, " ");
  return compact.length > 64 ? compact.slice(0, 63) + "…" : compact;
}

class InlineValue extends WidgetType {
  constructor(readonly text: string, readonly detail: string, readonly label?: string) { super(); }
  eq(other: InlineValue) {
    return this.text === other.text && this.detail === other.detail && this.label === other.label;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "alb-inline-value";
    span.textContent = this.label ? this.label + " = " + this.text : "= " + this.text;
    if (this.label) span.dataset.labelled = "true";
    span.title = this.detail;
    return span;
  }
}

const symbolDecorations = EditorView.decorations.compute([symbols], state => {
  const { definitions, references } = state.field(symbols);
  const ranges: Range<Decoration>[] = [];
  for (const site of [...definitions.values(), ...[...references].map(([offset, found]) => ({ ...found, offset }))]) {
    ranges.push(Decoration.mark({ class: definitions.has(site.offset) ? "alb-definition" : "alb-symbol" })
      .range(site.offset, site.offset + site.name.length));
  }
  return Decoration.set(ranges, true);
});

function valueDecorations(state: EditorState) {
  const { definitions } = state.field(symbols);
  const trace = state.field(observations);
  const ranges: Range<Decoration>[] = [];
  const lineHints = new Map<number, { label?: string; value: Preview }[]>();
  for (const [offset, record] of trace?.definitions ?? []) {
    const definition = definitions.get(offset);
    if (!definition || definition.kind === "parameter" || record.value.type === "Function") continue;
    const line = state.doc.lineAt(offset);
    const hints = lineHints.get(line.to) ?? [];
    hints.push({ label: definition.name, value: record.value });
    lineHints.set(line.to, hints);
  }
  for (const [offset, record] of trace?.stages ?? []) {
    const line = state.doc.lineAt(offset);
    if (lineHints.has(line.to) || !/^\s*\??\|/.test(line.text) || record.outputs.length !== 1) continue;
    lineHints.set(line.to, [{ value: record.outputs[0] }]);
  }
  if (trace?.output?.values.length === 1) {
    const { end, values } = trace.output;
    const line = state.doc.lineAt(end);
    const existing = lineHints.get(line.to);
    if (!existing || (existing[0].label === undefined && /^\s*\??\|/.test(line.text))) {
      lineHints.set(line.to, [{ value: values[0] }]);
    }
  }
  for (const [at, hints] of lineHints) {
    for (const [index, { label, value }] of hints.entries()) {
      const detail = (label ? label + " · " : "") + value.type + "\n" + value.value;
      const widget = new InlineValue(summary(value.inline ?? value.value), detail, hints.length > 1 ? label : undefined);
      ranges.push(Decoration.widget({ widget, side: index + 1 }).range(at));
    }
  }
  return Decoration.set(ranges, true);
}

const inlineValues = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    const previous = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setRunDetails)) {
        return effect.value.error && previous.size ? previous : valueDecorations(tr.state);
      }
    }
    return previous;
  },
  provide: field => EditorView.decorations.from(field),
});

function tokenAt(doc: Text, pos: number, side: -1 | 1) {
  const line = doc.lineAt(pos);
  for (const { text, offset } of lexemes(line.text)) {
    if (!text || /^\s/.test(text) || text.startsWith("--")) continue;
    const from = line.from + offset;
    const to = from + text.length;
    if ((from < pos && pos < to) || (pos === from && side === 1) || (pos === to && side === -1)) {
      return { text, from, to };
    }
  }
  return null;
}

function inspection(state: EditorState, offset: number) {
  const { definitions, references } = state.field(symbols);
  const trace = state.field(observations);
  const read = trace?.reads.get(offset);
  const declaration = definitions.get(offset);
  const definition = declaration ?? (read?.definition === undefined ? undefined : definitions.get(read.definition)) ?? references.get(offset);
  const value = read?.value ?? (definition ? trace?.definitions.get(definition.offset)?.value : undefined);
  return { definition, declaration, value, outputs: trace?.stages.get(offset)?.outputs };
}

function jump(view: EditorView, offset: number) {
  view.dispatch({
    selection: { anchor: offset },
    effects: [closeHoverTooltips, EditorView.scrollIntoView(offset, { y: "center" })],
  });
  view.focus();
}

function sourcePosition(doc: Text, line: number, column: number) {
  const target = doc.line(Math.max(1, Math.min(line, doc.lines)));
  return { line: target, offset: Math.min(target.to, target.from + Math.max(0, column - 1)) };
}

const definitionLabels = { binding: "Binding", local: "Local binding", parameter: "Parameter" };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const errorGutter = new class extends GutterMarker {
  elementClass = "alb-error-gutter";
}();

function errorPanel(view: EditorView) {
  const dom = element("div", "alb-error-panel");
  dom.setAttribute("role", "status");
  const button = element("button", "alb-error-jump");
  button.type = "button";
  const icon = element("span", "alb-error-icon", "!");
  icon.setAttribute("aria-hidden", "true");
  const location = element("span", "alb-error-location");
  const message = element("span", "alb-error-message");
  button.append(icon, location, message);
  dom.append(button);

  function render() {
    const error = view.state.field(programError);
    if (!error) return;
    location.textContent = `Ln ${error.line}, Col ${error.column}`;
    message.textContent = error.message;
    button.title = "Jump to error";
    button.setAttribute("aria-label", `Jump to error on line ${error.line}, column ${error.column}. ${error.message}`);
  }

  button.addEventListener("click", () => {
    const error = view.state.field(programError);
    if (error) jump(view, sourcePosition(view.state.doc, error.line, error.column).offset);
  });
  render();
  return { dom, update: render };
}

const errorDisplay = [
  programError,
  showPanel.from(programError, error => error ? errorPanel : null),
  gutterLineClass.compute([programError], state => {
    const error = state.field(programError);
    if (!error) return RangeSet.empty;
    const { line } = sourcePosition(state.doc, error.line, error.column);
    return RangeSet.of(errorGutter.range(line.from));
  }),
  EditorView.decorations.compute([programError], state => {
    const error = state.field(programError);
    if (!error) return Decoration.none;
    const { line, offset } = sourcePosition(state.doc, error.line, error.column);
    const marks = [Decoration.line({ class: "alb-error-line" }).range(line.from)];
    if (offset < line.to) {
      const token = tokenAt(state.doc, offset, 1);
      marks.push(Decoration.mark({ class: "alb-error-token" }).range(token?.from ?? offset, token?.to ?? offset + 1));
    }
    return Decoration.set(marks, true);
  }),
];

function builtinHelp(builtin: (typeof reference)[number]) {
  return [
    element("code", "alb-inspect-signature", builtin.signature),
    element("p", "alb-inspect-description", builtin.description),
  ];
}

function builtinLink(name: string) {
  const link = element("a", "alb-inspect-action", "Open reference ↗");
  link.href = "./reference.html#builtin-" + name;
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}

const builtinCompletions = reference.map(builtin => ({
  label: builtin.name,
  type: "function",
  info() {
    const dom = element("aside", "alb-inspect alb-completion-help");
    dom.append(element("span", "alb-inspect-kind", "Standard library"), ...builtinHelp(builtin));
    if (builtin.example) dom.append(element("code", "alb-inspect-value", builtin.example.source));
    dom.append(builtinLink(builtin.name));
    return dom;
  },
}));

const completeBuiltin: CompletionSource = context => {
  const line = context.state.doc.lineAt(context.pos);
  let previous = "";
  for (const { text: token, offset } of lexemes(line.text)) {
    const start = line.from + offset;
    if (start >= context.pos) break;
    if (/^\s/.test(token)) continue;
    if (token.startsWith("--")) return null;
    if (/^['"]/.test(token) || isRegexLiteral(token) || (token === "/" && canStartRegex(previous))) {
      // A lone delimiter is the lexer fallback for an unfinished literal.
      if (token.length === 1 || context.pos <= start + token.length) return null;
    }
    previous = token;
  }
  const word = context.matchBefore(/[a-zA-Z_][a-zA-Z_0-9]*$/);
  if (!word && !context.explicit) return null;
  const suffix = /^[a-zA-Z_0-9]*/.exec(context.state.sliceDoc(context.pos, line.to))![0];
  return {
    from: word?.from ?? context.pos,
    to: context.pos + suffix.length,
    options: builtinCompletions,
    validFor: /^(?:[a-zA-Z_][a-zA-Z_0-9]*)?$/,
  };
};

const inspectHover = hoverTooltip((view, pos, side) => {
  if (completionStatus(view.state) === "active") return null;
  const token = tokenAt(view.state.doc, pos, side);
  if (!token) return null;
  const { definition, declaration, value, outputs } = inspection(view.state, token.from);
  const builtin = definition ? undefined : builtins.get(token.text);
  if (!definition && !builtin && !value && !outputs?.length) return null;
  const targetLine = definition ? view.state.doc.lineAt(definition.offset).number : undefined;
  return {
    pos: token.from, end: token.to, above: true,
    create(editor) {
      const dom = element("aside", "alb-inspect");
      const title = element("div", "alb-inspect-heading");
      title.append(
        element("code", "alb-inspect-name", token.text),
        element("span", "alb-inspect-kind", definition ? definitionLabels[definition.kind] : builtin ? "Standard library" : "Run value"),
      );
      dom.append(title);
      if (builtin) dom.append(...builtinHelp(builtin));
      const current = value && value.type !== "Function" ? value : undefined;
      if (current) {
        const label = definition && definition.kind !== "binding" ? "Last observed · " : "";
        dom.append(element("div", "alb-inspect-meta", label + current.type), element("code", "alb-inspect-value", current.value));
      }
      if (outputs?.length && (!current || outputs.length !== 1 ||
          outputs[0].value !== current.value || outputs[0].type !== current.type)) {
        dom.append(
          element("div", "alb-inspect-meta", "Last output · " + outputs.map(output => output.type).join(", ")),
          element("code", "alb-inspect-value", outputs.map(output => output.value).join("\n")),
        );
      }
      if (definition && !declaration) {
        const go = element("button", "alb-inspect-action", "Go to definition · line " + targetLine);
        go.type = "button";
        go.addEventListener("click", () => jump(editor, definition.offset));
        dom.append(go);
      } else if (builtin) dom.append(builtinLink(builtin.name));
      return { dom };
    },
  };
}, { hoverTime: 250, hideOnChange: true, hideOn: tr => tr.effects.some(effect => effect.is(setRunDetails) || effect.is(invalidateRunDetails)) });

function goToDefinition(view: EditorView, pos: number, side: -1 | 1 = 1) {
  for (const direction of [side, side === 1 ? -1 : 1] as const) {
    const token = tokenAt(view.state.doc, pos, direction);
    if (!token) continue;
    const { definition, declaration } = inspection(view.state, token.from);
    if (definition && !declaration) {
      jump(view, definition.offset);
      return true;
    }
  }
  return false;
}

export function createProgramEditor(
  host: HTMLElement, labelledBy: string, onEdit: () => void,
  formatControls: { button: HTMLButtonElement; feedback: HTMLElement },
) {
  const { button, feedback } = formatControls;
  function format(view: EditorView) {
    feedback.dataset.kind = "";
    try {
      const { changes } = formatProgram(view.state.doc.toString());
      if (changes.length) {
        view.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "input.format" });
        view.focus();
      }
      feedback.textContent = changes.length ? "Program formatted." : "Program is already formatted.";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      feedback.dataset.kind = "error";
      if (error instanceof LanguageError) {
        const line = view.state.doc.lineAt(error.offset);
        feedback.textContent = "Line " + line.number + ", column " + (error.offset - line.from + 1) + ". " + message;
      } else {
        feedback.textContent = message;
      }
    }
  }
  const extensions = [
    language, syntaxHighlighting(highlight), bracketMatching(), history(), lineNumbers(), EditorView.lineWrapping,
    highlightActiveLine(), highlightActiveLineGutter(), symbols, symbolDecorations, observations, inlineValues, errorDisplay,
    placeholder("Write an Albatross program"),
    autocompletion({ override: [completeBuiltin], tooltipClass: () => "alb-completion", maxRenderedOptions: 12 }),
    EditorState.tabSize.of(2),
    EditorView.editorAttributes.of({ class: "alb-editor" }),
    EditorView.contentAttributes.of({
      "aria-labelledby": labelledBy, "aria-keyshortcuts": "Control+Space F12 Alt+I Shift+Alt+F", spellcheck: "false", autocorrect: "off",
      autocapitalize: "off", translate: "no",
    }),
    tooltips({ parent: document.body }), inspectHover,
    keymap.of([
      { key: "F12", run: view => goToDefinition(view, view.state.selection.main.head) },
      { key: "Alt-i", run: view => {
        const pos = view.state.selection.main.head;
        const right = tokenAt(view.state.doc, pos, 1);
        const details = right && inspection(view.state, right.from);
        const side = right && (builtins.has(right.text) || details?.definition || details?.value || details?.outputs) ? 1 : -1;
        activateHover(view, pos, side, { tooltip: inspectHover, until: tr => tr.docChanged || !!tr.selection });
        return true;
      } },
      { key: "Escape", run: view => {
        if (!hasHoverTooltips(view.state)) return false;
        view.dispatch({ effects: closeHoverTooltips });
        return true;
      } },
      indentWithTab, ...defaultKeymap, ...historyKeymap,
    ]),
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (!event.shiftKey || !event.altKey || event.metaKey || event.ctrlKey ||
            (event.code !== "KeyF" && event.key.toLowerCase() !== "f")) return false;
        if (!event.repeat) format(view);
        return true;
      },
      mousedown(event, view) {
        if ((!event.metaKey && !event.ctrlKey) || event.button !== 0) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        return pos !== null && goToDefinition(view, pos);
      },
    }),
    EditorView.updateListener.of(update => {
      if (!update.docChanged) return;
      feedback.textContent = "";
      onEdit();
    }),
  ];
  const createState = (doc = "") => EditorState.create({ doc, extensions });
  const view = new EditorView({ parent: host, state: createState() });
  button.addEventListener("click", () => format(view));
  return {
    get value() { return view.state.doc.toString(); },
    load(value: string) {
      feedback.textContent = "";
      view.setState(createState(value));
      view.scrollDOM.scrollTop = view.scrollDOM.scrollLeft = 0;
    },
    focus() { view.focus(); },
    goTo(line: number, column = 1) {
      host.scrollIntoView({ block: "nearest", inline: "nearest" });
      jump(view, sourcePosition(view.state.doc, line, column).offset);
    },
    setRunDetails(trace?: EditorTrace, error?: ProgramError) {
      if (trace || error || view.state.field(inlineValues).size || view.state.field(observations) || view.state.field(programError)) {
        view.dispatch({ effects: setRunDetails.of({ trace, error }) });
      }
    },
    invalidateRunDetails() {
      if (view.state.field(observations) || view.state.field(programError)) {
        view.dispatch({ effects: invalidateRunDetails.of(null) });
      }
    },
  };
}
