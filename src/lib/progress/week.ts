// Study time this week and last week (progress.md §5.2–5.3). Pure: focus rounds come in already
// dated by their local day (the caller maps `endedAt` with the student's time zone).
import { dayOf, isoOf, weekStartOf } from "@/lib/timetable/dates";

/** One saved focus round: its local day, subject (null = "No subject") and focused seconds. */
export type FocusEntry = { day: string; subjectId: string | null; sec: number };

/** Subjects beyond this many (by time this week) share one hatched "Other" segment. */
export const TOP_SUBJECTS = 5;

/** A bar segment: a subject id, "other" (beyond the top 5) or "none" (No subject). */
export type SegmentKey = string;
export const OTHER = "other";
export const NONE = "none";

export type DayStat = {
  key: string;
  isToday: boolean;
  future: boolean;
  thisSec: number;
  lastSec: number;
  /** Bottom → top: top subjects (most time first), then Other, then No subject. */
  segments: { key: SegmentKey; sec: number }[];
  /** Every subject that day, most time first (for the detail line). null = No subject. */
  bySubject: { subjectId: string | null; sec: number }[];
};

export type SubjectWeek = { subjectId: string; thisSec: number; lastSec: number };

export type WeekStats = {
  days: DayStat[];
  /** Subjects with focus time this week or last week, most time this week first (ties by name, id). */
  subjects: SubjectWeek[];
  /** The subjects drawn as their own segment (top 5 this week). */
  top: string[];
  /** This week up to and including today. */
  thisSoFarSec: number;
  /** Last week over the same weekdays (up to and including today's weekday). */
  lastSamePointSec: number;
  lastTotalSec: number;
  noSubjectThisSec: number;
  /** Y axis top in minutes; grid lines at max / 2 and max. */
  scaleMin: number;
  /** Any focus time in either week. */
  any: boolean;
};

/** Y scale: at least an hour, rounded up to 30 min (≤ 2 h) or to the hour. */
export function yScale(maxMinutes: number): number {
  const m = Math.max(maxMinutes, 60);
  return m <= 120 ? Math.ceil(m / 30) * 30 : Math.ceil(m / 60) * 60;
}

export function weekStats(input: { entries: FocusEntry[]; todayKey: string; weekStart: "mon" | "sun"; subjects: { id: string; name: string }[] }): WeekStats {
  const today = dayOf(input.todayKey);
  const first = weekStartOf(today, input.weekStart);
  const lastFirst = first - 7;
  const known = new Map(input.subjects.map((s) => [s.id, s.name]));
  const subjectOf = (id: string | null) => (id && known.has(id) ? id : null);

  // Seconds per (day index 0–13, subject): 0–6 last week, 7–13 this week.
  const cells = Array.from({ length: 14 }, () => new Map<string | null, number>());
  for (const e of input.entries) {
    const i = dayOf(e.day) - lastFirst;
    if (!(i >= 0 && i < 14) || !(e.sec > 0)) continue;
    const sid = subjectOf(e.subjectId);
    cells[i].set(sid, (cells[i].get(sid) ?? 0) + e.sec);
  }
  const total = (m: Map<string | null, number>) => [...m.values()].reduce((a, b) => a + b, 0);

  const perSubject = new Map<string, { thisSec: number; lastSec: number }>();
  cells.forEach((m, i) => {
    for (const [sid, sec] of m) {
      if (!sid) continue;
      const row = perSubject.get(sid) ?? { thisSec: 0, lastSec: 0 };
      if (i >= 7) row.thisSec += sec; else row.lastSec += sec;
      perSubject.set(sid, row);
    }
  });
  const byName = (a: string, b: string) => (known.get(a) ?? "").localeCompare(known.get(b) ?? "", undefined, { sensitivity: "base" }) || a.localeCompare(b);
  const subjects = [...perSubject]
    .map(([subjectId, r]) => ({ subjectId, ...r }))
    .sort((a, b) => b.thisSec - a.thisSec || byName(a.subjectId, b.subjectId));
  const top = subjects.filter((s) => s.thisSec > 0).slice(0, TOP_SUBJECTS).map((s) => s.subjectId);
  const topSet = new Set(top);
  const rank = new Map(subjects.map((s, i) => [s.subjectId, i]));

  const todayIndex = today - first;
  const days: DayStat[] = Array.from({ length: 7 }, (_, i) => {
    const m = cells[7 + i];
    const segments: { key: SegmentKey; sec: number }[] = top.filter((sid) => m.get(sid)).map((sid) => ({ key: sid, sec: m.get(sid)! }));
    let other = 0;
    for (const [sid, sec] of m) if (sid && !topSet.has(sid)) other += sec;
    if (other) segments.push({ key: OTHER, sec: other });
    if (m.get(null)) segments.push({ key: NONE, sec: m.get(null)! });
    const bySubject = [...m]
      .map(([subjectId, sec]) => ({ subjectId, sec }))
      .sort((a, b) => b.sec - a.sec || (a.subjectId === null ? 1 : b.subjectId === null ? -1 : (rank.get(a.subjectId) ?? 0) - (rank.get(b.subjectId) ?? 0)));
    return { key: isoOf(first + i), isToday: i === todayIndex, future: i > todayIndex, thisSec: total(m), lastSec: total(cells[i]), segments, bySubject };
  });

  const thisSoFarSec = days.filter((d) => !d.future).reduce((n, d) => n + d.thisSec, 0);
  const lastSamePointSec = days.slice(0, todayIndex + 1).reduce((n, d) => n + d.lastSec, 0);
  const lastTotalSec = days.reduce((n, d) => n + d.lastSec, 0);
  const maxMin = Math.max(0, ...days.map((d) => d.thisSec / 60), ...days.map((d) => d.lastSec / 60));
  return {
    days, subjects, top, thisSoFarSec, lastSamePointSec, lastTotalSec,
    noSubjectThisSec: days.reduce((n, d) => n + (d.segments.find((s) => s.key === NONE)?.sec ?? 0), 0),
    scaleMin: yScale(maxMin),
    any: thisSoFarSec + lastTotalSec + days.reduce((n, d) => n + d.thisSec, 0) > 0,
  };
}
