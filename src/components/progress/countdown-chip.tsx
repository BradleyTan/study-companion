import type { Ref } from "react";
import { countdown, type Countdown } from "@/lib/progress/exam";
import { CalendarIcon } from "../timetable/icons";

/** Small calendar glyph before the countdown (no emoji, so it never competes with the subject's). */
const Glyph = () => <CalendarIcon size={14} />;

const toneClass = (c: Countdown) => (c.tone === "highlight" ? "chip-due" : c.tone === "done" ? "chip-exam-done" : "");

/** The visible text: countdown, plus " · Fri 15 Jan" from 640 px when `withDate`. */
function Body({ c, withDate }: { c: Countdown; withDate: boolean }) {
  return (
    <>
      <Glyph />
      <span>{c.text}</span>
      {withDate && c.tone !== "done" && <span className="hidden sm:inline">· {c.date}</span>}
    </>
  );
}

/**
 * The exam countdown chip (progress.md §4) as plain text: the full date is in the accessible
 * text. `pastToo` shows "Exam done ✓" (the subject header only).
 */
export function CountdownChip({ examDate, todayKey, withDate = false, pastToo = false, className = "" }: {
  examDate: string | null;
  todayKey: string;
  withDate?: boolean;
  pastToo?: boolean;
  className?: string;
}) {
  const c = countdown(examDate, todayKey);
  if (!c || (c.days < 0 && !pastToo)) return null;
  return (
    <span className={`chip exam-chip ${toneClass(c)} ${className}`} data-testid="exam-chip">
      <span aria-hidden="true" className="contents"><Body c={c} withDate={withDate} /></span>
      <span className="sr-only">{c.label}</span>
    </span>
  );
}

/** The same chip as a button (subject header): opens the edit dialog at the date field. */
export function CountdownButton({ countdown: c, onClick, ref }: { countdown: Countdown; onClick: () => void; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" className={`chip exam-chip exam-chip-btn ${toneClass(c)}`} aria-label={c.label} onClick={onClick} data-testid="exam-chip">
      <Body c={c} withDate />
    </button>
  );
}
