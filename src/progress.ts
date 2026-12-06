import { adventDate, daysIn, firstAdventYear, type Progress } from "./advent-calendar";

const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const calendars = document.querySelector<HTMLElement>("#calendars")!;
const status = document.querySelector("#status")!;
const workspace = document.querySelector<HTMLAnchorElement>("#workspace")!;
const { year: latestYear } = adventDate();
const selection = Number(new URL(location.href).searchParams.get("year"));
const years = Array.from({ length: latestYear - firstAdventYear + 1 }, (_, index) => latestYear - index);
const priority = years.includes(selection) ? selection : latestYear;
const queue = [priority, ...years.filter(year => year !== priority)];
const captions = ["No stars", "One star", "Two stars"];
const glyphs = ["☆☆", "★☆", "★★"];
const saved = new Map<number, Progress>();

function makeCalendar(year: number) {
  const panel = document.createElement("section");
  panel.className = "progress-calendar";
  panel.setAttribute("aria-labelledby", "year-" + year);
  if (year === selection) panel.dataset.selected = "true";

  const header = document.createElement("header");
  header.className = "progress-summary";
  const yearLabel = document.createElement("h2");
  yearLabel.id = "year-" + year;
  yearLabel.textContent = String(year);
  const summary = document.createElement("p");
  summary.textContent = "Loading…";
  header.append(yearLabel, summary);

  const days = document.createElement("ol");
  days.className = "progress-days";
  if (daysIn(year) === 12) days.dataset.short = "true";
  panel.append(header, days);
  calendars.append(panel);
  return { summary, days };
}

const panels = new Map(years.map(year => [year, makeCalendar(year)]));
if (years.includes(selection)) workspace.href = "./advent.html?year=" + selection;

function render(progress: Progress) {
  const panel = panels.get(progress.year);
  if (!panel) return;
  saved.set(progress.year, progress);
  const count = progress.days.reduce<number>((sum, stars) => sum + (stars ?? 0), 0);
  panel.summary.textContent = `${count} / ${daysIn(progress.year) * 2} stars`;
  panel.days.replaceChildren(...progress.days.map((stars, index) => {
    const day = index + 1;
    const caption = stars === null ? "Locked" : captions[stars];
    const entry = document.createElement("li");
    const tile = stars === null ? document.createElement("span") : document.createElement("a");
    tile.className = "progress-day";
    tile.dataset.stars = stars === null ? "locked" : String(stars);
    tile.setAttribute("aria-label", `Day ${day}, ${caption}`);
    if (tile instanceof HTMLAnchorElement) {
      tile.href = `./advent.html?year=${progress.year}&day=${day}&part=${stars ? 2 : 1}`;
      tile.title = `Day ${day} · ${caption}`;
    } else tile.setAttribute("role", "img");
    const number = document.createElement("span");
    number.textContent = String(day);
    number.setAttribute("aria-hidden", "true");
    const rating = document.createElement("span");
    rating.className = "progress-day-stars";
    rating.textContent = stars === null ? "··" : glyphs[stars];
    rating.setAttribute("aria-hidden", "true");
    tile.append(number, rating);
    entry.append(tile);
    return entry;
  }));
}

class ProgressError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(path: string): Promise<T> {
  const response = await fetch("./api/aoc/progress" + path);
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Start the local workspace with bun run dev to load your progress.");
  }
  const data = await response.json();
  if (!response.ok) throw new ProgressError(data.error || "Could not load your progress.", response.status);
  return data;
}

async function load(force = false) {
  refresh.disabled = true;
  calendars.setAttribute("aria-busy", "true");
  status.textContent = "Loading progress…";
  let failure: string | undefined;
  let stale = false;
  try {
    for (const progress of await request<Progress[]>("")) render(progress);
    const remaining = force ? queue : queue.filter(year => !saved.has(year));
    for (const year of remaining) {
      try {
        const progress = await request<Progress>("/" + year + (force ? "?refresh=1" : ""));
        stale ||= Boolean(progress.stale);
        render(progress);
      } catch (error) {
        if (!(error instanceof ProgressError) || [401, 403, 429, 503].includes(error.status)) throw error;
        failure ??= error.message;
      }
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : "Could not load your progress.";
  } finally {
    for (const [year, panel] of panels) {
      if (!saved.has(year)) panel.summary.textContent = "Unavailable";
    }
    status.textContent = failure ?? (stale ? "Some years are showing saved progress." : "");
    calendars.setAttribute("aria-busy", "false");
    refresh.disabled = false;
  }
}

refresh.addEventListener("click", () => void load(true));
void load();
