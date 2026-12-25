"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { dueCopy, reviewedCopy, streakCopy, studiedCopy } from "@/lib/progress/copy";
import { milestone, weekDotsLabel, type Streak } from "@/lib/progress/streak";
import type { ProgressView, Section } from "@/server/progress";
import { useSound } from "../sound-provider";
import { StarIcon } from "./icons";
import { SectionError } from "./section-error";

const SEEN_KEY = "studynest:streak-seen";

function Stat({ label, section, children }: { label: string; section: Section<unknown>; children: ReactNode }) {
  return (
    <div className="sticker stat">
      <p className="text-sm text-ink-soft">{label}</p>
      {section.ok ? children : <SectionError />}
    </div>
  );
}

function StreakBody({ s, todayKey }: { s: Streak; todayKey: string }) {
  const copy = streakCopy(s);
  const badge = milestone(s.current);
  const [pop, setPop] = useState(false);
  // The milestone badge pops on the first view of the day only (no sound: arriving already clicked).
  useEffect(() => {
    if (!badge) return;
    try {
      if (localStorage.getItem(SEEN_KEY) === todayKey) return;
      localStorage.setItem(SEEN_KEY, todayKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPop(true);
    } catch { /* storage blocked: stays static */ }
  }, [badge, todayKey]);
  return (
    <>
      {badge && <span className={`milestone ${pop ? "pop-in" : ""}`}>{badge} days! ⭐</span>}
      {s.current === 0 ? (
        <p className="text-xl font-bold">{copy.value}</p>
      ) : (
        <p className="stat-value flex items-center gap-1.5"><StarIcon />{copy.value}</p>
      )}
      <p className="text-sm">{copy.sub}</p>
      <div role="img" aria-label={weekDotsLabel(s.weekDots)} className="mt-1 flex gap-1.5">
        {s.weekDots.map((d) => (
          <span
            key={d.key} aria-hidden="true"
            className={`week-dot ${d.active ? "week-dot-active" : ""} ${d.today ? "week-dot-today" : ""} ${d.future ? "week-dot-future" : ""}`}
          >
            {d.active ? "✓" : ""}
          </span>
        ))}
      </div>
      {copy.best && <p className="text-sm text-ink-soft">{copy.best}</p>}
    </>
  );
}

/** Streak · Studied this week · Due today · Reviewed this week (progress.md §5.2). */
export function StatRow({ view }: { view: ProgressView }) {
  const { play } = useSound();
  const due = view.due.ok ? dueCopy(view.due.data.due, view.due.data.cards) : null;
  return (
    <section aria-labelledby="stats-h">
      <h2 id="stats-h" className="sr-only">Your week at a glance</h2>
      <ul className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-4" role="list">
        <li>
          <Stat label="Streak" section={view.streak}>
            {view.streak.ok && <StreakBody s={view.streak.data} todayKey={view.todayKey} />}
          </Stat>
        </li>
        <li>
          <Stat label="Studied this week" section={view.studied}>
            {view.studied.ok && (() => {
              const c = studiedCopy(view.studied.data.thisSec, view.studied.data.lastSec);
              return <><p className="stat-value">{c.value}</p><p className="text-sm">{c.sub}</p></>;
            })()}
          </Stat>
        </li>
        <li>
          {due?.link ? (
            <Link href="/review" className="sticker stat lift" onClick={() => play("click")}>
              <span className="text-sm text-ink-soft">Due today</span>
              <span className="stat-value">{due.value}</span>
              <span className="text-sm font-bold underline underline-offset-2">{due.sub}</span>
            </Link>
          ) : (
            <Stat label="Due today" section={view.due}>
              {due && <><p className="stat-value text-xl sm:text-[28px]">{due.value}</p><p className="text-sm">{due.sub}</p></>}
            </Stat>
          )}
        </li>
        <li>
          <Stat label="Reviewed this week" section={view.reviewed}>
            {view.reviewed.ok && (() => {
              const c = reviewedCopy(view.reviewed.data.thisWeek, view.reviewed.data.lastWeek);
              return <><p className="stat-value">{c.value}</p><p className="text-sm">{c.sub}</p></>;
            })()}
          </Stat>
        </li>
      </ul>
    </section>
  );
}
