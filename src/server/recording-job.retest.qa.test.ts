import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

// QA re-test of the long-recording fixes (docs/qa/recording-notes.md, "Re-test"): no double refunds
// across tabs, the per-part lock, a reload's previous driver id, and a duplicated tab. Demo repo;
// Groq is only ever a stubbed fetch.
let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: true, lastSignInAt: null }),
}));
const jobs = await import("./recording-job");
const { recordingPartPath } = await import("./files");
const { utcDay } = await import("./ai");
const { wav } = await import("./recording.test-audio");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const day = () => utcDay();

async function setup() {
  repo = demoRepo(crypto.randomUUID());
  return (await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" })).id;
}
const parts = (secs: number[]) => secs.map((sec) => ({ sec, size: 16000 * sec + 44 }));

async function started(subjectId: string, secs: number[]) {
  const s = await jobs.startRecordingJob({ subjectId, name: "Lecture", ext: "wav", parts: parts(secs) });
  if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
  const id = s.result.job.id;
  for (let i = 0; i < secs.length; i++) {
    await jobs.recordingPartUpload({ jobId: id, index: i, size: 1000 });
    store.files.set(recordingPartPath(repo.userId, id, i), wav(secs[i]));
  }
  const fin = await jobs.finishRecordingUpload({ jobId: id });
  if (!fin.ok) throw new Error(fin.error);
  return fin.job;
}
const part = (jobId: string, driver = A, previous?: string) => jobs.runRecordingPart({ jobId, driver, ...(previous ? { previous } : {}) });
const text = "An enzyme is a protein that speeds up a reaction in the cell.";
const verbose = (duration: number) => new Response(JSON.stringify({ text, duration, segments: [{ start: 0, end: duration, text, no_speech_prob: 0.01, avg_logprob: -0.1 }] }), { status: 200, headers: { "content-type": "application/json" } });

/** Groq stubbed: transcriptions wait for `release()`; everything else fails (summaries fall back). */
function gatedGroq() {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const calls: number[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/audio/transcriptions")) { calls.push(Date.now()); await gate; return verbose(30); }
    return new Response("{}", { status: 500 });
  }));
  return { calls, release };
}

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("no double refunds across tabs (re-test)", () => {
  it("Stop in one tab racing the final summary in another: one of them wins, one refund, the go kept", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    await part(job.id);
    await part(job.id);
    expect((await repo.getRecordingJob())!.status).toBe("summary");
    const before = await repo.audioSecondsUsed(day());
    const [stop, fin] = await Promise.all([jobs.stopRecordingJob({ jobId: job.id }), part(job.id)]);
    expect(stop.ok).toBe(true);
    expect(fin.ok).toBe(true);
    expect(await repo.getRecordingJob()).toBeNull();
    const refunded = before - (await repo.audioSecondsUsed(day()));
    // Stop would give back total − heard (0 here); done gives back total − heard − slack (0). Never both, never more.
    expect(refunded).toBeLessThanOrEqual(0);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
  });

  it("Stop from two tabs, the daily clean-up and a page load all at once on a day-stale job: refunded once, one note line", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id);
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 25 * 3600_000).toISOString();
    const before = await repo.audioSecondsUsed(day());
    let removes = 0;
    await Promise.all([
      jobs.stopRecordingJob({ jobId: job.id }),
      jobs.stopRecordingJob({ jobId: job.id }),
      jobs.sweepStaleRecordingJobs(async () => [{ userId: repo.userId }], () => repo, async () => { removes++; }),
      jobs.recordingState(),
      jobs.recordingState(),
    ]);
    expect(before - (await repo.audioSecondsUsed(day()))).toBe(60);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
    const first = (await repo.getNote(job.noteId!))!.contentText.split("\n\n")[0];
    expect(first.match(/We stopped|stopped by itself|left for a day/gi)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(removes).toBeLessThanOrEqual(1);
  });

  it("Cancel in the dialog racing a second tab's page load on a stale upload: one go back", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "Up", ext: "wav", parts: parts([600, 60]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    await repo.reserveAi(day(), "audio", 10, 10); // an earlier go today that stays used
    const goes = await repo.aiUsageCount(day(), "audio");
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    await Promise.all([jobs.cancelRecordingJob({ jobId: s.result.job.id }), jobs.recordingState(), jobs.stopRecordingJob({ jobId: s.result.job.id })]);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(goes - 1);
    expect(await repo.audioSecondsUsed(day())).toBe(0);
  });

  it("two tabs finishing at once (both at the summary step): one 'done', settled once", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    await part(job.id);
    await part(job.id);
    const used = await repo.audioSecondsUsed(day());
    const stale = new Date(Date.now() - 91_000).toISOString();
    store.recordingJobs.get(repo.userId)!.drivenAt = stale;
    const [a, b] = await Promise.all([part(job.id, A), part(job.id, B, A)]);
    const statuses = [a, b].map((r) => (r.ok ? r.result.status : "error"));
    expect(statuses.filter((s) => s === "done").length).toBe(1);
    expect(await repo.audioSecondsUsed(day())).toBe(used);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
  });
});

describe("reload mid-part and a duplicated tab (re-test)", () => {
  it("a reload mid-part carries on with the previous id, waits for the part lock and never sends the part to Groq twice", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    const groq = gatedGroq();
    // The old page's request is with Groq; the page reloads and the new page asks with its own id.
    const old = part(job.id, A);
    await vi.waitFor(() => expect(groq.calls.length).toBe(1));
    const reloaded = await part(job.id, B, A);
    expect(reloaded).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 0 } } });
    expect(groq.calls.length).toBe(1);
    groq.release();
    expect(await old).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 1 } } });
    // The new page holds the job now; the old id is "another tab".
    expect(await part(job.id, B, A)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 2 } } });
    expect(await part(job.id, A)).toMatchObject({ ok: true, result: { status: "other_tab" } });
    expect(groq.calls.length).toBe(2);
    const note = (await repo.getNote(job.noteId!))!.contentText;
    expect(note.split("⏱ 0:30").length - 1).toBe(1);
  }, 15_000);

  it("a lock left by a request that died (no finally) lapses after 330 s, then the part is written", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    store.recordingJobs.get(repo.userId)!.partLockUntil = new Date(Date.now() + 60_000).toISOString();
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 0 } } });
    store.recordingJobs.get(repo.userId)!.partLockUntil = new Date(Date.now() - 1).toISOString();
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 1 } } });
  }, 15_000);

  it("a duplicated tab (sessionStorage copied: it sends the first tab's id as previous) takes over; the part still goes to Groq once", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id, A);
    const groq = gatedGroq();
    const a = part(job.id, A);
    const b = part(job.id, B, A);
    await new Promise((r) => setTimeout(r, 50));
    groq.release();
    const res = await Promise.all([a, b]);
    expect(groq.calls.length).toBe(1);
    expect((await repo.getRecordingJob())!.partsDone).toBe(2);
    // Whoever claimed last holds it; the other is told it's on another tab on its next ask.
    const holder = (await repo.getRecordingJob())!.driver;
    expect([A, B]).toContain(holder);
    expect(res.every((r) => r.ok)).toBe(true);
  }, 15_000);
});
