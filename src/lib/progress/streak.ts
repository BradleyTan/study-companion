// Study streak (progress.md §7). An active day is a local day with a saved focus round, a card
// review or a finished quiz. Pure: the caller maps stored instants to local day keys.
import { dayOf, isoOf, weekdayName, weekStartOf } from "@/lib/timetable/dates";

/** How far back the streak looks (the best run is the longest within this window). */
export const STREAK_LOOKBACK_DAYS = 400;
export const MILESTONES = [3, 7, 14, 30, 50, 100] as const;

export type WeekDot = { key: string; weekday: string; active: boolean; today: boolean; future: boolean };
export type Streak = { current: number; best: number; activeToday: boolean; weekDots: WeekDot[] };

export function streak(activityDayKeys: Iterable<string>, todayKey: string, weekStart: "mon" | "sun" = "mon"): Streak {
  const today = dayOf(todayKey);
  const from = today - (STREAK_LOOKBACK_DAYS - 1);
  const active = new Set<number>();
  for (const k of activityDayKeys) {
    const d = dayOf(k);
    if (Number.isFinite(d) && d >= from && d <= today) active.add(d);
  }
  const runBack = (start: number) => {
    let n = 0;
    while (active.has(start - n) && start - n >= from) n++;
    return n;
  };
  const activeToday = active.has(today);
  const current = activeToday ? runBack(today) : active.has(today - 1) ? runBack(today - 1) : 0;

  let best = 0;
  for (const d of active) {
    if (active.has(d - 1)) continue; // only start counting at the first day of a run
    let n = 1;
    while (active.has(d + n)) n++;
    best = Math.max(best, n);
  }

  const first = weekStartOf(today, weekStart);
  const weekDots = Array.from({ length: 7 }, (_, i) => {
    const d = first + i;
    return { key: isoOf(d), weekday: weekdayName(d), active: active.has(d), today: d === today, future: d > today };
  });
  return { current, best: Math.max(best, current), activeToday, weekDots };
}

/** The milestone the streak is on today ("7 days! ⭐"), or null. */
export function milestone(current: number): number | null {
  return (MILESTONES as readonly number[]).includes(current) ? current : null;
}

/** Text alternative for the week dots: "This week: Monday studied, Tuesday not yet, …". Never scolds. */
export function weekDotsLabel(dots: WeekDot[]): string {
  const part = (d: WeekDot) => `${d.weekday} ${d.active ? "studied" : d.future ? "still ahead" : d.today ? "not yet" : "rest day"}`;
  return `This week: ${dots.map(part).join(", ")}`;
}
