"use client";
import Link from "next/link";
import { PROGRESS_COPY } from "@/lib/progress/copy";
import type { ProgressView } from "@/server/progress";
import { useSound } from "../sound-provider";
import { NextExams } from "./next-exams";
import { QuizScores } from "./quiz-scores";
import { StatRow } from "./stat-row";
import { StudyChart } from "./study-chart";
import { WeakCard } from "./weak-card";

export function ProgressHeader() {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="font-display text-xl sm:text-[28px]">{PROGRESS_COPY.title}</h1>
      <p className="text-ink-soft">{PROGRESS_COPY.sub}</p>
    </header>
  );
}

/** The progress dashboard (docs/design/screens/progress.md). */
export function ProgressScreen({ view }: { view: ProgressView }) {
  const { play } = useSound();
  if (view.subjects.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <ProgressHeader />
        <div className="sticker relative mx-auto mt-4 flex max-w-lg flex-col items-center gap-3 p-8 text-center">
          <span className="tape" aria-hidden="true" />
          <p className="font-display text-3xl">{PROGRESS_COPY.newTitle}</p>
          <p className="text-ink-soft">{PROGRESS_COPY.newSub}</p>
          <Link href="/subjects" className="btn btn-primary" onClick={() => play("click")}>{PROGRESS_COPY.goToSubjects}</Link>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 sm:gap-6">
      <ProgressHeader />
      <NextExams exams={view.exams} subjects={view.subjects} todayKey={view.todayKey} />
      <StatRow view={view} />
      <StudyChart chart={view.chart} subjects={view.subjects} />
      <div className="grid grid-cols-1 gap-4 sm:gap-6 min-[900px]:grid-cols-2">
        <QuizScores quizzes={view.quizzes} subjects={view.subjects} />
        <WeakCard weak={view.weak} subjects={view.subjects} />
      </div>
    </div>
  );
}
