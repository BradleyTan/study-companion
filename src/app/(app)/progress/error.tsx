"use client";
import { useEffect } from "react";
import { ProgressHeader } from "@/components/progress/progress-screen";
import { useSound } from "@/components/sound-provider";
import { Button } from "@/components/ui/button";
import { PROGRESS_COPY } from "@/lib/progress/copy";

// Set when the student presses Try again, so a second failure (and only that) plays `boop`.
let retried = false;

/** Whole page failed (progress.md §8). */
export default function ProgressError({ error, retry }: { error: unknown; retry: () => void }) {
  const { play } = useSound();
  useEffect(() => {
    if (!retried) return;
    retried = false;
    play("boop");
  }, [error, play]);
  return (
    <div className="flex flex-col gap-6">
      <ProgressHeader />
      <div role="alert" className="sticker mx-auto mt-4 flex max-w-md flex-col items-center gap-3 p-6 text-center">
        <p className="font-display text-2xl">{PROGRESS_COPY.pageFailed}</p>
        <Button variant="primary" onClick={() => { retried = true; retry(); }}>{PROGRESS_COPY.tryAgain}</Button>
      </div>
    </div>
  );
}
