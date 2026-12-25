"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { PROGRESS_COPY, quizRowLabel, scoreText } from "@/lib/progress/copy";
import type { QuizTrend } from "@/lib/progress/quiz-trend";
import type { ProgressSubject, QuizRow, Section } from "@/server/progress";
import { useSound } from "../sound-provider";
import { subjectStyle } from "../ui/subject-style";
import { SectionError } from "./section-error";

const MAX_ROWS = 6;
const PLOT = 48;

function trendText(t: QuizTrend): string {
  return t.trend === "up" ? "Trending up" : t.trend === "steady" ? "Steady" : t.trend === "lower" ? `Best recently: ${scoreText(t.best)}` : "";
}

function MiniBars({ t }: { t: QuizTrend }) {
  return (
    <div aria-hidden="true" className="relative flex-none pt-2">
      <div className="relative flex items-end gap-1" style={{ height: PLOT }}>
        <span className="absolute inset-x-0 border-t border-[var(--rule)]" style={{ bottom: PLOT / 2 }} />
        {t.scores.map((s, i) => {
          const h = s.pct > 0 ? Math.max(3, (s.pct / 100) * PLOT) : 3;
          const newest = i === t.scores.length - 1;
          return (
            <span key={i} className="relative flex flex-col items-center justify-end" style={{ height: PLOT }}>
              {newest && <span className="absolute h-0 w-0 border-x-[5px] border-t-[6px] border-x-transparent border-t-[var(--ink)]" style={{ bottom: h + 3 }} />}
              {s.pct > 0 ? <span className="qbar" style={{ height: h, animationDelay: `${i * 30}ms` }} /> : <span className="block h-[3px] w-3 bg-ink" />}
            </span>
          );
        })}
      </div>
      <span className="block h-0.5 bg-ink" />
    </div>
  );
}

/** Quiz scores per subject (progress.md §5.4). Lower runs show the best recent score, never a decline. */
export function QuizScores({ quizzes, subjects }: { quizzes: Section<QuizRow[]>; subjects: ProgressSubject[] }) {
  const [all, setAll] = useState(false);
  const [table, setTable] = useState(false);
  const { play } = useSound();
  const listId = useId();
  const tableId = useId();
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const rows = quizzes.ok ? quizzes.data.filter((r) => byId.has(r.subjectId)) : [];
  const shown = all ? rows : rows.slice(0, MAX_ROWS);

  return (
    <section aria-labelledby="quiz-h" className="sticker flex min-w-0 flex-col gap-3 p-4">
      <div>
        <h2 id="quiz-h" className="text-xl font-bold">Quiz scores</h2>
        <p className="text-ink-soft">Your last few quizzes per subject.</p>
      </div>
      {!quizzes.ok ? <SectionError /> : rows.length === 0 ? (
        <div className="flex flex-col items-start gap-2">
          <p>No quizzes finished yet. Take one from any subject and your scores show up here.</p>
          <Link href="/subjects" className="btn btn-ghost btn-sm min-h-11 px-0 underline underline-offset-2" onClick={() => play("click")}>{PROGRESS_COPY.goToSubjects}</Link>
        </div>
      ) : (
        <>
          <ul id={listId} className="-mx-2 flex flex-col" role="list">
            {shown.map(({ subjectId, trend: t }) => {
              const s = byId.get(subjectId)!;
              const word = trendText(t);
              return (
                <li key={subjectId} style={subjectStyle(s.colour)}>
                  <Link href={`/subjects/${subjectId}/quizzes`} className="prog-row flex-wrap sm:flex-nowrap" aria-label={quizRowLabel(s.name, t)} onClick={() => play("click")}>
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 font-bold sm:flex-none sm:basis-36">
                      <span aria-hidden="true">{s.emoji}</span>
                      <span className="truncate">{s.name}</span>
                    </span>
                    <MiniBars t={t} />
                    <span className="flex min-w-0 flex-col sm:ml-auto sm:items-end">
                      <span>Last: <strong>{scoreText(t.last)}</strong></span>
                      {word && <span className={`text-sm text-ink-soft ${t.trend === "up" ? "chip chip-due w-fit" : ""}`}>{word}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {rows.length > MAX_ROWS && (
            <button type="button" className="min-h-11 w-fit font-bold underline underline-offset-2" aria-expanded={all} aria-controls={listId} onClick={() => { play("click"); setAll(!all); }}>
              {all ? "Show fewer" : `Show all (${rows.length})`}
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm min-h-11 w-fit px-0 underline underline-offset-2" aria-expanded={table} aria-controls={tableId} onClick={() => { play("click"); setTable(!table); }}>
            See the numbers
          </button>
          {table && (
            <div id={tableId} className="overflow-x-auto">
              <table className="data-table">
                <caption>Quiz scores, oldest first</caption>
                <thead>
                  <tr><th scope="col">Subject</th><th scope="col">Quizzes 1–8</th><th scope="col">Last</th><th scope="col">Trend</th></tr>
                </thead>
                <tbody>
                  {rows.map(({ subjectId, trend: t }) => (
                    <tr key={subjectId}>
                      <th scope="row">{byId.get(subjectId)!.name}</th>
                      <td>{t.scores.map(scoreText).join(", ")}</td>
                      <td>{scoreText(t.last)}</td>
                      <td>{trendText(t) || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
