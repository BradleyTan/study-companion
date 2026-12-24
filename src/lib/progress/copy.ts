// Dashboard copy (progress.md §11), kept out of the components so tests can pin it.
import { formatDuration } from "@/lib/timer/tally";
import { dayOf, monthShort, weekdayName, ymd } from "@/lib/timetable/dates";
import type { Streak } from "./streak";
import type { QuizTrend } from "./quiz-trend";

export const PROGRESS_COPY = {
  title: "Your progress",
  sub: "How your studying is going. Every bit counts.",
  nextExams: "Next exams",
  ideas: "Ideas for today",
  examDay: "Good luck today! You've got this.",
  nudgeBefore: "Got exams coming up? ",
  nudgeLink: "Add an exam date",
  nudgeAfter: " and we'll count down with you.",
  notNow: "Not now",
  sectionFailed: "We couldn't load this part.",
  pageFailed: "We couldn't load your progress.",
  tryAgain: "Try again",
  newTitle: "Your progress lives here",
  newSub: "Make a subject and study a little. Your streak, study time and quiz scores will show up here.",
  goToSubjects: "Go to subjects",
} as const;

export const onTrack = (subject: string) => `You're on track. Nothing urgent for ${subject} today.`;
export const moreExams = (n: number) => `+${n} more ${n === 1 ? "exam" : "exams"}`;
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---- stat row ----------------------------------------------------------------------------

export function streakCopy(s: Pick<Streak, "current" | "best" | "activeToday">): { value: string; sub: string; best: string | null } {
  if (s.current === 0) return { value: "Start today", sub: "One focus round, card review or quiz counts.", best: s.best > 0 ? `Best: ${plural(s.best, "day", "days")}` : null };
  return {
    value: plural(s.current, "day", "days"),
    sub: s.activeToday ? "Studied today ✓" : `Study today to make it ${s.current + 1}`,
    best: s.best > s.current ? `Best: ${plural(s.best, "day", "days")}` : null,
  };
}

export function studiedCopy(thisSec: number, lastSec: number): { value: string; sub: string } {
  if (thisSec <= 0 && lastSec <= 0) return { value: "0 min", sub: "A short round is a great start." };
  return { value: formatDuration(thisSec), sub: `Same point last week: ${formatDuration(lastSec)}` };
}

export function dueCopy(due: number, cards: number): { value: string; sub: string; link: boolean } {
  if (cards === 0) return { value: "No cards yet", sub: "Make some from your notes", link: false };
  if (due === 0) return { value: "All done ✓", sub: "Nothing due today", link: false };
  return { value: plural(due, "card", "cards"), sub: "Start review", link: true };
}

export const reviewedCopy = (thisWeek: number, lastWeek: number) => ({ value: plural(thisWeek, "card", "cards"), sub: `Last week: ${lastWeek}` });

// ---- study time chart --------------------------------------------------------------------

/** "Tuesday 15 Dec". */
export function dayLabel(key: string): string {
  const d = dayOf(key);
  const { m, d: date } = ymd(d);
  return `${weekdayName(d)} ${date} ${monthShort(m)}`;
}

export type DetailDay = { key: string; future: boolean; thisSec: number; lastSec: number; bySubject: { name: string; sec: number }[] };

/** The chart's live detail line for a picked day. `strong` is the bold total, if any. */
export function detailLine(d: DetailDay): { before: string; strong: string | null; after: string } {
  const name = weekdayName(dayOf(d.key));
  const last = ` Last ${name}: ${formatDuration(d.lastSec)}.`;
  if (d.future) return { before: `${dayLabel(d.key)} is still ahead.${last}`, strong: null, after: "" };
  if (d.thisSec <= 0) return { before: `${dayLabel(d.key)}: no focus rounds.${last}`, strong: null, after: "" };
  const parts = d.bySubject.map((s) => `, ${s.name} ${formatDuration(s.sec)}`).join("");
  return { before: `${dayLabel(d.key)}: `, strong: formatDuration(d.thisSec), after: `${parts}.${last}` };
}

/** The chart's text alternative. */
export function chartSummary(thisSec: number, lastSec: number, days: { key: string; thisSec: number }[]): string {
  const best = days.reduce<{ key: string; thisSec: number } | null>((b, d) => (d.thisSec > 0 && (!b || d.thisSec > b.thisSec) ? d : b), null);
  const most = best ? ` Most on ${weekdayName(dayOf(best.key))}, ${formatDuration(best.thisSec)}.` : "";
  return `Study time this week by day. Total ${formatDuration(thisSec)}, last week at this point ${formatDuration(lastSec)}.${most}`;
}

// ---- quizzes and weak topics -------------------------------------------------------------

export const scoreText = (s: { score: number; total: number }) => `${s.score}/${s.total}`;

/** The quiz row's accessible name. */
export function quizRowLabel(subject: string, t: QuizTrend): string {
  const n = t.scores.length;
  const pcts = t.scores.map((s) => Math.round(s.pct)).join(", ");
  const trend = t.trend === "up" ? " Trending up." : t.trend === "steady" ? " Steady." : t.trend === "lower" ? ` Best recently ${t.best.score} out of ${t.best.total}.` : "";
  return `${subject} quizzes. Last ${n === 1 ? "score" : `${n} scores`}${n > 1 ? ", oldest first" : ""}: ${pcts} percent. Last ${t.last.score} out of ${t.last.total}.${trend}`;
}

export const missedText = (n: number) => (n === 1 ? "missed once" : `missed ${n} times`);
