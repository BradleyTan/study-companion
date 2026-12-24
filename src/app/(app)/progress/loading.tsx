import { PROGRESS_COPY } from "@/lib/progress/copy";

/** Skeletons at their real sizes, so nothing jumps (progress.md §8). Static under reduced motion. */
export default function Loading() {
  return (
    <div className="flex flex-col gap-4 sm:gap-6" aria-busy="true" aria-label="Loading your progress">
      <header className="flex flex-col gap-1">
        <h1 className="font-display text-xl sm:text-[28px]">{PROGRESS_COPY.title}</h1>
        <p className="text-ink-soft">{PROGRESS_COPY.sub}</p>
      </header>
      <div className="skeleton h-44 w-full sm:max-w-sm" />
      <div className="grid grid-cols-2 gap-4 pt-2 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-28" />)}
      </div>
      <div className="skeleton h-[160px]" />
      <div className="grid grid-cols-1 gap-4 sm:gap-6 min-[900px]:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="flex flex-col gap-3">
            {[0, 1, 2].map((j) => <div key={j} className="skeleton h-16" />)}
          </div>
        ))}
      </div>
    </div>
  );
}
