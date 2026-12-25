// Study suggestions (progress.md §6): fixed rules, no AI, zero cost. Same input → same output.

export const EXAM_WINDOW_DAYS = 60;
export const MAX_PER_SUBJECT = 3;
export const MAX_TOTAL = 5;
export const MAX_TOTAL_NO_EXAM = 3;
export const QUIZ_GAP_NEAR = 3;
export const QUIZ_GAP_FAR = 7;
export const NEAR_EXAM_DAYS = 14;
export const FIRST_QUIZ_WITHIN = 30;
export const PLAN_WITHIN = 30;
export const PLAN_MIN_FOCUS = 60;
export const SECONDS_PER_CARD = 20;
/** Cards in the exam-day warm-up (the copy stays "10" even when fewer are due). */
export const WARM_UP_CARDS = 10;

export type SuggestSubject = {
  id: string;
  name: string;
  /** daysUntil(examDate, today), or null with no date. */
  days: number | null;
  due: number;
  cardCount: number;
  /** Open weak topics in weak-topics.md order. */
  weak: { id: string; topic: string; missCount: number }[];
  /** Whole local days since the newest finished attempt; null if never. */
  daysSinceQuiz: number | null;
  hasSources: boolean;
  weekFocusMin: number;
  studyBlocksLeft: number;
};

export type Rule = "E0" | "R1" | "R2" | "R3a" | "R3b" | "R4" | "R5a" | "R5b";
export type Suggestion = {
  subjectId: string;
  rule: Rule;
  /** The whole line; `strong` is its bold beginning. */
  text: string;
  strong: string;
  subText: string | null;
  href: string;
};
export type SuggestResult = { mode: "exam" | "ideas"; suggestions: Suggestion[] };

const RULE_ORDER: Rule[] = ["E0", "R1", "R2", "R3a", "R3b", "R4", "R5a", "R5b"];
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const line = (subjectId: string, rule: Rule, strong: string, rest: string, subText: string | null, href: string): Suggestion =>
  ({ subjectId, rule, text: strong + rest, strong, subText, href });

const byName = (a: SuggestSubject, b: SuggestSubject) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const inExamWindow = (days: number | null): days is number => days !== null && days >= 0 && days <= EXAM_WINDOW_DAYS;

/** Every rule that fires for one subject, in rule order. */
export function rulesFor(s: SuggestSubject, mode: "exam" | "ideas"): Suggestion[] {
  const base = `/subjects/${s.id}`;
  const out: Suggestion[] = [];
  if (mode === "exam" && s.days === 0) {
    if (s.cardCount > 0) out.push(line(s.id, "E0", "Quick warm-up:", ` review ${WARM_UP_CARDS} cards`, "Keep it light today", `${base}/review`));
    return out;
  }
  if (s.due >= 1) {
    out.push(line(s.id, "R1", `Review ${s.due} due ${plural(s.due, "card", "cards")}`, "", `About ${Math.ceil((s.due * SECONDS_PER_CARD) / 60)} min`, `${base}/review`));
  }
  if (s.weak.length >= 1) {
    const more = s.weak.length - 1;
    out.push(line(s.id, "R2", "Practise weak topic:", ` ${s.weak[0].topic}`, more >= 1 ? `+${more} more ${plural(more, "weak topic", "weak topics")}` : null, `${base}/weak-topics?practise=${s.weak[0].id}`));
  }
  if (s.hasSources) {
    if (mode === "exam" && s.daysSinceQuiz === null && s.days !== null && s.days <= FIRST_QUIZ_WITHIN) {
      out.push(line(s.id, "R3a", "Take your first quiz", "", "See what you already know", `${base}/quizzes?make=1`));
    } else if (s.daysSinceQuiz !== null) {
      const gap = mode === "exam" && s.days !== null && s.days <= NEAR_EXAM_DAYS ? QUIZ_GAP_NEAR : QUIZ_GAP_FAR;
      if (s.daysSinceQuiz >= gap) {
        const ago = s.daysSinceQuiz === 1 ? "yesterday" : `${s.daysSinceQuiz} days ago`;
        out.push(line(s.id, "R3b", "Take a quiz", ` — last one was ${ago}`, null, `${base}/quizzes?make=1`));
      }
    }
  }
  if (mode === "exam" && s.days !== null && s.days <= PLAN_WITHIN && s.studyBlocksLeft === 0 && s.weekFocusMin < PLAN_MIN_FOCUS) {
    out.push(line(s.id, "R4", "Plan study blocks:", " no study booked this week", "Pencil in a few in your timetable", `/timetable?add=1&subject=${s.id}&kind=study`));
  }
  if (s.cardCount === 0 && s.hasSources) out.push(line(s.id, "R5a", "Make flashcards", " from your notes", null, `${base}/flashcards`));
  else if (!s.hasSources && mode === "exam") out.push(line(s.id, "R5b", "Add your notes", ` for ${s.name}`, "Then we can make cards and quizzes", base));
  return out;
}

/** Subjects with an exam in the window, soonest first (ties by name, then id). */
export function examCandidates(subjects: SuggestSubject[]): SuggestSubject[] {
  return subjects.filter((s) => inExamWindow(s.days)).sort((a, b) => a.days! - b.days! || byName(a, b));
}

export function suggest(subjects: SuggestSubject[]): SuggestResult {
  const exams = examCandidates(subjects);
  const mode = exams.length ? "exam" : "ideas";
  const candidates = mode === "exam"
    ? exams
    : [...subjects].sort((a, b) => b.due - a.due || b.weak.length - a.weak.length || byName(a, b));
  const perSubject = mode === "exam" ? MAX_PER_SUBJECT : 1;
  const max = mode === "exam" ? MAX_TOTAL : MAX_TOTAL_NO_EXAM;
  const lists = candidates.map((s) => rulesFor(s, mode).slice(0, perSubject));

  // Round-robin: everyone's 1st, then everyone's 2nd, … until the total is reached.
  const picked = new Set<Suggestion>();
  for (let pass = 0; pass < perSubject && picked.size < max; pass++) {
    for (const list of lists) {
      if (picked.size >= max) break;
      if (list[pass]) picked.add(list[pass]);
    }
  }
  // Display order: grouped by subject (candidate order), rule order within.
  const suggestions = lists.flatMap((list) => list.filter((x) => picked.has(x)).sort((a, b) => RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule)));
  return { mode, suggestions };
}
