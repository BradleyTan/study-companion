// Quiz scores per subject (progress.md §5.4). Never reads as decline: a lower run shows the best
// recent score instead of a trend word.

export const TREND_ATTEMPTS = 8;
/** A trend word needs at least this many finished attempts. */
export const TREND_MIN_ATTEMPTS = 4;
/** Points (percent) the newest three must beat the three before them by for "Trending up". */
export const TREND_POINTS = 10;

export type AttemptLike = { finishedAt: string | null; score: number | null; total: number | null };
export type Score = { score: number; total: number; pct: number };
export type QuizTrend = {
  /** Newest 8 finished attempts, oldest → newest. */
  scores: Score[];
  last: Score;
  /** up: "Trending up"; steady: "Steady"; lower: show `best` instead; null: too few attempts. */
  trend: "up" | "steady" | "lower" | null;
  best: Score;
  lastFinishedAt: string;
};

const avg = (list: Score[]) => list.reduce((n, s) => n + s.pct, 0) / list.length;

/** null when the subject has no finished attempt with questions. */
export function quizTrend(attempts: AttemptLike[]): QuizTrend | null {
  const done = attempts
    .filter((a): a is { finishedAt: string; score: number; total: number } => a.finishedAt !== null && a.total !== null && a.total > 0 && a.score !== null)
    .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
    .slice(-TREND_ATTEMPTS);
  if (!done.length) return null;
  const scores = done.map((a) => ({ score: a.score, total: a.total, pct: (a.score / a.total) * 100 }));
  let trend: QuizTrend["trend"] = null;
  if (scores.length >= TREND_MIN_ATTEMPTS) {
    const newest = scores.slice(-3);
    const before = scores.slice(-6, -3);
    const diff = Math.round((avg(newest) - avg(before)) * 1000) / 1000;
    trend = diff >= TREND_POINTS ? "up" : diff >= -TREND_POINTS ? "steady" : "lower";
  }
  const best = scores.reduce((b, s) => (s.pct > b.pct ? s : b), scores[0]);
  return { scores, last: scores[scores.length - 1], trend, best, lastFinishedAt: done[done.length - 1].finishedAt };
}
