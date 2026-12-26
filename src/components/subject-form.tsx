"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { daysUntil, EXAM_COPY, isExamDate } from "@/lib/progress/exam";
import { COLOUR_NAMES, SUBJECT_COLOURS, SUBJECT_EMOJIS, type SubjectColour } from "@/lib/subjects";
import { createSubject, updateSubject } from "@/server/actions/subjects";
import { CountdownChip } from "./progress/countdown-chip";
import { useSound } from "./sound-provider";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";

type Initial = { id?: string; name: string; colour: SubjectColour; emoji: string; examDate?: string | null };

/** Today in this browser, as a fallback when the page didn't pass the student's local day. */
function browserToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function SubjectFormDialog({ open, onClose, initial, todayKey, focusExam = false }: {
  open: boolean;
  onClose: () => void;
  initial?: Initial;
  /** The student's local day (profile time zone), for the countdown preview. */
  todayKey?: string;
  /** Opened from the countdown chip or "+ Exam date": start in the date field. */
  focusExam?: boolean;
}) {
  const editing = Boolean(initial?.id);
  const [name, setName] = useState(initial?.name ?? "");
  const [colour, setColour] = useState<SubjectColour>(initial?.colour ?? "sky");
  const [emoji, setEmoji] = useState(initial?.emoji ?? SUBJECT_EMOJIS[0]);
  const [examDate, setExamDate] = useState(initial?.examDate ?? "");
  const [error, setError] = useState<string | null>(null);
  const [examError, setExamError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { play } = useSound();
  const router = useRouter();
  const examRef = useRef<HTMLInputElement>(null);
  const savedRef = useRef(false);
  const today = todayKey ?? browserToday();
  const past = examDate !== "" && isExamDate(examDate) && daysUntil(examDate, today) < 0;

  useEffect(() => {
    if (open && focusExam) requestAnimationFrame(() => examRef.current?.focus());
  }, [open, focusExam]);

  /** Cancel or Esc: drop unsaved edits (e.g. "Remove date") so the next Edit starts from what is saved. */
  function cancel() {
    // The native dialog also fires close after a successful save; keep the saved values then.
    if (savedRef.current) { savedRef.current = false; onClose(); return; }
    setName(initial?.name ?? "");
    setColour(initial?.colour ?? "sky");
    setEmoji(initial?.emoji ?? SUBJECT_EMOJIS[0]);
    setExamDate(initial?.examDate ?? "");
    setError(null);
    setExamError(null);
    onClose();
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (examDate !== "" && !isExamDate(examDate)) {
      setExamError(EXAM_COPY.invalid);
      play("boop");
      examRef.current?.focus();
      return;
    }
    start(async () => {
      const input = { name, colour, emoji, examDate };
      const res = await (editing ? updateSubject(initial!.id!, input) : createSubject(input)).catch(() => null);
      if (!res || !res.ok) {
        if (!res) setExamError(EXAM_COPY.saveFailed);
        else if (res.error === EXAM_COPY.invalid) setExamError(res.error);
        else setError(res.error);
        play("boop");
        return;
      }
      play("pop");
      setError(null);
      setExamError(null);
      savedRef.current = true;
      onClose();
      if (!editing) {
        setName("");
        setExamDate("");
      }
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onClose={cancel} title={editing ? "Edit subject" : "New subject"}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div aria-hidden="true" className="sticker flex flex-wrap items-center gap-x-3 gap-y-1 p-3 on-colour" style={{ background: SUBJECT_COLOURS[colour] }}>
          <span className="text-3xl">{emoji}</span>
          <span className="min-w-0 flex-1 truncate text-lg font-bold">{name.trim() || "Subject name"}</span>
          {isExamDate(examDate) && <CountdownChip examDate={examDate} todayKey={today} pastToo />}
        </div>
        <div className="field">
          <label htmlFor="subject-name">Name</label>
          <input
            id="subject-name" className="input" value={name} maxLength={60} required autoFocus={!focusExam}
            placeholder="e.g. Biology 101" onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(error)} aria-describedby={error ? "subject-error" : undefined}
          />
        </div>
        <fieldset className="field">
          <legend className="label mb-1">Colour</legend>
          <div className="flex flex-wrap gap-2">
            {COLOUR_NAMES.map((c) => (
              <label key={c} className="cursor-pointer">
                <input type="radio" name="colour" value={c} checked={colour === c} onChange={() => { setColour(c); play("click"); }} className="peer sr-only" />
                <span
                  className="block h-10 w-10 rounded-full border-[2.5px] border-ink peer-checked:shadow-[0_0_0_3px_var(--card),0_0_0_6px_var(--ink)] peer-focus-visible:outline peer-focus-visible:outline-3 peer-focus-visible:outline-[var(--focus)] peer-focus-visible:outline-offset-4"
                  style={{ background: SUBJECT_COLOURS[c] }}
                />
                <span className="sr-only">{c}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="field">
          <legend className="label mb-1">Icon</legend>
          <div className="grid grid-cols-8 gap-1">
            {SUBJECT_EMOJIS.map((em) => (
              <label key={em} className="cursor-pointer">
                <input type="radio" name="emoji" value={em} checked={emoji === em} onChange={() => { setEmoji(em); play("click"); }} className="peer sr-only" />
                <span className="flex aspect-square items-center justify-center rounded-md border-2 border-transparent text-2xl peer-checked:border-ink peer-checked:bg-highlight peer-focus-visible:outline peer-focus-visible:outline-3 peer-focus-visible:outline-[var(--focus)]">
                  {em}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor="subject-exam">{EXAM_COPY.label}</label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={examRef} id="subject-exam" type="date" className="input sm:w-[220px]" value={examDate} min="2000-01-01" max="2100-12-31"
              onChange={(e) => { setExamDate(e.target.value); setExamError(null); }}
              aria-invalid={Boolean(examError)} aria-describedby={examError ? "subject-exam-hint subject-exam-error" : "subject-exam-hint"}
            />
            {examDate !== "" && (
              <button
                type="button" className="btn btn-ghost btn-sm min-h-11"
                onClick={() => { play("click"); setExamDate(""); setExamError(null); examRef.current?.focus(); }}
              >
                {EXAM_COPY.remove}
              </button>
            )}
          </div>
          <p id="subject-exam-hint" className="hint">{past ? EXAM_COPY.pastHint : EXAM_COPY.hint}</p>
          {examError && <p id="subject-exam-error" role="alert" className="error-text">{examError}</p>}
        </div>
        {error && <p id="subject-error" role="alert" className="error-text">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={cancel}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={pending} sound={null}>
            {pending ? "Saving…" : editing ? "Save changes" : "Create subject"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
