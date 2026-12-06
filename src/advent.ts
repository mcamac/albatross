import type { run as evaluateProgram } from "./language";
import { createProgramEditor, type ProgramError } from "./editor";
import { adventDate, daysIn, firstAdventYear } from "./advent-calendar";
import { chooseSample } from "./advent-samples";

type Part = 1 | 2;
type Mode = "sample" | "real";
type Picked = { year: number; day: number; part: Part };
type Puzzle = { articles: string[]; solved: number; fetchedAt: number };
type Draft = { source: string; sample: string; expected: string; sampleEdited?: boolean };
type Result = ReturnType<typeof evaluateProgram>;
type Verdict = { status: string; message: string; waitSeconds?: number };

function byId<T extends HTMLElement>(id: string) { return document.getElementById(id) as T; }

const yearSelect = byId<HTMLSelectElement>("year");
const daySelect = byId<HTMLSelectElement>("day");
const prevDay = byId<HTMLButtonElement>("prev-day");
const nextDay = byId<HTMLButtonElement>("next-day");
const partButtons = [byId<HTMLButtonElement>("part-1"), byId<HTMLButtonElement>("part-2")];
const official = byId<HTMLAnchorElement>("official");
const statement = byId("statement");
const puzzleStatus = byId("puzzle-status");
const refresh = byId<HTMLButtonElement>("refresh");
const source = createProgramEditor(byId("source"), "program-label", edited, {
  button: byId("format"), feedback: byId("format-feedback"),
});
const sample = byId<HTMLTextAreaElement>("sample");
const real = byId<HTMLTextAreaElement>("real");
const expected = byId<HTMLInputElement>("expected");
const live = byId<HTMLInputElement>("live");
const fetchInput = byId<HTMLButtonElement>("fetch-input");
const inputStatus = byId("input-status");
const runButton = byId<HTMLButtonElement>("run");
const runStatus = byId("run-status");
const output = byId("output");
const answer = byId<HTMLInputElement>("answer");
const submit = byId<HTMLButtonElement>("submit");
const answerStatus = byId("answer-status");
const debugPanel = byId("debug-panel");
const debugValues = byId("debug-values");
const modeButtons = { sample: byId("sample-mode"), real: byId("real-mode") };
const debugButtons = { bindings: byId("debug-bindings"), stages: byId("debug-stages") };
const workerUrl = new URL("./runner.js", document.baseURI);
const encoder = new TextEncoder();
const storageKey = "albatross.advent.v1";

const { year: eventYear, day: latestDay } = adventDate();
type Saved = { picked?: Picked; live?: boolean; drafts?: Record<string, Draft> };
let saved: Saved = {};
try { saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}") ?? {}; } catch { /* Storage is optional. */ }
const drafts = new Map(Object.entries(saved.drafts ?? {}));
const realInputs = new Map<string, string>();
const params = new URL(location.href).searchParams;
const requestedYear = Number(params.get("year") ?? saved.picked?.year);
const year = requestedYear >= firstAdventYear && requestedYear <= eventYear && Number.isInteger(requestedYear) ? requestedYear : eventYear;
const requestedDay = Number(params.get("day") ?? saved.picked?.day);
let picked: Picked = {
  year,
  day: requestedDay >= 1 && requestedDay <= daysIn(year) && Number.isInteger(requestedDay) ? requestedDay : latestDay,
  part: Number(params.get("part") ?? saved.picked?.part) === 2 ? 2 : 1,
};
live.checked = saved.live === true;

let mode: Mode = "sample";
let sampleEdited = false;
let debugView: "bindings" | "stages" = "bindings";
let trace: Result["trace"];
let configured = false;
let puzzle: Puzzle | undefined;
let puzzleLoading = false;
let dayRevision = 0;
let loadRevision = 0;
let inputBusy = false;
let restoringInput: number | undefined;
let sending = false;
let advanceToPartTwo = false;
let autoAnswer: string | undefined;
let worker: Worker | undefined;
let debounce: ReturnType<typeof setTimeout> | undefined;
let timeout: ReturnType<typeof setTimeout> | undefined;
let waitTimer: ReturnType<typeof setTimeout> | undefined;
let waitUntil = 0;

