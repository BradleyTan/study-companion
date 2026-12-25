"use client";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { moreExams, onTrack, PROGRESS_COPY } from "@/lib/progress/copy";
import type { Suggestion } from "@/lib/progress/suggest";
import type { ExamsView, ProgressSubject, Section } from "@/server/progress";
import { useSound } from "../sound-provider";
import { subjectStyle } from "../ui/subject-style";
import { CountdownChip } from "./countdown-chip";
import { RuleIcon } from "./icons";
import { SectionError } from "./section-error";

const NUDGE_KEY = "studynest:exam-nudge";
const NUDGE_HIDE_MS = 30 * 86_400_000;
const SHOWN_CARDS = 3;

function SuggestionRow({ s, subject }: { s: Suggestion; subject?: ProgressSubject }) {
  const { play } = useSound();
  const rest = s.text.slice(s.strong.length);
  // "Ideas for today" mixes subjects in one card, so each row names its subject.
  const sub = subject ? [subject.name, s.subText].filter(Boolean).join(" · ") : s.subText;
  return (
    <li>
      <Link href={s.href} className="suggestion-row" onClick={() => play("click")}>
        <span className="flex-none text-ink-soft"><RuleIcon rule={s.rule} /></span>
        <span className="min-w-0 flex-1">
          <span className="block [overflow-wrap:anywhere]">
            {subject && <span aria-hidden="true" className="mr-1">{subject.emoji}</span>}
            <strong>{s.strong}</strong>{rest}
          </span>
          {sub && <span className="block text-sm text-ink-soft">{sub}</span>}
        </span>
        <span aria-hidden="true" className="flex-none font-bold">→</span>
      </Link>
    </li>
  );
}

/** Next exams (or Ideas for today) at the top of the dashboard (progress.md §5.1, §6). */
export function NextExams({ exams, subjects, todayKey }: { exams: Section<ExamsView>; subjects: ProgressSubject[]; todayKey: string }) {
  const [expanded, setExpanded] = useState(false);
  const [nudge, setNudge] = useState(false);
  const { play } = useSound();
  const moreId = useId();
  const byId = new Map(subjects.map((s) => [s.id, s]));

  useEffect(() => {
    try {
      const hidden = Number(localStorage.getItem(NUDGE_KEY) ?? 0);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNudge(!(hidden && Date.now() - hidden < NUDGE_HIDE_MS));
    } catch {
      setNudge(true);
    }
  }, []);

  if (!exams.ok) {
    return (
      <section aria-labelledby="exams-h" className="sticker flex flex-col gap-3 p-4">
        <h2 id="exams-h" className="text-xl font-bold">{PROGRESS_COPY.nextExams}</h2>
        <SectionError />
      </section>
    );
  }
  const view = exams.data;

  if (view.mode === "ideas") {
    if (!subjects.length || !view.suggestions.length) return null;
    return (
      <section aria-labelledby="exams-h" className="flex flex-col gap-3">
        <h2 id="exams-h" className="text-xl font-bold">{PROGRESS_COPY.ideas}</h2>
        <div className="sticker p-4 pb-2">
          <ol className="-mx-1 [&>li:first-child>a]:border-t-0">
            {view.suggestions.map((s) => <SuggestionRow key={`${s.subjectId}${s.rule}`} s={s} subject={byId.get(s.subjectId)} />)}
          </ol>
        </div>
        {nudge && (
          <p className="flex flex-wrap items-center gap-x-2 text-ink-soft">
            <span>
              {PROGRESS_COPY.nudgeBefore}
              <Link href="/subjects" className="inline-block py-2.5 font-bold text-ink underline underline-offset-2" onClick={() => play("click")}>{PROGRESS_COPY.nudgeLink}</Link>
              {PROGRESS_COPY.nudgeAfter}
            </span>
            <button
              type="button" className="btn btn-ghost btn-sm min-h-11"
              onClick={() => {
                play("click");
                setNudge(false);
                try { localStorage.setItem(NUDGE_KEY, String(Date.now())); } catch { /* blocked storage: hidden for this visit */ }
              }}
            >
              {PROGRESS_COPY.notNow}
            </button>
          </p>
        )}
      </section>
    );
  }

  const cards = view.cards;
  const shown = expanded ? cards : cards.slice(0, SHOWN_CARDS);
  return (
    <section aria-labelledby="exams-h" className="flex flex-col gap-3">
      <h2 id="exams-h" className="text-xl font-bold">{PROGRESS_COPY.nextExams}</h2>
      <ul id={moreId} className="grid grid-cols-1 gap-5 pt-2 min-[640px]:grid-cols-2 min-[900px]:grid-cols-3" role="list">
        {shown.map((c, i) => {
          const s = byId.get(c.subjectId);
          if (!s) return null;
          const head = `exam-${c.subjectId}`;
          return (
            <li key={c.subjectId}>
              <article
                aria-labelledby={head} className="sticker lift relative flex h-full flex-col gap-2 p-4 pt-5"
                style={subjectStyle(s.colour, { ["--r" as string]: i % 2 ? "1deg" : "-1deg", rotate: "var(--r)" })}
              >
                <span className="washi" aria-hidden="true" />
                <div className="flex flex-wrap items-center gap-2">
                  <span role="img" aria-label={s.name} className="text-2xl">{s.emoji}</span>
                  <h3 id={head} className="min-w-0 flex-1 text-lg font-bold [overflow-wrap:anywhere]">{s.name}</h3>
                  <CountdownChip examDate={c.examDate} todayKey={todayKey} withDate />
                </div>
                {c.days === 0 && <p className="font-bold">{PROGRESS_COPY.examDay}</p>}
                {c.suggestions.length > 0 ? (
                  <ol className="-mx-1">
                    {c.suggestions.map((x) => <SuggestionRow key={x.rule} s={x} />)}
                  </ol>
                ) : c.days > 0 && c.fired === 0 && (
                  <p className="text-ink-soft">{onTrack(s.name)}</p>
                )}
              </article>
            </li>
          );
        })}
      </ul>
      {cards.length > SHOWN_CARDS && (
        <button
          type="button" className="min-h-11 w-fit font-bold underline underline-offset-2" aria-expanded={expanded} aria-controls={moreId}
          onClick={() => { play("click"); setExpanded(!expanded); }}
        >
          {expanded ? "Show fewer exams" : moreExams(cards.length - SHOWN_CARDS)}
        </button>
      )}
    </section>
  );
}
