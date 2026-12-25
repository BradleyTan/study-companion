import { describe, expect, it } from "vitest";
import { chartSummary, detailLine, dueCopy, quizRowLabel, streakCopy, studiedCopy } from "./copy";
import { countdown, countdownLabel, daysUntil, isExamDate } from "./exam";
import { quizTrend } from "./quiz-trend";
import { milestone, streak, weekDotsLabel } from "./streak";
import {
  EXAM_WINDOW_DAYS, MAX_PER_SUBJECT, MAX_TOTAL, MAX_TOTAL_NO_EXAM, PLAN_MIN_FOCUS, rulesFor, suggest, type SuggestSubject,
} from "./suggest";
import { NONE, OTHER, weekStats, yScale } from "./week";

// ---- exam countdown ------------------------------------------------------------------------

describe("exam countdown", () => {
  it("validates real dates between 2000 and 2100", () => {
    expect(isExamDate("2027-01-15")).toBe(true);
    expect(isExamDate("2000-01-01")).toBe(true);
    expect(isExamDate("2100-12-31")).toBe(true);
    expect(isExamDate("1999-12-31")).toBe(false);
    expect(isExamDate("2101-01-01")).toBe(false);
    expect(isExamDate("2027-02-30")).toBe(false);
    expect(isExamDate("2027-1-5")).toBe(false);
    expect(isExamDate("")).toBe(false);
  });

  it("counts whole calendar days on the date strings", () => {
    expect(daysUntil("2027-01-15", "2027-01-03")).toBe(12);
    expect(daysUntil("2027-01-03", "2027-01-03")).toBe(0);
    expect(daysUntil("2027-01-02", "2027-01-03")).toBe(-1);
    // Across a daylight-saving change and a year end it's still whole days.
    expect(daysUntil("2027-03-29", "2027-03-27")).toBe(2);
    expect(daysUntil("2027-01-01", "2026-12-31")).toBe(1);
  });

  it("labels and tones follow the table", () => {
    expect(countdownLabel(12)).toBe("12 days to go");
    expect(countdownLabel(8)).toBe("8 days to go");
    expect(countdownLabel(5)).toBe("5 days to go");
    expect(countdownLabel(1)).toBe("Tomorrow");
    expect(countdownLabel(0)).toBe("Today — good luck!");
    expect(countdownLabel(-1)).toBe("Exam done ✓");
    expect(countdownLabel(-14)).toBe("Exam done ✓");
    expect(countdownLabel(-15)).toBeNull();
    expect(countdown("2027-01-15", "2027-01-03")).toEqual({ days: 12, text: "12 days to go", tone: "card", date: "Fri 15 Jan", label: "Exam in 12 days, Friday 15 January" });
    expect(countdown("2027-01-15", "2027-01-07")?.tone).toBe("card");
    expect(countdown("2027-01-15", "2027-01-08")?.tone).toBe("highlight");
    expect(countdown("2027-01-15", "2027-01-14")?.label).toBe("Exam tomorrow, Friday 15 January");
    expect(countdown("2027-01-15", "2027-01-15")?.label).toBe("Exam today. Good luck!");
    expect(countdown("2027-01-15", "2027-01-16")).toMatchObject({ tone: "done", label: "Exam done, Friday 15 January" });
    expect(countdown(null, "2027-01-16")).toBeNull();
    expect(countdown("2027-01-01", "2027-01-16")).toBeNull();
  });
});

// ---- streak --------------------------------------------------------------------------------