const dayKey = (p: Picked) => `${p.year}/${p.day}`;
const draftKey = (p: Picked) => `${dayKey(p)}/${p.part}`;
const puzzleUrl = (p: Picked) => `https://adventofcode.com/${p.year}/day/${p.day}`;
const path = (p: Picked) => `./api/aoc/${dayKey(p)}`;
const validAnswer = (text: string) => /^[^\s\u0000-\u001f\u007f]{1,256}$/.test(text);

function status(el: HTMLElement, message: string, kind = "") {
  el.textContent = message;
  el.dataset.kind = kind;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("The local Advent server is unavailable. Start the workspace with bun run dev.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The request failed.");
  return data;
}

function store() {
  drafts.set(draftKey(picked), { source: source.value, sample: sample.value, expected: expected.value, sampleEdited });
  try {
    localStorage.setItem(storageKey, JSON.stringify({ picked, live: live.checked, drafts: Object.fromEntries(drafts) }));
  } catch { /* Keep the in-memory draft when storage is unavailable. */ }
}

function setAnswerButtons() {
  const canSubmit = configured && puzzle && puzzle.articles.length >= picked.part && puzzle.solved < picked.part;
  submit.disabled = !canSubmit || !validAnswer(answer.value.trim()) || sending || Date.now() < waitUntil;
  refresh.disabled = !configured || puzzleLoading;
  fetchInput.disabled = !configured || inputBusy;
  partButtons[1].disabled = configured && (puzzle?.articles.length ?? 0) < 2;
  byId("answer-part").textContent = `Part ${picked.part}`;
}

function resetAnswer() {
  answer.value = "";
  autoAnswer = undefined;
  status(answerStatus, "");
  setAnswerButtons();
}

function clearAutoAnswer() {
  if (autoAnswer !== undefined && answer.value === autoAnswer) answer.value = "";
  autoAnswer = undefined;
  setAnswerButtons();
}

function paragraph(message: string) {
  const p = document.createElement("p");
  p.className = "advent-empty";
  p.textContent = message;
  return p;
}

