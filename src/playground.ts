import { examples } from "./examples";
import { createProgramEditor } from "./editor";
import type { run } from "./language";

type Draft = { source: string; input: string };
type ExampleId = keyof typeof examples | "scratch";
type RunResult = ReturnType<typeof run>;

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const program = createProgramEditor(element("program"), "program-label", () => {
  renderProgram();
  edit();
}, { button: element("format"), feedback: element("format-feedback") });
const puzzleInput = element<HTMLTextAreaElement>("puzzle-input");
const puzzleFile = element<HTMLInputElement>("puzzle-file");
const exampleSelect = element<HTMLSelectElement>("example");
const output = element<HTMLDivElement>("output");
const runButton = element<HTMLButtonElement>("run");
const copyButton = element<HTMLButtonElement>("copy");
const status = element<HTMLParagraphElement>("run-status");
const detail = element<HTMLParagraphElement>("example-detail");
const byteCount = element<HTMLSpanElement>("byte-count");
const workerUrl = new URL("./runner.js", document.baseURI);
const encoder = new TextEncoder();
const numbers = new Intl.NumberFormat();
const storageKey = "albatross.playground.v1";
const starters: Record<ExampleId, Draft> = {
  dusty: { ...examples.dusty, source: examples.dusty.source.replaceAll(" | ", "\n  | ") },
  average: { ...examples.average, source: examples.average.source.replaceAll(" | ", "\n  | ") },
  slots: examples.slots,
  scratch: { source: "", input: "" },
};

const exampleIds = Object.keys(starters) as ExampleId[];
let active: ExampleId = "dusty";
const drafts = new Map<ExampleId, Draft>();
let worker: Worker | undefined;
let revision = 0;
let resultText: string | undefined;
let defaultCopyLabel: ReturnType<typeof setTimeout> | undefined;

function readDrafts() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (exampleIds.includes(saved?.active)) active = saved.active;
    for (const key of exampleIds) {
      const draft = saved?.drafts?.[key];
      if (typeof draft?.source === "string" && typeof draft?.input === "string") {
        drafts.set(key, { source: draft.source, input: draft.input });
      }
    }
  } catch {
    // The playground also runs when browser storage is unavailable.
  }
}

function saveDraft() {
  drafts.set(active, { source: program.value, input: puzzleInput.value });
  try {
    localStorage.setItem(storageKey, JSON.stringify({ active, drafts: Object.fromEntries(drafts) }));
  } catch {
    // The in-memory draft remains available during this visit.
  }
}

function renderProgram() {
  const bytes = encoder.encode(program.value).length;
  byteCount.textContent = numbers.format(bytes) + (bytes === 1 ? " byte" : " bytes");
}

function describeExample() {
  if (active === "dusty") {
    const link = document.createElement("a");
    link.href = "https://adventofcode.com/2026/day/1";
    link.textContent = "Advent of Code 2026, Day 1";
    detail.replaceChildren(link);
  } else {
    detail.textContent = {
      average: "Send the sum and length into div.",
      slots: "Use _ to put the incoming value in the second slot.",
      scratch: "",
    }[active];
  }
}

function renderOutput(kind: string, text: string) {
  output.dataset.kind = kind;
  output.textContent = text;
  output.scrollTop = 0;
  output.scrollLeft = 0;
  copyButton.textContent = "Copy output";
  clearTimeout(defaultCopyLabel);
  copyButton.disabled = resultText === undefined;
}

function stopRun() {
  worker?.terminate();
  worker = undefined;
  runButton.textContent = "Run program";
}

