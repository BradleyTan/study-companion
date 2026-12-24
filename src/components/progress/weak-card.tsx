"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { missedText } from "@/lib/progress/copy";
import type { ProgressSubject, Section, WeakView } from "@/server/progress";
import { useSound } from "../sound-provider";
import { subjectStyle } from "../ui/subject-style";
import { StarIcon } from "./icons";
import { SectionError } from "./section-error";

/** The top open weak topics across subjects (progress.md §5.5). */
export function WeakCard({ weak, subjects }: { weak: Section<WeakView>; subjects: ProgressSubject[] }) {
  const [expanded, setExpanded] = useState(false);
  const { play } = useSound();
  const linksId = useId();
  const byId = new Map(subjects.map((s) => [s.id, s]));

  return (
    <section aria-labelledby="weak-h" className="sticker flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="weak-h" className="text-xl font-bold">Weak topics to practise</h2>
        {weak.ok && weak.data.openCount > 0 && <span className="chip">{weak.data.openCount} open</span>}
      </div>
      {!weak.ok ? <SectionError /> : weak.data.openCount === 0 ? (
        weak.data.anyEver ? (
          <p className="flex items-center gap-2"><StarIcon />All clear! You&apos;ve got every topic you missed.</p>
        ) : (
          <p>Nothing tricky yet. Anything you miss in a quiz shows up here to practise.</p>
        )
      ) : (
        <>
          <ul className="flex flex-col gap-3" role="list">
            {weak.data.top.map((t) => {
              const s = byId.get(t.subjectId);
              if (!s) return null;
              return (
                <li key={t.id} className="topic-note flex min-h-14 items-center gap-3 border-l-[6px] p-3" style={subjectStyle(s.colour, { rotate: "0deg" })}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold [overflow-wrap:anywhere]">{t.topic}</span>
                    <span className="block text-sm text-ink-soft">
                      <span aria-hidden="true">{s.emoji}</span> {s.name} · {missedText(t.missCount)}
                    </span>
                  </span>
                  <Link
                    href={`/subjects/${s.id}/weak-topics?practise=${t.id}`} className="btn btn-sm min-h-11 flex-none" aria-label={`Practise ${t.topic}, ${s.name}`}
                    onClick={() => play("click")}
                  >
                    Practise
                  </Link>
                </li>
              );
            })}
          </ul>
          {weak.data.openCount > weak.data.top.length && (
            weak.data.perSubject.length === 1 ? (
              <Link href={`/subjects/${weak.data.perSubject[0].subjectId}/weak-topics`} className="inline-block w-fit py-2.5 font-bold underline underline-offset-2" onClick={() => play("click")}>
                See all weak topics
              </Link>
            ) : (
              <div className="flex flex-col gap-1">
                <button type="button" className="min-h-11 w-fit font-bold underline underline-offset-2" aria-expanded={expanded} aria-controls={linksId} onClick={() => { play("click"); setExpanded(!expanded); }}>
                  See all weak topics
                </button>
                {expanded && (
                  <ul id={linksId} className="flex flex-wrap gap-x-4" role="list">
                    {weak.data.perSubject.map((p) => {
                      const s = byId.get(p.subjectId);
                      return s && (
                        <li key={p.subjectId}>
                          <Link href={`/subjects/${s.id}/weak-topics`} className="inline-flex min-h-11 items-center font-bold underline underline-offset-2" onClick={() => play("click")}>
                            <span aria-hidden="true" className="mr-1">{s.emoji}</span>{s.name} · {p.count}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )
          )}
        </>
      )}
    </section>
  );
}
