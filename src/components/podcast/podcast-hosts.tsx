"use client";
import { PODCAST_HOSTS, type Speaker } from "@/lib/podcast/script";

const SPEAKERS: Speaker[] = ["sam", "jo"];

/**
 * Sam and Jo's stickers (podcast.md 4.1 "Host strip"). The current speaker lifts and carries the
 * "talking" (or "paused") chip; the chip text carries the state, never colour alone.
 */
export function PodcastHosts({ speaker, state, small = false }: { speaker: Speaker | null; state: "talking" | "paused" | null; small?: boolean }) {
  return (
    <div className="flex items-start justify-center gap-6" data-testid="podcast-hosts">
      {SPEAKERS.map((s) => {
        const h = PODCAST_HOSTS[s];
        const on = speaker === s && state !== null;
        return (
          <div key={s} className="flex flex-col items-center gap-1 text-center">
            <span
              key={on && state === "talking" ? `${s}-on` : s}
              className={`host-sticker host-${s} ${small ? "host-small" : ""} ${on ? "host-on" : ""} ${on && state === "talking" ? "host-pop" : ""}`}
              role="img" aria-label={h.name}
            >
              {h.emoji}
            </span>
            <span className="font-bold">{h.name}</span>
            <span className="text-sm text-ink-soft">{h.role}</span>
            <span className="flex h-7 items-center gap-1" data-testid={`host-${s}-state`}>
              {on && <span className="chip host-chip">{state}</span>}
              {on && state === "talking" && (
                <span className="wave" aria-hidden="true"><span /><span /><span /></span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** The writing animation (podcast.md 5.2): dots fill Sam's bubble, then Jo's. Static under reduced motion. */
export function PodcastWriting() {
  return (
    <div className="flex items-end justify-center gap-6" aria-hidden="true">
      {SPEAKERS.map((s, i) => (
        <div key={s} className={`writing-host writing-${i ? "b" : "a"} flex flex-col items-center gap-2`}>
          <span className="writing-bubble"><span /><span /><span /></span>
          <span className={`host-sticker host-${s} host-small`}>{PODCAST_HOSTS[s].emoji}</span>
        </div>
      ))}
    </div>
  );
}