const allowed = new Set(["H2", "H3", "H4", "P", "A", "B", "STRONG", "I", "EM", "CODE", "PRE",
  "UL", "OL", "LI", "SPAN", "BR", "BLOCKQUOTE", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SUP", "SUB"]);

function copyStatement(node: Node): Node | null {
  if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? "");
  if (!(node instanceof Element) || !allowed.has(node.tagName)) return null;
  const clean = document.createElement(node.tagName.toLowerCase());
  if (clean instanceof HTMLAnchorElement) {
    try {
      const href = new URL(node.getAttribute("href") ?? "#", puzzleUrl(picked));
      if (href.protocol === "https:" || href.protocol === "http:") {
        clean.href = href.href;
        clean.target = "_blank";
        clean.rel = "noopener noreferrer";
      }
    } catch { /* The link text still renders. */ }
  }
  if (node.hasAttribute("title")) clean.title = node.getAttribute("title")!;
  for (const child of node.childNodes) {
    const copy = copyStatement(child);
    if (copy) clean.append(copy);
  }
  return clean;
}

function statementContent(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = document.createDocumentFragment();
  for (const node of template.content.childNodes) {
    const copy = copyStatement(node);
    if (copy) fragment.append(copy);
  }
  return fragment;
}

function sampleBlocks(fragment: DocumentFragment) {
  return Array.from(fragment.querySelectorAll("pre"), pre => {
    const previous = pre.previousElementSibling;
    return {
      text: pre.textContent ?? "",
      lead: previous?.matches("p, ul, ol, li") ? previous.textContent ?? "" : "",
    };
  });
}

function autoloadSample(fragment: DocumentFragment) {
  if (sampleEdited || !puzzle) return;
  const candidates = sampleBlocks(fragment);
  let input: string | undefined;
  if (picked.part === 1) {
    input = chooseSample(candidates);
  } else {
    const first = sampleBlocks(statementContent(puzzle.articles[0] ?? ""));
    const savedFirst = drafts.get(draftKey({ ...picked, part: 1 }));
    const inherited = savedFirst?.sampleEdited || savedFirst?.sample ? savedFirst.sample : chooseSample(first);
    input = chooseSample(candidates, first) ?? inherited;
  }
  if (input === undefined || input === sample.value) return;
  sample.value = input;
  if (mode === "sample") edited();
  else store();
}

function renderPuzzle() {
  setAnswerButtons();
  official.href = puzzleUrl(picked) + (picked.part === 2 ? "#part2" : "");
  partButtons.forEach((button, i) => {
    button.setAttribute("aria-pressed", String(picked.part === i + 1));
    button.dataset.solved = String((puzzle?.solved ?? 0) >= i + 1);
  });
  const html = puzzle?.articles[picked.part - 1];
  if (!html) {
    statement.replaceChildren(paragraph(!configured
      ? "Start the Bun server with AOC_SESSION and AOC_CONTACT to load your puzzle here. You can still paste input and run your program."
      : puzzle && picked.part === 2
      ? "Part 2 appears after Advent of Code accepts Part 1. Refresh if you solved it on the official site."
      : "The puzzle statement will appear here when it loads."));
    return;
  }
  const fragment = statementContent(html);
  autoloadSample(fragment);
  for (const pre of fragment.querySelectorAll("pre")) {
    const example = document.createElement("div");
    example.className = "advent-example";
    const toolbar = document.createElement("div");
    toolbar.className = "advent-example-toolbar";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "vbg-custom-quiet";
    button.textContent = "Use as sample";
    button.addEventListener("click", () => {
      sample.value = pre.textContent ?? "";
      sampleEdited = true;
      setMode("sample");
      edited();
    });
    pre.replaceWith(example);
    toolbar.append(button);
    example.append(pre, toolbar);
  }
  statement.replaceChildren(fragment);
  statement.scrollTop = 0;
}

async function loadPuzzle(force = false, seedDraft = false) {
  if (!configured) return;
  const selection = picked;
  const previousFetch = puzzle?.fetchedAt;
  const version = ++loadRevision;
  puzzleLoading = true;
  status(puzzleStatus, "Loading…");
  setAnswerButtons();
  try {
    const data = await api<Puzzle>(path(selection) + (force ? "?refresh=1" : ""));
    if (version !== loadRevision) return;
    if (advanceToPartTwo) data.solved = Math.max(data.solved, 1);
    puzzle = data;
    if (advanceToPartTwo && data.articles[1]?.trim()) {
      select({ ...picked, part: 2 });
      status(puzzleStatus, "Part 1 correct · Part 2 available", "success");
      return;
    }
    if (seedDraft && seedPartTwo()) edited();
    renderPuzzle();
    status(puzzleStatus, force && data.fetchedAt === previousFetch ? "Checked less than a minute ago"
      : data.solved >= 2 ? "Both parts solved" : data.articles.length >= 2 ? "Part 2 available" : "Part 1 available");
  } catch (error) {
    if (version !== loadRevision) return;
    status(puzzleStatus, (error as Error).message, "error");
  } finally {
    if (version === loadRevision) {
      puzzleLoading = false;
      setAnswerButtons();
    }
  }
}

function updatePicker() {
  byId<HTMLAnchorElement>("advent-progress").href = "./progress.html?year=" + picked.year;
  yearSelect.replaceChildren();
  for (let y = eventYear; y >= firstAdventYear; y--) yearSelect.add(new Option(String(y), String(y)));
  yearSelect.value = String(picked.year);
  daySelect.replaceChildren();
  for (let d = 1; d <= daysIn(picked.year); d++) daySelect.add(new Option(String(d), String(d)));
  daySelect.value = String(picked.day);
  prevDay.disabled = picked.day <= 1;
  nextDay.disabled = picked.day >= daysIn(picked.year);
}

function loadDraft() {
  const draft = drafts.get(draftKey(picked));
  source.load(draft?.source ?? "");
  sample.value = draft?.sample ?? "";
  sampleEdited = draft?.sampleEdited ?? Boolean(draft?.sample);
  expected.value = draft?.expected ?? "";
  real.value = realInputs.get(dayKey(picked)) ?? "";
  renderBytes();
}

function seedPartTwo() {
  if (picked.part !== 2 || !puzzle || puzzle.solved < 1 || source.value.trim()) return false;
  const partOne = drafts.get(draftKey({ ...picked, part: 1 }))?.source;
  if (!partOne?.trim()) return false;
  source.load(partOne);
  renderBytes();
  return true;
}

function writeLocation() {
  const url = new URL(location.href);
  url.searchParams.set("year", String(picked.year));
  url.searchParams.set("day", String(picked.day));
  url.searchParams.set("part", String(picked.part));
  history.replaceState(null, "", url);
}

function select(next: Picked, loadedPuzzle?: Puzzle) {
  const changedDay = dayKey(next) !== dayKey(picked);
  store();
  cancelRun();
  advanceToPartTwo = false;
  picked = next;
  if (changedDay) {
    dayRevision++;
    loadRevision++;
    puzzle = loadedPuzzle;
    puzzleLoading = false;
    inputBusy = false;
    status(inputStatus, "");
    updatePicker();
  }
  loadDraft();
  seedPartTwo();
  writeLocation();
  store();
  resetAnswer();
  resetOutput();
  renderPuzzle();
  if (changedDay) {
    if (!loadedPuzzle) void loadPuzzle();
    void restoreCachedInput();
  }
  schedule();
}

function setMode(next: Mode) {
  if (next === mode) return;
  cancelRun();
  clearAutoAnswer();
  mode = next;
  resetOutput();
  for (const kind of ["sample", "real"] as const) {
    modeButtons[kind].setAttribute("aria-pressed", String(kind === mode));
    byId(kind + "-panel").hidden = kind !== mode;
  }
  runButton.textContent = mode === "sample" ? "Run sample" : "Run real";
  schedule();
  void restoreCachedInput();
}

function showRealInput(key: string, input: string, message: string) {
  realInputs.set(key, input);
  real.value = input;
  status(inputStatus, message);
  if (mode === "real") edited();
}

async function restoreCachedInput() {
  const version = dayRevision;
  const key = dayKey(picked);
  if (!configured || mode !== "real" || inputBusy || restoringInput === version || realInputs.has(key)) return;
  restoringInput = version;
  try {
    const { input } = await api<{ input: string | null }>(path(picked) + "/input?cached=1");
    if (version === dayRevision && !inputBusy && !realInputs.has(key) && typeof input === "string") {
      showRealInput(key, input, "Loaded from cache.");
    }
  } catch {
    // Manual fetching can report a server error without blocking pasted input.
  } finally {
    if (restoringInput === version) restoringInput = undefined;
  }
}

async function loadInput() {
  const version = dayRevision;
  const selection = picked;
  const previous = real.value;
  inputBusy = true;
  status(inputStatus, "Fetching real input…");
  setAnswerButtons();
  try {
    const data = await api<{ input: string }>(path(selection) + "/input");
    if (version !== dayRevision) return;
    if (real.value !== previous) {
      status(inputStatus, "Kept your edited input.");
      return;
    }
    showRealInput(dayKey(selection), data.input, "Real input loaded.");
  } catch (error) {
    if (version === dayRevision) status(inputStatus, (error as Error).message, "error");
  } finally {
    if (version === dayRevision) {
      inputBusy = false;
      setAnswerButtons();
    }
  }
}

function renderBytes() {
  const bytes = encoder.encode(source.value).length;
  byId("bytes").textContent = bytes.toLocaleString() + (bytes === 1 ? " byte" : " bytes");
}

function debugLine(label: string, line: number, content: string, info: string, column = 1) {
  const row = document.createElement("div");
  row.className = "advent-debug-row";
  const title = document.createElement("button");
  title.type = "button";
  title.className = "advent-debug-name";
  title.textContent = label;
  title.title = `Go to line ${line}`;
  title.addEventListener("click", () => source.goTo(line, column));
  const result = document.createElement("code");
  result.textContent = content;
  const meta = document.createElement("span");
  meta.className = "advent-muted";
  meta.textContent = info;
  row.append(title, result, meta);
  return row;
}

function renderDebug() {
  debugPanel.hidden = !live.checked && !trace;
  for (const mode of ["bindings", "stages"] as const) {
    debugButtons[mode].setAttribute("aria-pressed", String(mode === debugView));
  }
  if (!trace) {
    debugValues.replaceChildren(paragraph("Run a program to inspect its values."));
    return;
  }
  if (debugView === "bindings") {
    debugValues.replaceChildren(...trace.bindings.map(b =>
      debugLine(b.name, b.line, b.value.value, `${b.value.type} · L${b.line}`)));
    if (!trace.bindings.length) debugValues.append(paragraph("Bind a value with name = expression, or open Stages to inspect the pipeline."));
  } else {
    debugValues.replaceChildren(...trace.stages.map(s => {
      const row = debugLine(s.label, s.line, s.outputs.map(v => v.value).join(" → "), `L${s.line}:${s.column}`, s.column);
      if (s.inputs.length) {
        const incoming = document.createElement("div");
        incoming.className = "advent-debug-in";
        incoming.textContent = "In  " + s.inputs.map(v => v.value).join(", ");
        row.append(incoming);
      }
      return row;
    }));
    if (!trace.stages.length) debugValues.append(paragraph("No stages have produced values yet."));
    if (trace.truncated) debugValues.append(paragraph("Showing the first 160 stages."));
  }
}

function updateTrace(next?: Result["trace"], error?: ProgramError) {
  trace = next;
  source.setRunDetails(next?.editor, error);
  renderDebug();
}

function invalidateTrace() {
  trace = undefined;
  source.invalidateRunDetails();
  renderDebug();
}

function cancelRun() {
  clearTimeout(debounce);
  clearTimeout(timeout);
  worker?.terminate();
  worker = undefined;
  runButton.textContent = mode === "sample" ? "Run sample" : "Run real";
}

function resetOutput() {
  output.textContent = "Run your program to see the output.";
  output.dataset.kind = "";
  updateTrace();
  status(runStatus, "Ready");
}

function schedule() {
  clearTimeout(debounce);
  if (live.checked && source.value.trim()) debounce = setTimeout(run, 450);
}

function edited() {
  cancelRun();
  clearAutoAnswer();
  invalidateTrace();
  if (output.dataset.kind || runStatus.textContent === "Running…") status(runStatus, "Edited since last run");
  renderBytes();
  store();
  schedule();
}

function run() {
  cancelRun();
  clearAutoAnswer();
  if (!source.value.trim()) {
    resetOutput();
    status(runStatus, "Enter a program to run.");
    source.focus();
    return;
  }
  const activeMode = mode;
  const input = mode === "sample" ? sample.value : real.value;
  const expectedValue = expected.value.trim();
  invalidateTrace();
  output.textContent = "Running…";
  output.dataset.kind = "";
  status(runStatus, "Running…");
  runButton.textContent = "Stop";
  function runnerError(message: string) {
    cancelRun();
    output.dataset.kind = "error";
    output.textContent = message;
    status(runStatus, "Run failed", "error");
  }

  function startRunner(retry = false) {
    const url = new URL(workerUrl);
    if (retry) url.searchParams.set("retry", String(Date.now()));
    const next = new Worker(url, { type: "module" });
    worker = next;
    timeout = setTimeout(() => {
      if (worker === next) runnerError("The run stopped after 10 seconds.");
    }, 10_000);
    next.addEventListener("error", (event) => {
      if (worker !== next) return;
      const detail = event.message;
      if (!retry && !detail) {
        clearTimeout(timeout);
        next.terminate();
        try {
          startRunner(true);
          return;
        } catch (error) {
          if (error instanceof Error) {
            runnerError(error.message);
            return;
          }
        }
      }
      runnerError(detail || "The browser could not load the Albatross runner. Reload the page and try again.");
    });
    next.addEventListener("message", (event: MessageEvent<Result>) => {
      if (worker !== next) return;
      cancelRun();
      const result = event.data;
      updateTrace(result.trace, result.ok ? undefined : result);
      if (!result.ok) {
        output.dataset.kind = "error";
        output.textContent = `Line ${result.line}, column ${result.column}\n${result.message}`;
        status(runStatus, "Program error", "error");
        return;
      }
      output.dataset.kind = "result";
      output.textContent = result.output || "(empty output)";
      if (activeMode === "sample" && expectedValue) {
        const passed = result.output.trim() === expectedValue;
        status(runStatus, passed ? "Sample passed" : "Sample mismatch", passed ? "success" : "error");
      } else {
        status(runStatus, `Completed in ${result.elapsed.toFixed(2)} ms`);
      }
      const value = result.output.trim();
      if (activeMode === "real" && input.length && !answer.value && validAnswer(value)) {
        answer.value = value;
        autoAnswer = value;
      }
      setAnswerButtons();
    });
    next.postMessage({ source: source.value, input, debug: true });
  }

  try {
    startRunner();
  } catch (error) {
    runnerError(error instanceof Error ? error.message : "The browser could not start the Albatross runner.");
  }
}

function toggleRun() {
  if (!worker) return run();
  cancelRun();
  output.textContent = "Run stopped.";
  status(runStatus, "Stopped");
}

function setWait(seconds: number) {
  waitUntil = Date.now() + seconds * 1000;
  clearTimeout(waitTimer);
  waitTimer = setTimeout(setAnswerButtons, seconds * 1000);
}

async function openNextDay(selection: Picked) {
  const today = adventDate();
  const lastDay = selection.year === today.year ? today.day : daysIn(selection.year);
  if (selection.day < lastDay) {
    const next: Picked = { ...selection, day: selection.day + 1, part: 1 };
    status(puzzleStatus, "Loading next day…");
    try {
      const data = await api<Puzzle>(path(next));
      if (picked === selection && data.articles[0]?.trim()) {
        select(next, data);
        status(puzzleStatus, "Previous day complete", "success");
        return;
      }
    } catch {
      // Keep the accepted answer visible when the next statement is unavailable.
    }
  }
  if (picked === selection) void loadPuzzle(true);
}

async function sendAnswer(selection: Picked, value: string) {
  sending = true;
  status(answerStatus, "Submitting…");
  setAnswerButtons();
  try {
    const result = await api<Verdict>(path(selection) + "/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ part: selection.part, answer: value }),
    });
    if (result.waitSeconds) setWait(result.waitSeconds);
    if (draftKey(selection) !== draftKey(picked)) return;
    status(answerStatus, result.message, result.status === "correct" ? "success" : result.status === "incorrect" ? "error" : "");
    if (result.status === "correct" || result.status === "level") {
      if (puzzle && result.status === "correct") puzzle.solved = Math.max(puzzle.solved, selection.part);
      advanceToPartTwo = result.status === "correct" && selection.part === 1 && selection === picked;
      if (result.status === "correct" && selection.part === 2 && selection === picked) {
        void openNextDay(selection);
      } else {
        void loadPuzzle(true);
      }
    }
  } catch (error) {
    if (draftKey(selection) === draftKey(picked)) status(answerStatus, (error as Error).message, "error");
  } finally {
    sending = false;
    setAnswerButtons();
  }
}