describe("streak", () => {
  const today = "2026-12-24"; // a Thursday
  it("counts back from today when today is active", () => {
    const s = streak(["2026-12-22", "2026-12-23", "2026-12-24"], today);
    expect(s).toMatchObject({ current: 3, best: 3, activeToday: true });
  });
  it("stays alive from yesterday until midnight", () => {
    const s = streak(["2026-12-21", "2026-12-22", "2026-12-23"], today);
    expect(s).toMatchObject({ current: 3, activeToday: false });
  });
  it("is 0 when neither today nor yesterday is active, and keeps the best run", () => {
    const s = streak(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-20"], today);
    expect(s).toMatchObject({ current: 0, best: 4, activeToday: false });
  });
  it("counts duplicates once and ignores days outside the 400-day window or in the future", () => {
    const s = streak(["2026-12-24", "2026-12-24", "2026-12-25", "2024-01-01", "2024-01-02", "nonsense"], today);
    expect(s).toMatchObject({ current: 1, best: 1 });
  });
  it("week dots follow the week start", () => {
    const mon = streak(["2026-12-21", "2026-12-24"], today, "mon");
    expect(mon.weekDots.map((d) => d.key)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(mon.weekDots.map((d) => [d.active, d.today, d.future])).toEqual([
      [true, false, false], [false, false, false], [false, false, false], [true, true, false], [false, false, true], [false, false, true], [false, false, true],
    ]);
    const sun = streak([], today, "sun");
    expect(sun.weekDots[0]).toMatchObject({ key: "2026-12-20", weekday: "Sunday" });
    expect(weekDotsLabel(mon.weekDots)).toBe(
      "This week: Monday studied, Tuesday rest day, Wednesday rest day, Thursday studied, Friday still ahead, Saturday still ahead, Sunday still ahead",
    );
    expect(weekDotsLabel(streak([], today).weekDots)).toContain("Thursday not yet");
  });
  it("milestones", () => {
    expect([1, 3, 5, 7, 14, 30, 50, 100, 101].map(milestone)).toEqual([null, 3, null, 7, 14, 30, 50, 100, null]);
  });
  it("copy never mentions a break", () => {
    expect(streakCopy({ current: 0, best: 5, activeToday: false })).toEqual({ value: "Start today", sub: "One focus round, card review or quiz counts.", best: "Best: 5 days" });
    expect(streakCopy({ current: 1, best: 1, activeToday: true })).toEqual({ value: "1 day", sub: "Studied today ✓", best: null });
    expect(streakCopy({ current: 5, best: 12, activeToday: false })).toEqual({ value: "5 days", sub: "Study today to make it 6", best: "Best: 12 days" });
  });
});

// ---- week comparison -----------------------------------------------------------------------

describe("week stats", () => {
  const subjects = [{ id: "bio", name: "Biology" }, { id: "chem", name: "Chemistry" }, { id: "art", name: "Art" }];
  const min = (m: number) => m * 60;
  it("y scale rounds to 30 min up to 2 h, then to the hour", () => {
    expect(yScale(0)).toBe(60);
    expect(yScale(61)).toBe(90);
    expect(yScale(120)).toBe(120);
    expect(yScale(121)).toBe(180);
    expect(yScale(185)).toBe(240);
  });
  it("compares this week so far with the same weekdays last week", () => {
    // Thursday 24 Dec; week from Monday 21 Dec.
    const w = weekStats({
      todayKey: "2026-12-24", weekStart: "mon", subjects,
      entries: [
        { day: "2026-12-14", subjectId: "bio", sec: min(30) }, // last Monday
        { day: "2026-12-18", subjectId: "bio", sec: min(60) }, // last Friday (after "same point")
        { day: "2026-12-22", subjectId: "bio", sec: min(40) },
        { day: "2026-12-22", subjectId: "chem", sec: min(30) },
        { day: "2026-12-24", subjectId: null, sec: min(10) },
        { day: "2026-12-24", subjectId: "gone", sec: min(5) }, // deleted subject → No subject
        { day: "2026-12-01", subjectId: "bio", sec: min(99) }, // too old
      ],
    });
    expect(w.thisSoFarSec).toBe(min(85));
    expect(w.lastSamePointSec).toBe(min(30));
    expect(w.lastTotalSec).toBe(min(90));
    expect(w.days.map((d) => d.isToday)).toEqual([false, false, false, true, false, false, false]);
    expect(w.days.map((d) => d.future)).toEqual([false, false, false, false, true, true, true]);
    expect(w.days[1].segments).toEqual([{ key: "bio", sec: min(40) }, { key: "chem", sec: min(30) }]);
    expect(w.days[3].segments).toEqual([{ key: NONE, sec: min(15) }]);
    expect(w.days[4].lastSec).toBe(min(60));
    expect(w.subjects).toEqual([{ subjectId: "bio", thisSec: min(40), lastSec: min(90) }, { subjectId: "chem", thisSec: min(30), lastSec: 0 }]);
    expect(w.noSubjectThisSec).toBe(min(15));
    expect(w.scaleMin).toBe(90);
    expect(w.any).toBe(true);
  });
  it("merges subjects beyond the top five into Other", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
    const w = weekStats({ todayKey: "2026-12-24", weekStart: "mon", subjects: many, entries: many.map((s, i) => ({ day: "2026-12-23", subjectId: s.id, sec: min(70 - i * 5) })) });
    expect(w.top).toEqual(["s0", "s1", "s2", "s3", "s4"]);
    expect(w.days[2].segments.map((s) => s.key)).toEqual(["s0", "s1", "s2", "s3", "s4", OTHER]);
    expect(w.days[2].segments.at(-1)!.sec).toBe(min(45 + 40));
  });
  it("orders subject ties by name and handles an empty fortnight", () => {
    const w = weekStats({ todayKey: "2026-12-24", weekStart: "sun", subjects, entries: [{ day: "2026-12-21", subjectId: "chem", sec: 600 }, { day: "2026-12-21", subjectId: "art", sec: 600 }] });
    expect(w.subjects.map((s) => s.subjectId)).toEqual(["art", "chem"]);
    const empty = weekStats({ todayKey: "2026-12-24", weekStart: "mon", subjects, entries: [] });
    expect(empty.any).toBe(false);
    expect(empty.scaleMin).toBe(60);
  });
  it("studied copy and the chart's text", () => {
    expect(studiedCopy(0, 0)).toEqual({ value: "0 min", sub: "A short round is a great start." });
    expect(studiedCopy(min(260), min(185))).toEqual({ value: "4 h 20 min", sub: "Same point last week: 3 h 5 min" });
    expect(detailLine({ key: "2026-12-15", future: false, thisSec: min(70), lastSec: min(50), bySubject: [{ name: "Biology", sec: min(40) }, { name: "Chemistry", sec: min(30) }] }))
      .toEqual({ before: "Tuesday 15 Dec: ", strong: "1 h 10 min", after: ", Biology 40 min, Chemistry 30 min. Last Tuesday: 50 min." });
    expect(detailLine({ key: "2026-12-15", future: false, thisSec: 0, lastSec: min(50), bySubject: [] }).before).toBe("Tuesday 15 Dec: no focus rounds. Last Tuesday: 50 min.");
    expect(detailLine({ key: "2026-12-17", future: true, thisSec: 0, lastSec: min(60), bySubject: [] }).before).toBe("Thursday 17 Dec is still ahead. Last Thursday: 1 h.");
    expect(chartSummary(min(260), min(185), [{ key: "2026-12-14", thisSec: min(20) }, { key: "2026-12-15", thisSec: min(70) }]))
      .toBe("Study time this week by day. Total 4 h 20 min, last week at this point 3 h 5 min. Most on Tuesday, 1 h 10 min.");
  });
  it("due copy", () => {
    expect(dueCopy(12, 40)).toEqual({ value: "12 cards", sub: "Start review", link: true });
    expect(dueCopy(0, 40)).toEqual({ value: "All done ✓", sub: "Nothing due today", link: false });
    expect(dueCopy(0, 0)).toEqual({ value: "No cards yet", sub: "Make some from your notes", link: false });
  });
});

// ---- quiz trend ----------------------------------------------------------------------------

describe("quiz trend", () => {
  const att = (scores: number[], total = 10) => scores.map((s, i) => ({ finishedAt: `2026-12-${String(i + 1).padStart(2, "0")}T10:00:00Z`, score: s, total }));
  it("keeps the newest 8 finished attempts, oldest first", () => {
    const t = quizTrend([...att([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), { finishedAt: null, score: null, total: null }, { finishedAt: "2026-12-30T00:00:00Z", score: 0, total: 0 }])!;
    expect(t.scores.map((s) => s.score)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(t.last).toMatchObject({ score: 10, total: 10 });
  });
  it("trending up when the newest three beat the three before by 10 points", () => {
    expect(quizTrend(att([6, 7, 7, 8, 7, 9, 8, 8]))!.trend).toBe("up"); // 83.3 vs 73.3: exactly 10 points is up
    expect(quizTrend(att([5, 5, 5, 6, 6, 6]))!.trend).toBe("up");
    expect(quizTrend(att([5, 5, 5, 5, 6, 6]))!.trend).toBe("steady");
  });
  it("lower runs show the best instead of a trend word; fewer than 4 have none", () => {
    const t = quizTrend(att([9, 9, 9, 5, 5, 5]))!;
    expect(t.trend).toBe("lower");
    expect(t.best).toMatchObject({ score: 9 });
    expect(quizTrend(att([5, 6, 9]))!.trend).toBeNull();
    expect(quizTrend([])).toBeNull();
  });
  it("row label carries the data", () => {
    const t = quizTrend(att([6, 7, 7, 8, 7, 9, 8, 8]))!;
    expect(quizRowLabel("Biology", { ...t, trend: "up" })).toBe("Biology quizzes. Last 8 scores, oldest first: 60, 70, 70, 80, 70, 90, 80, 80 percent. Last 8 out of 10. Trending up.");
  });
});

// ---- suggestions (progress.md §6.6) --------------------------------------------------------

const subj = (over: Partial<SuggestSubject> & { id: string }): SuggestSubject => ({
  name: over.id, days: null, due: 0, cardCount: 10, weak: [], daysSinceQuiz: 1, hasSources: true, weekFocusMin: 120, studyBlocksLeft: 1, ...over,
});
const rules = (s: SuggestSubject, mode: "exam" | "ideas" = "exam") => rulesFor(s, mode).map((x) => x.rule);
const weak = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `w${i}`, topic: `Topic ${i}`, missCount: 1 }));

