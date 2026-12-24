import "server-only";
// The progress dashboard's data (docs/design/screens/progress.md §2). Everything is read in one
// server render; each section is computed from what it needs, so one failed read only empties
// the sections that depend on it ("We couldn't load this part.").
import { quizTrend, type QuizTrend } from "@/lib/progress/quiz-trend";
import { streak, STREAK_LOOKBACK_DAYS, type Streak } from "@/lib/progress/streak";
import { examCandidates, rulesFor, suggest, type SuggestSubject, type Suggestion } from "@/lib/progress/suggest";
import { weekStats, type FocusEntry, type WeekStats } from "@/lib/progress/week";
import { sortOpen } from "@/lib/quiz/weak";
import { dueBySubject, localDayBounds, newAllowanceLeft, safeTimeZone } from "@/lib/srs/due";
import type { SubjectColour } from "@/lib/subjects";
import { dayOf, instantOf, isoOf, localOf, weekStartOf } from "@/lib/timetable/dates";
import { occurrences } from "@/lib/timetable/slots";
import { toSchedule } from "./cards";
import type { Flashcard, NoteSummary, QuizAttempt, Repo, Source, StudySession, TimetableSlot, WeakTopic } from "./repo/types";

export type Section<T> = { ok: true; data: T } | { ok: false };

export type ProgressSubject = { id: string; name: string; colour: SubjectColour; emoji: string; examDate: string | null };

export type ExamCard = {
  subjectId: string; examDate: string; days: number; suggestions: Suggestion[];
  /** How many rules fire for the subject. A card can show none when the 5-suggestion cap is reached,
   *  and then it must not say "You're on track" (QA, docs/qa/progress.md). */
  fired: number;
};
export type ExamsView =
  | { mode: "exam"; cards: ExamCard[] }
  | { mode: "ideas"; suggestions: Suggestion[] };

export type QuizRow = { subjectId: string; trend: QuizTrend };
export type WeakRow = { id: string; topic: string; missCount: number; subjectId: string };
export type WeakView = { openCount: number; top: WeakRow[]; perSubject: { subjectId: string; count: number }[]; anyEver: boolean };

export type ProgressView = {
  todayKey: string;
  weekStart: "mon" | "sun";
  subjects: ProgressSubject[];
  exams: Section<ExamsView>;
  streak: Section<Streak>;
  studied: Section<{ thisSec: number; lastSec: number }>;
  due: Section<{ due: number; cards: number }>;
  reviewed: Section<{ thisWeek: number; lastWeek: number }>;
  chart: Section<WeekStats>;
  quizzes: Section<QuizRow[]>;
  weak: Section<WeakView>;
};

/** A read that failed comes back as null (the sections using it show their error). */
const safe = <T>(p: Promise<T>): Promise<T | null> => p.catch((e: unknown) => {
  console.error("progress read failed", e instanceof Error ? e.message : e);
  return null;
});
const section = <T>(make: () => T | null): Section<T> => {
  try {
    const data = make();
    return data === null ? { ok: false } : { ok: true, data };
  } catch (e) {
    console.error("progress section failed", e instanceof Error ? e.message : e);
    return { ok: false };
  }
};
const finished = (a: QuizAttempt) => a.finishedAt !== null && a.total !== null && a.total > 0;

