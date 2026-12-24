import { beforeEach, describe, expect, it, vi } from "vitest";
import { newSrs } from "@/lib/srs/scheduler";
import { demoRepo } from "./repo/demo";
import type { Repo } from "./repo/types";
import { progressView } from "./progress";

let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({ getRepo: async () => repo, requireUser: async () => ({ id: repo.userId, demo: true }) }));
const subjectActions = await import("./actions/subjects");

const DAY = 86_400_000;
// Thursday 24 Dec 2026, 12:00 UTC (the demo profile is in UTC, weeks start on Monday).
const NOW = Date.parse("2026-12-24T12:00:00Z");
const at = (daysAgo: number, hour = 10) => new Date(NOW - daysAgo * DAY - (12 - hour) * 3_600_000).toISOString();

async function focus(subjectId: string | null, daysAgo: number, min: number) {
  const end = at(daysAgo);
  await repo.addStudySession({
    subjectId, kind: "focus", plannedSec: min * 60, focusedSec: min * 60, completed: true,
    startedAt: new Date(Date.parse(end) - min * 60_000).toISOString(), endedAt: end, clientKey: crypto.randomUUID(),
  });
}

beforeEach(() => {
  repo = demoRepo(crypto.randomUUID());
});

describe("subject exam date (actions)", () => {
  it("saves, keeps and clears the exam date", async () => {
    const r = await subjectActions.createSubject({ name: "Biology", colour: "mint", emoji: "🧬", examDate: "2027-01-15" });
    if (!r.ok) throw new Error(r.error);
    expect((await repo.getSubject(r.id))?.examDate).toBe("2027-01-15");
    await subjectActions.updateSubject(r.id, { name: "Bio", colour: "mint", emoji: "🧬" });
    expect((await repo.getSubject(r.id))?.examDate).toBe("2027-01-15");
    await subjectActions.updateSubject(r.id, { name: "Bio", colour: "mint", emoji: "🧬", examDate: "" });
    expect((await repo.getSubject(r.id))?.examDate).toBeNull();
  });
  it("refuses a bad date and another student's subject", async () => {
    const bad = await subjectActions.createSubject({ name: "Biology", colour: "mint", emoji: "🧬", examDate: "2027-02-30" });
    expect(bad).toEqual({ ok: false, error: "That doesn't look like a date. Try again or leave it empty." });
    const theirs = await demoRepo(crypto.randomUUID()).createSubject({ name: "Law", colour: "sky", emoji: "⚖️" });
    expect(await subjectActions.updateSubject(theirs.id, { name: "Mine", colour: "sky", emoji: "⚖️", examDate: "2027-01-01" })).toEqual({ ok: false, error: "Subject not found." });
  });
});

describe("timestamp reads", () => {
  it("lists review and focus times since an instant, oldest first, focus only", async () => {
    const s = await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" });
    const [card] = await repo.createFlashcards([{ subjectId: s.id, front: "Q", back: "A", origin: "manual" }]);
    for (const d of [3, 1, 10]) await repo.addCardReview({ flashcardId: card.id, subjectId: s.id, rating: 3, prevState: 0, reviewedAt: at(d), clientKey: null, srs: newSrs(new Date(NOW)) });
    expect(await repo.listReviewTimes(at(5))).toEqual([at(3), at(1)]);
    await focus(s.id, 2, 25);
    await repo.addStudySession({ subjectId: null, kind: "short_break", plannedSec: 300, focusedSec: 300, completed: true, startedAt: at(1, 9), endedAt: at(1), clientKey: crypto.randomUUID() });
    expect(await repo.listFocusTimes(at(5))).toEqual([at(2)]);
  });
});

describe("progressView", () => {
  it("brand new: no subjects, empty sections", async () => {
    const v = await progressView(repo, NOW);
    expect(v.todayKey).toBe("2026-12-24");
    expect(v.subjects).toEqual([]);
    expect(v.exams).toEqual({ ok: true, data: { mode: "ideas", suggestions: [] } });
    expect(v.streak).toMatchObject({ ok: true, data: { current: 0, best: 0 } });
    expect(v.due).toEqual({ ok: true, data: { due: 0, cards: 0 } });
  });

  it("builds exam cards, streak, study time and weak topics", async () => {
    const bio = await repo.createSubject({ name: "Biology", colour: "mint", emoji: "🧬", examDate: "2027-01-05" }); // 12 days
    const chem = await repo.createSubject({ name: "Chemistry", colour: "sky", emoji: "🧪", examDate: "2027-06-01" }); // far away
    await focus(bio.id, 0, 30);
    await focus(bio.id, 1, 20);
    await focus(chem.id, 7, 45); // last Thursday
    await repo.saveWeakTopic(bio.id, { topic: "Krebs cycle", missCount: 3, rightStreak: 0, lastMissedAt: at(1), clearedAt: null, chunkIds: [], recent: [false] });

    const v = await progressView(repo, NOW);
    expect(v.exams.ok && v.exams.data.mode).toBe("exam");
    if (!v.exams.ok || v.exams.data.mode !== "exam") throw new Error("expected exam mode");
    expect(v.exams.data.cards.map((c) => [c.subjectId, c.days])).toEqual([[bio.id, 12]]);
    // No notes: practise the weak topic, plan blocks (under an hour this week), add notes (max 3).
    expect(v.exams.data.cards[0].suggestions.map((s) => s.rule)).toEqual(["R2", "R4", "R5b"]);
    expect(v.exams.data.cards[0].suggestions[0].href).toMatch(new RegExp(`^/subjects/${bio.id}/weak-topics\\?practise=`));

    expect(v.streak).toMatchObject({ ok: true, data: { current: 2, activeToday: true } });
    expect(v.studied).toEqual({ ok: true, data: { thisSec: 50 * 60, lastSec: 45 * 60 } });
    expect(v.chart.ok && v.chart.data.subjects.map((s) => s.subjectId)).toEqual([bio.id, chem.id]);
    expect(v.weak).toMatchObject({ ok: true, data: { openCount: 1, anyEver: true, top: [{ topic: "Krebs cycle", missCount: 3, subjectId: bio.id }] } });
    expect(v.quizzes).toEqual({ ok: true, data: [] });
    expect(v.reviewed).toEqual({ ok: true, data: { thisWeek: 0, lastWeek: 0 } });
  });

  it("a failed read only fails the sections that need it", async () => {
    await repo.createSubject({ name: "Biology", colour: "mint", emoji: "🧬" });
    const broken: Repo = { ...repo, listWeakTopics: async () => { throw new Error("db down"); } };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const v = await progressView(broken, NOW);
    expect(v.weak).toEqual({ ok: false });
    expect(v.exams).toEqual({ ok: false });
    expect(v.chart.ok).toBe(true);
    expect(v.streak.ok).toBe(true);
  });
});