describe("suggestions", () => {
  it("exam day: only E0, and nothing without cards", () => {
    const s = subj({ id: "a", name: "Biology", days: 0, due: 30, weak: weak(2), daysSinceQuiz: null, studyBlocksLeft: 0, weekFocusMin: 0 });
    expect(rulesFor(s, "exam")).toEqual([{ subjectId: "a", rule: "E0", text: "Quick warm-up: review 10 cards", strong: "Quick warm-up:", subText: "Keep it light today", href: "/subjects/a/review" }]);
    expect(rules({ ...s, cardCount: 0 })).toEqual([]);
    expect(suggest([{ ...s, cardCount: 0 }])).toEqual({ mode: "exam", suggestions: [] });
  });

  it("R1 singular/plural and the minutes estimate", () => {
    expect(rulesFor(subj({ id: "a", days: 20, due: 14 }), "exam")[0]).toMatchObject({ rule: "R1", text: "Review 14 due cards", subText: "About 5 min", href: "/subjects/a/review" });
    expect(rulesFor(subj({ id: "a", days: 20, due: 1 }), "exam")[0]).toMatchObject({ text: "Review 1 due card", subText: "About 1 min" });
  });

  it("R2 names the first weak topic and links to practise it", () => {
    expect(rulesFor(subj({ id: "a", days: 20, weak: weak(3) }), "exam")[0]).toMatchObject({ rule: "R2", text: "Practise weak topic: Topic 0", strong: "Practise weak topic:", subText: "+2 more weak topics", href: "/subjects/a/weak-topics?practise=w0" });
    expect(rulesFor(subj({ id: "a", days: 20, weak: weak(2) }), "exam")[0].subText).toBe("+1 more weak topic");
    expect(rulesFor(subj({ id: "a", days: 20, weak: weak(1) }), "exam")[0].subText).toBeNull();
  });

  it("R3 boundaries", () => {
    expect(rules(subj({ id: "a", days: 14, daysSinceQuiz: 3 }))).toContain("R3b");
    expect(rules(subj({ id: "a", days: 14, daysSinceQuiz: 2 }))).not.toContain("R3b");
    expect(rules(subj({ id: "a", days: 15, daysSinceQuiz: 6 }))).not.toContain("R3b");
    expect(rules(subj({ id: "a", days: 15, daysSinceQuiz: 7 }))).toContain("R3b");
    expect(rulesFor(subj({ id: "a", days: 15, daysSinceQuiz: 7 }), "exam").find((x) => x.rule === "R3b")).toMatchObject({ text: "Take a quiz — last one was 7 days ago", href: "/subjects/a/quizzes?make=1" });
    expect(rulesFor(subj({ id: "a", days: 3, daysSinceQuiz: 1 }), "exam")).toEqual([]); // 1 < gap 3
    expect(rules(subj({ id: "a", days: 15, daysSinceQuiz: 9, hasSources: false }))).not.toContain("R3b");
  });

  it("R3b counts the days since the last quiz", () => {
    // The smallest gap is 3 days, so the "yesterday" wording can't come up with today's constants.
    const s = subj({ id: "a", days: 10, daysSinceQuiz: 3 });
    expect(rulesFor(s, "exam").find((x) => x.rule === "R3b")!.text).toBe("Take a quiz — last one was 3 days ago");
  });

  it("R3a only when the exam is 30 days or less away and never with R3b", () => {
    expect(rules(subj({ id: "a", days: 30, daysSinceQuiz: null }))).toContain("R3a");
    expect(rules(subj({ id: "a", days: 31, daysSinceQuiz: null }))).not.toContain("R3a");
    expect(rules(subj({ id: "a", days: 30, daysSinceQuiz: null, hasSources: false }))).not.toContain("R3a");
    expect(rulesFor(subj({ id: "a", days: 30, daysSinceQuiz: null }), "exam").find((x) => x.rule === "R3a")).toMatchObject({ text: "Take your first quiz", subText: "See what you already know" });
  });

  it("R4 needs no study block left and under an hour of focus", () => {
    const base = subj({ id: "a", days: 20, studyBlocksLeft: 0, weekFocusMin: 0 });
    expect(rulesFor(base, "exam").find((x) => x.rule === "R4")).toMatchObject({ text: "Plan study blocks: no study booked this week", subText: "Pencil in a few in your timetable", href: "/timetable?add=1&subject=a&kind=study" });
    expect(rules({ ...base, studyBlocksLeft: 1 })).not.toContain("R4");
    expect(rules({ ...base, weekFocusMin: PLAN_MIN_FOCUS })).not.toContain("R4");
    expect(rules({ ...base, weekFocusMin: PLAN_MIN_FOCUS - 1 })).toContain("R4");
    expect(rules({ ...base, days: 31 })).not.toContain("R4");
  });

  it("R5a and R5b never both fire", () => {
    expect(rules(subj({ id: "a", days: 20, cardCount: 0 }))).toContain("R5a");
    const none = rulesFor(subj({ id: "a", name: "Biology", days: 50, cardCount: 0, hasSources: false, daysSinceQuiz: null }), "exam");
    expect(none.map((x) => x.rule)).toEqual(["R5b"]);
    expect(none[0]).toMatchObject({ text: "Add your notes for Biology", subText: "Then we can make cards and quizzes", href: "/subjects/a" });
    expect(rules(subj({ id: "a", days: 20, cardCount: 0 }))).not.toContain("R5b");
  });

  it("max 3 per subject, max 5 total, round-robin with 3 exam subjects", () => {
    const busy = (id: string, days: number) => subj({ id, name: id.toUpperCase(), days, due: 5, weak: weak(1), daysSinceQuiz: 10, studyBlocksLeft: 0, weekFocusMin: 0, cardCount: 0 });
    const a = busy("a", 5), b = busy("b", 10), c = busy("c", 20);
    expect(rules(a).length).toBeGreaterThan(MAX_PER_SUBJECT);
    const { mode, suggestions } = suggest([c, a, b]);
    expect(mode).toBe("exam");
    expect(suggestions).toHaveLength(MAX_TOTAL);
    // Pass 1: a1, b1, c1; pass 2: a2, b2 (stop at 5). Shown grouped by subject in rule order.
    expect(suggestions.map((s) => `${s.subjectId}:${s.rule}`)).toEqual(["a:R1", "a:R2", "b:R1", "b:R2", "c:R1"]);
    const solo = suggest([a]).suggestions;
    expect(solo.map((s) => s.rule)).toEqual(["R1", "R2", "R3b"]);
  });

  it("no-exam mode: 1 per subject, 3 total, never R4 (or R3a, R5b, E0)", () => {
    const list = ["d", "a", "b", "c"].map((id, i) => subj({ id, name: id, due: i, weak: weak(1), studyBlocksLeft: 0, weekFocusMin: 0, daysSinceQuiz: null, cardCount: 0 }));
    const { mode, suggestions } = suggest(list);
    expect(mode).toBe("ideas");
    expect(suggestions).toHaveLength(MAX_TOTAL_NO_EXAM);
    expect(suggestions.map((s) => s.subjectId)).toEqual(["c", "b", "a"]); // most due first
    expect(new Set(suggestions.map((s) => s.subjectId)).size).toBe(3);
    const only = subj({ id: "x", studyBlocksLeft: 0, weekFocusMin: 0, daysSinceQuiz: null, hasSources: false, cardCount: 0 });
    expect(rules(only, "ideas")).toEqual([]);
    expect(rules(subj({ id: "y", daysSinceQuiz: 7 }), "ideas")).toEqual(["R3b"]);
    expect(rules(subj({ id: "y", daysSinceQuiz: 6 }), "ideas")).toEqual([]);
    expect(suggest(list.map((s) => ({ ...s, days: 61 }))).mode).toBe("ideas");
  });

  it("past exams and exams over 60 days away are not candidates", () => {
    const past = subj({ id: "p", days: -1, due: 3 });
    const far = subj({ id: "f", days: EXAM_WINDOW_DAYS + 1, due: 3 });
    const near = subj({ id: "n", days: EXAM_WINDOW_DAYS, due: 3 });
    expect(suggest([past, far]).mode).toBe("ideas");
    const r = suggest([past, far, near]);
    expect(r.mode).toBe("exam");
    expect(new Set(r.suggestions.map((s) => s.subjectId))).toEqual(new Set(["n"]));
  });

  it("is deterministic: ties by name (case-insensitive) then id", () => {
    const x = [subj({ id: "2", name: "bio", days: 9, due: 1 }), subj({ id: "1", name: "Bio", days: 9, due: 1 }), subj({ id: "3", name: "Art", days: 9, due: 1 })];
    const first = suggest(x).suggestions.map((s) => s.subjectId);
    expect(first).toEqual(["3", "1", "2"]);
    expect(suggest([...x].reverse()).suggestions.map((s) => s.subjectId)).toEqual(first);
    const ideas = [subj({ id: "b", name: "Zoo", due: 2 }), subj({ id: "a", name: "zoo", due: 2 })];
    expect(suggest(ideas).suggestions.map((s) => s.subjectId)).toEqual(["a", "b"]);
  });
});
