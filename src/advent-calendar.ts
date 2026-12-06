export const firstAdventYear = 2015;
export const daysIn = (year: number) => year >= 2025 ? 12 : 25;

export function adventDate(now = Date.now()) {
  const eastern = new Date(now - 5 * 60 * 60 * 1000);
  const december = eastern.getUTCMonth() === 11;
  const year = eastern.getUTCFullYear() - (december ? 0 : 1);
  return { year, day: december ? Math.min(eastern.getUTCDate(), daysIn(year)) : daysIn(year) };
}

export type Progress = {
  year: number;
  days: (0 | 1 | 2 | null)[];
  fetchedAt: number;
  stale?: boolean;
};