yearSelect.addEventListener("change", () => {
  const year = Number(yearSelect.value);
  select({ year, day: Math.min(picked.day, daysIn(year)), part: 1 });
});
daySelect.addEventListener("change", () => select({ ...picked, day: Number(daySelect.value), part: 1 }));
prevDay.addEventListener("click", () => select({ ...picked, day: picked.day - 1, part: 1 }));
nextDay.addEventListener("click", () => select({ ...picked, day: picked.day + 1, part: 1 }));
partButtons.forEach((button, i) => button.addEventListener("click", () => {
  if (picked.part !== i + 1) select({ ...picked, part: (i + 1) as Part });
}));
refresh.addEventListener("click", () => void loadPuzzle(true));
fetchInput.addEventListener("click", () => void loadInput());
for (const item of ["sample", "real"] as const) modeButtons[item].addEventListener("click", () => setMode(item));
for (const view of ["bindings", "stages"] as const) debugButtons[view].addEventListener("click", () => {
  debugView = view;
  renderDebug();
});
sample.addEventListener("input", () => {
  sampleEdited = true;
  edited();
});
expected.addEventListener("input", edited);
real.addEventListener("input", () => {
  realInputs.set(dayKey(picked), real.value);
  edited();
});
live.addEventListener("change", () => {
  store();
  renderDebug();
  schedule();
});
runButton.addEventListener("click", toggleRun);
answer.addEventListener("input", () => {
  autoAnswer = undefined;
  setAnswerButtons();
});
byId<HTMLFormElement>("answer-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!submit.disabled) void sendAnswer(picked, answer.value.trim());
});
const apple = /Mac|iPhone|iPad/.test(navigator.userAgent);
byId("run-key").textContent = apple ? "⌘ ↵" : "Ctrl+Enter";
runButton.setAttribute("aria-keyshortcuts", apple ? "Meta+Enter" : "Control+Enter");
document.addEventListener("keydown", event => {
  if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.repeat) return;
  event.preventDefault();
  toggleRun();
});

updatePicker();
loadDraft();
renderPuzzle();
renderDebug();
schedule();
void api<{ configured: boolean }>("./api/aoc/status").then(data => {
  configured = data.configured;
  renderPuzzle();
  if (configured) {
    void restoreCachedInput();
    return loadPuzzle(false, true);
  }
  status(puzzleStatus, "Local setup needed");
}).catch(() => {
  status(puzzleStatus, "Offline");
  renderPuzzle();
});
