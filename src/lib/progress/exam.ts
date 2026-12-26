// Exam countdown (docs/design/screens/progress.md §3–4). Pure: "today" is always passed in as a
// local day key ("2026-12-24" in the student's time zone), never read from the clock.
import { dayOf, longDate, shortDate } from "@/lib/timetable/dates";

export const EXAM_DATE_MIN = "2000-01-01";
export const EXAM_DATE_MAX = "2100-12-31";

export const EXAM_COPY = {
  label: "Exam date (optional)",
  hint: "We'll count down and suggest what to study. Pick your main exam.",
  pastHint: "That date has passed, so it'll show as done.",
  invalid: "That doesn't look like a date. Try again or leave it empty.",
  remove: "Remove date",
  add: "+ Exam date",
  saveFailed: "Couldn't save that. Try again.",
} as const;

/** A real calendar date "YYYY-MM-DD" between 2000-01-01 and 2100-12-31. */
export function isExamDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(dayOf(v))) return false;
  return v >= EXAM_DATE_MIN && v <= EXAM_DATE_MAX;
}

/** Whole calendar days from today to the exam (negative once it has passed). NaN for a bad date. */
export function daysUntil(examDate: string, todayKey: string): number {
  return dayOf(examDate) - dayOf(todayKey);
}

/** Chip text, or null when no chip shows (more than 14 days past). */
export function countdownLabel(days: number): string | null {
  if (!Number.isFinite(days) || days <= -15) return null;
  if (days < 0) return "Exam done ✓";
  if (days === 0) return "Today — good luck!";
  if (days === 1) return "Tomorrow";
  return `${days} days to go`;
}

export type Countdown = {
  days: number;
  text: string;
  /** Chip fill: card (8+ days), highlight (0–7 days), done (dashed card, the subject header only). */
  tone: "card" | "highlight" | "done";
  /** "Fri 15 Jan", added after the countdown on wider screens (subject header and Next exams). */
  date: string;
  /** Accessible name, always with the full date. */
  label: string;
};

/** The countdown chip for an exam date, or null when none shows. */
export function countdown(examDate: string | null | undefined, todayKey: string): Countdown | null {
  if (!examDate) return null;
  const days = daysUntil(examDate, todayKey);
  const text = countdownLabel(days);
  if (text === null) return null;
  const day = dayOf(examDate);
  const full = longDate(day);
  const label = days < 0 ? `Exam done, ${full}` : days === 0 ? "Exam today. Good luck!" : days === 1 ? `Exam tomorrow, ${full}` : `Exam in ${days} days, ${full}`;
  return { days, text, tone: days < 0 ? "done" : days <= 7 ? "highlight" : "card", date: shortDate(day), label };
}
