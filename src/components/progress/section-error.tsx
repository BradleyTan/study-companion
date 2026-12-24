"use client";
import { useRouter } from "next/navigation";
import { PROGRESS_COPY } from "@/lib/progress/copy";
import { Button } from "../ui/button";

/** One section that couldn't load (progress.md §8): the rest of the page still shows. */
export function SectionError() {
  const router = useRouter();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-ink-soft">{PROGRESS_COPY.sectionFailed}</p>
      <Button size="sm" onClick={() => router.refresh()}>{PROGRESS_COPY.tryAgain}</Button>
    </div>
  );
}