function runProgram() {
  stopRun();
  program.invalidateRunDetails();
  const source = program.value;
  const input = puzzleInput.value;
  if (!source.trim()) {
    resultText = undefined;
    renderOutput("empty", "Run a program to see its result.");
    status.textContent = "Enter a program to run.";
    program.focus();
    return;
  }

  resultText = undefined;
  renderOutput("empty", "Running…");
  status.textContent = "Running";
  runButton.textContent = "Stop";
  let next: Worker;
  try {
    next = new Worker(workerUrl, { type: "module" });
  } catch {
    stopRun();
    renderOutput("error", "The browser could not start the runner.");
    status.textContent = "Runner unavailable";
    return;
  }

  worker = next;
  next.addEventListener("message", (event: MessageEvent<RunResult>) => {
    if (worker !== next) return;
    stopRun();
    const result = event.data;
    const edited = source !== program.value || input !== puzzleInput.value;
    if (!edited) program.setRunDetails(result.trace?.editor, result.ok ? undefined : result);
    if (result.ok) {
      resultText = result.output;
      const kind = /^-?\d{1,16}$/.test(result.output) ? "number" : "result";
      renderOutput(kind, result.output || "(empty output)");
      status.textContent = edited ? "Edited since last run" : "Completed in " + result.elapsed.toFixed(2) + " ms";
    } else {
      renderOutput("error", "Line " + result.line + ", column " + result.column + "\n" + result.message);
      status.textContent = edited ? "Edited since last run" : "Program error";
    }
  });
  next.addEventListener("error", () => {
    if (worker !== next) return;
    stopRun();
    renderOutput("error", "The browser could not load the runner. Try reloading the page.");
    status.textContent = "Runner unavailable";
  });
  next.postMessage({ source, input, debug: true });
}

function toggleRun() {
  if (worker) {
    stopRun();
    resultText = undefined;
    renderOutput("empty", "Run stopped.");
    status.textContent = "Stopped";
  } else {
    runProgram();
  }
}

function openDraft(id: ExampleId) {
  stopRun();
  revision++;
  active = id;
  exampleSelect.value = id;
  const draft = drafts.get(id) ?? starters[id];
  program.load(draft.source);
  puzzleInput.value = draft.input;
  puzzleInput.scrollTop = puzzleInput.scrollLeft = 0;
  resultText = undefined;
  renderOutput("empty", "Run a program to see its result.");
  status.textContent = "Ready";
  renderProgram();
  describeExample();
}

function edit() {
  revision++;
  program.invalidateRunDetails();
  if (!worker && (output.dataset.kind === "number" || output.dataset.kind === "result" || output.dataset.kind === "error")) {
    status.textContent = "Edited since last run";
  }
  saveDraft();
}

readDrafts();
const useStarter = !drafts.has(active);
openDraft(active);
if (useStarter && active !== "scratch") runProgram();

puzzleInput.addEventListener("input", edit);
runButton.addEventListener("click", toggleRun);

exampleSelect.addEventListener("change", () => {
  const selected = exampleSelect.value as ExampleId;
  if (!exampleIds.includes(selected)) return;
  const isNew = !drafts.has(selected);
  openDraft(selected);
  saveDraft();
  if (isNew && selected !== "scratch") runProgram();
});

element<HTMLButtonElement>("load-file").addEventListener("click", () => puzzleFile.click());
puzzleFile.addEventListener("change", async () => {
  const file = puzzleFile.files?.[0];
  if (!file) return;
  puzzleFile.value = "";
  const before = revision;
  try {
    const text = await file.text();
    if (revision !== before) return;
    puzzleInput.value = text;
    puzzleInput.scrollTop = puzzleInput.scrollLeft = 0;
    edit();
  } catch {
    if (revision === before) status.textContent = "Could not read the input file.";
  }
});

copyButton.addEventListener("click", async () => {
  if (resultText === undefined) return;
  const text = resultText;
  let label: string;
  try {
    await navigator.clipboard.writeText(text);
    label = "Copied";
  } catch {
    label = "Copy unavailable";
  }
  if (resultText !== text) return;
  clearTimeout(defaultCopyLabel);
  copyButton.textContent = label;
  defaultCopyLabel = setTimeout(() => { copyButton.textContent = "Copy output"; }, 1500);
});

const runKey = element<HTMLElement>("run-key");
const isApple = /Mac|iPhone|iPad/.test(navigator.userAgent);
runKey.textContent = isApple ? "⌘ ↵" : "Ctrl + Enter";
runButton.setAttribute("aria-keyshortcuts", isApple ? "Meta+Enter" : "Control+Enter");
document.addEventListener("keydown", event => {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.repeat) return;
  event.preventDefault();
  toggleRun();
});