/** Throws only when the subjects or the profile can't be read (the whole page fails). */
export async function progressView(repo: Repo, now: number): Promise<ProgressView> {
  const [profile, allSubjects] = await Promise.all([repo.getProfile(), repo.listSubjects()]);
  const tz = safeTimeZone(profile.timezone);
  const weekStart = profile.weekStart;
  const today = localOf(tz, now).day;
  const todayKey = isoOf(today);
  const keyOf = (iso: string) => isoOf(localOf(tz, Date.parse(iso)).day);
  const firstDay = weekStartOf(today, weekStart);
  const weekStartIso = new Date(instantOf(tz, firstDay, 0)).toISOString();
  const lastWeekStartIso = new Date(instantOf(tz, firstDay - 7, 0)).toISOString();
  const weekEndMs = instantOf(tz, firstDay + 7, 0);
  const streakSince = new Date(instantOf(tz, today - (STREAK_LOOKBACK_DAYS - 1), 0)).toISOString();
  const subjects: ProgressSubject[] = allSubjects.map((s) => ({ id: s.id, name: s.name, colour: s.colour, emoji: s.emoji, examDate: s.examDate }));
  const ids = subjects.map((s) => s.id);
  const perSubject = <T>(read: (id: string) => Promise<T>) => safe(Promise.all(ids.map(read)).then((list) => new Map(ids.map((id, i) => [id, list[i]]))));

  const { start: dayStart, end: dayEnd } = localDayBounds(tz, new Date(now));
  const [cards, introduced, sessions, focusTimes, reviewTimes, reviewedThis, reviewedSinceLast, slots, attempts, weak, notes, files] = await Promise.all([
    safe(repo.listFlashcards()),
    safe(repo.countIntroducedSince(dayStart.toISOString())),
    safe(repo.listStudySessions({ endedSince: lastWeekStartIso })),
    safe(repo.listFocusTimes(streakSince)),
    safe(repo.listReviewTimes(streakSince)),
    safe(repo.countReviewsSince(weekStartIso)),
    safe(repo.countReviewsSince(lastWeekStartIso)),
    safe(repo.listSlots()),
    perSubject<QuizAttempt[]>((id) => repo.listAttempts({ subjectId: id })),
    perSubject<WeakTopic[]>((id) => repo.listWeakTopics(id)),
    perSubject<NoteSummary[]>((id) => repo.listNotes(id)),
    perSubject<Source[]>((id) => repo.listSources(id)),
  ]);

  const dueInfo = (c: Flashcard[], intro: number) => {
    const { total, bySubject } = dueBySubject(c.map(toSchedule), dayEnd, newAllowanceLeft(intro));
    return { total, bySubject };
  };
  const focus = (s: StudySession[]) => s.filter((x) => x.kind === "focus" && Date.parse(x.endedAt) <= now);
  const entries = (s: StudySession[]): FocusEntry[] => focus(s).map((x) => ({ day: keyOf(x.endedAt), subjectId: x.subjectId, sec: x.focusedSec }));

  const chart = section(() => (sessions ? weekStats({ entries: entries(sessions), todayKey, weekStart, subjects }) : null));

  const exams = section<ExamsView>(() => {
    if (!cards || introduced === null || !sessions || !slots || !attempts || !weak || !notes || !files) return null;
    const due = dueInfo(cards, introduced).bySubject;
    const weekFocus = new Map<string, number>();
    for (const s of focus(sessions)) {
      if (s.subjectId && Date.parse(s.endedAt) >= Date.parse(weekStartIso)) weekFocus.set(s.subjectId, (weekFocus.get(s.subjectId) ?? 0) + s.focusedSec);
    }
    const input: SuggestSubject[] = subjects.map((s) => {
      const newest = (attempts.get(s.id) ?? []).filter(finished).map((a) => a.finishedAt!).sort().at(-1);
      const blocks = slots.filter((x) => x.kind === "study" && x.subjectId === s.id)
        .reduce((n, x: TimetableSlot) => n + occurrences(x, now, weekEndMs).length, 0);
      return {
        id: s.id, name: s.name,
        days: s.examDate ? dayOf(s.examDate) - today : null,
        due: due.get(s.id) ?? 0,
        cardCount: cards.filter((c) => c.subjectId === s.id).length,
        weak: sortOpen((weak.get(s.id) ?? []).filter((w) => !w.clearedAt)).map((w) => ({ id: w.id, topic: w.topic, missCount: w.missCount })),
        daysSinceQuiz: newest ? today - dayOf(keyOf(newest)) : null,
        hasSources: (notes.get(s.id) ?? []).some((n) => n.chars > 0) || (files.get(s.id) ?? []).some((f) => f.extractStatus === "ready"),
        weekFocusMin: Math.floor((weekFocus.get(s.id) ?? 0) / 60),
        studyBlocksLeft: blocks,
      };
    });
    const result = suggest(input);
    if (result.mode === "ideas") return { mode: "ideas", suggestions: result.suggestions };
    return {
      mode: "exam",
      cards: examCandidates(input).map((s) => ({
        subjectId: s.id, examDate: subjects.find((x) => x.id === s.id)!.examDate!, days: s.days!,
        suggestions: result.suggestions.filter((x) => x.subjectId === s.id),
        fired: rulesFor(s, "exam").length,
      })),
    };
  });

  const streakSection = section(() => {
    if (!focusTimes || !reviewTimes || !attempts) return null;
    const days = new Set<string>();
    for (const t of focusTimes) if (Date.parse(t) <= now) days.add(keyOf(t));
    for (const t of reviewTimes) days.add(keyOf(t));
    for (const list of attempts.values()) for (const a of list) if (finished(a) && Date.parse(a.finishedAt!) >= Date.parse(streakSince)) days.add(keyOf(a.finishedAt!));
    return streak(days, todayKey, weekStart);
  });

  const quizzes = section<QuizRow[]>(() => {
    if (!attempts) return null;
    return ids
      .map((id) => ({ subjectId: id, trend: quizTrend(attempts.get(id) ?? []) }))
      .filter((r): r is QuizRow => r.trend !== null)
      .sort((a, b) => b.trend.lastFinishedAt.localeCompare(a.trend.lastFinishedAt));
  });

  const weakSection = section<WeakView>(() => {
    if (!weak) return null;
    const all = ids.flatMap((id) => weak.get(id) ?? []);
    const open = sortOpen(all.filter((w) => !w.clearedAt));
    return {
      openCount: open.length,
      top: open.slice(0, 5).map((w) => ({ id: w.id, topic: w.topic, missCount: w.missCount, subjectId: w.subjectId })),
      perSubject: ids.map((id) => ({ subjectId: id, count: open.filter((w) => w.subjectId === id).length })).filter((x) => x.count > 0),
      anyEver: all.length > 0,
    };
  });

  return {
    todayKey, weekStart, subjects, exams, chart, quizzes, weak: weakSection,
    streak: streakSection,
    studied: section(() => (chart.ok ? { thisSec: chart.data.thisSoFarSec, lastSec: chart.data.lastSamePointSec } : null)),
    due: section(() => (cards && introduced !== null ? { due: dueInfo(cards, introduced).total, cards: cards.length } : null)),
    reviewed: section(() => (reviewedThis !== null && reviewedSinceLast !== null ? { thisWeek: reviewedThis, lastWeek: Math.max(0, reviewedSinceLast - reviewedThis) } : null)),
  };
}

/** Today's local day key in the student's time zone. */
export function todayKeyFor(tz: string, now: number): string {
  return isoOf(localOf(safeTimeZone(tz), now).day);
}
