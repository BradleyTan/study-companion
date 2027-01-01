import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

// QA for long recordings (docs/qa/recording-notes.md, "Long recordings"): quotas and refunds, the
// 24 h stale stop, waits, time marks past an hour, and the one-tab driver under concurrency. Demo
// repo; Groq is only ever a stubbed fetch, never called live.
let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: true, lastSignInAt: null }),
}));
const jobs = await import("./recording-job");
const { recordingPartPath, recordingPath } = await import("./files");
const { makeRecordingNote } = await import("./recording");
const { utcDay } = await import("./ai");
const { wav } = await import("./recording.test-audio");

const driver = "11111111-1111-4111-8111-111111111111";
const day = () => utcDay();

async function setup() {
  repo = demoRepo(crypto.randomUUID());
  return (await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" })).id;
}
const parts = (secs: number[]) => secs.map((sec) => ({ sec, size: 16000 * sec + 44 }));

async function started(subjectId: string, secs: number[], real: number[] = secs, name = "Lecture 5") {
  const s = await jobs.startRecordingJob({ subjectId, name, ext: "wav", parts: parts(secs) });
  if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
  const id = s.result.job.id;
  for (let i = 0; i < real.length; i++) {
    await jobs.recordingPartUpload({ jobId: id, index: i, size: 1000 });
    store.files.set(recordingPartPath(repo.userId, id, i), wav(real[i]));
  }
  const fin = await jobs.finishRecordingUpload({ jobId: id });
  if (!fin.ok) throw new Error(fin.error);
  return fin.job;
}
const part = (jobId: string, d = driver) => jobs.runRecordingPart({ jobId, driver: d });
async function runToEnd(jobId: string) {
  for (let i = 0; i < 40; i++) {
    const r = await part(jobId);
    if (!r.ok) throw new Error(r.error);
    if (r.result.status !== "progress") return r.result;
  }
  throw new Error("never finished");
}
const verbose = (text: string, duration: number) => new Response(JSON.stringify({ text, duration, segments: [{ start: 0, end: duration, text, no_speech_prob: 0.01, avg_logprob: -0.1 }] }), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("quotas (QA)", () => {
  it("3 recordings a day: long and short share the count; Cancel gives the go back, Stop and done keep it", async () => {
    const subjectId = await setup();
    // 1: done.
    const a = await started(subjectId, [20, 20]);
    expect(await runToEnd(a.id)).toMatchObject({ status: "done" });
    // 2: cancelled while uploading: the go comes back.
    const s = await jobs.startRecordingJob({ subjectId, name: "C", ext: "wav", parts: parts([600, 60]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    expect(await repo.aiUsageCount(day(), "audio")).toBe(2);
    await jobs.cancelRecordingJob({ jobId: s.result.job.id });
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
    // 2: stopped after one part: the go counts.
    const b = await started(subjectId, [20, 20]);
    await part(b.id);
    await jobs.stopRecordingJob({ jobId: b.id });
    expect(await repo.aiUsageCount(day(), "audio")).toBe(2);
    // 3: a short one.
    store.files.set(recordingPath(repo.userId), wav(30));
    expect(await makeRecordingNote({ subjectId, name: "Short" })).toMatchObject({ ok: true, result: { status: "made" } });
    // 4th refused, with no listening time taken.
    const used = await repo.audioSecondsUsed(day());
    expect(await jobs.startRecordingJob({ subjectId, name: "Four", ext: "wav", parts: parts([600, 60]) })).toMatchObject({ ok: true, result: { status: "limit", quota: { left: 0 } } });
    expect(await repo.audioSecondsUsed(day())).toBe(used);
  });

  it("2 hours a day: a full 2-hour job leaves no listening time for a short recording", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "Two hours", ext: "mp3", source: "file", fileName: "two.mp3", fileSize: 115_200_528, parts: parts(Array(12).fill(600)) });
    expect(s).toMatchObject({ ok: true, result: { status: "started", job: { totalSec: 7200, partCount: 12 } } });
    expect(await jobs.audioLeftSec(repo)).toBe(0);
    store.files.set(recordingPath(repo.userId), wav(30));
    expect(await makeRecordingNote({ subjectId, name: "Short" })).toMatchObject({ ok: true, result: { status: "audio_limit", leftSec: 0 } });
  });

  it("a recording that is shorter than the browser said gives the unheard time back when done (less a small slack)", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [60, 60], [30, 30]);
    expect(await repo.audioSecondsUsed(day())).toBe(120);
    expect(await runToEnd(job.id)).toMatchObject({ status: "done" });
    // 120 claimed, 60 sent to the speech model: exactly the 60 sent stay paid for (security review
    // LR-S1 charges every request sent, so the old 19 s of slack kept back is no longer needed).
    expect(await repo.audioSecondsUsed(day())).toBe(60);
  });

  it("a part that can't be written out isn't charged in listening time when the job ends (Stop)", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    store.files.delete(recordingPartPath(repo.userId, job.id, 0)); // part 1 missing
    await part(job.id);
    await jobs.stopRecordingJob({ jobId: job.id });
    expect(await repo.audioSecondsUsed(day())).toBe(0);
  });
});

describe("the note and its time marks (QA)", () => {
  it("parts past an hour get h:mm:ss marks; silence and failures are marked; the summary goes above", async () => {
    const subjectId = await setup();
    const secs = [600, 600, 600, 600, 600, 600, 30];
    const job = await started(subjectId, secs, [5, 5, 5, 5, 5, 5, 5]);
    // The browser said 10 minutes each, the audio is 5 s: nothing is refused (shorter is fine).
    expect(await runToEnd(job.id)).toMatchObject({ status: "done", summary: true });
    const blocks = (await repo.getNote(job.noteId!))!.contentText.split("\n\n");
    expect(blocks).toContain("⏱ 10:00");
    expect(blocks).toContain("⏱ 50:00");
    expect(blocks).toContain("⏱ 1:00:00");
    expect(blocks).not.toContain("⏱ 0:00");
    expect(blocks.indexOf("Summary")).toBeLessThan(blocks.indexOf("What was said"));
    expect(blocks.indexOf("Key points")).toBeLessThan(blocks.indexOf("What was said"));
    expect(blocks[0]).not.toContain("Still writing");
  });

  it("a part longer than 10 min + PART_SLACK_SEC (75 s) is refused as past the length, even if the total fits", async () => {
    const subjectId = await setup();
    // Claimed 676 s is refused by validation, so claim 600 + 600 and upload a first part of 680 s.
    const job = await started(subjectId, [600, 600], [680, 5]);
    await part(job.id);
    expect((await repo.getNote(job.noteId!))!.contentText).toContain("⏱ 0:00 (this part was past the recording's length)");
  });
});

describe("waits and the 24 h stale stop (QA)", () => {
  it("Groq busy with a tiny Retry-After still waits at least 30 s; the part is kept", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "2" } })));
    const r = await part(job.id);
    if (!r.ok || r.result.status !== "waiting") throw new Error(JSON.stringify(r));
    expect(r.result.job.waitSec).toBeGreaterThanOrEqual(29);
    expect(store.files.has(recordingPartPath(repo.userId, job.id, 0))).toBe(true);
  });

  it("waiting for tomorrow's listening time with a tab open keeps the job alive; with every tab closed it stops after 24 h", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    const row = () => store.recordingJobs.get(repo.userId)!;
    Object.assign(row(), { waitUntil: new Date(Date.now() + 5 * 3600_000).toISOString(), waitReason: "allowance", touchedAt: new Date(Date.now() - 23.9 * 3600_000).toISOString() });
    // The open tab asks: the job is touched, so it isn't stale.
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "waiting", job: { waitReason: "allowance" } } });
    expect(Date.now() - Date.parse(row().touchedAt)).toBeLessThan(5_000);
    // Then nobody comes back for a day.
    row().touchedAt = new Date(Date.now() - 24.1 * 3600_000).toISOString();
    expect((await jobs.recordingState()).job).toBeNull();
    expect((await repo.getNote(job.noteId!))!.contentText).toContain("We stopped writing this out after a day away");
    expect(store.files.has(recordingPartPath(repo.userId, job.id, 0))).toBe(false);
    // The go still counts; all unheard listening time is back.
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
    expect(await repo.audioSecondsUsed(day())).toBe(0);
  });

  it("the stale check uses touchedAt, not drivenAt: a job driven 23 h ago is still there", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30]);
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 23 * 3600_000).toISOString();
    expect((await jobs.recordingState()).job).toMatchObject({ id: job.id, staleInSec: expect.any(Number) });
    const v = (await jobs.recordingState()).job!;
    expect(v.staleInSec).toBeGreaterThan(3500);
    expect(v.staleInSec).toBeLessThanOrEqual(3600);
  });

  it("finding LR-7: an upload left open (dialog closed from the upload error) blocks a new long recording for 10 minutes with a 0-of-N message", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "Abandoned", ext: "wav", parts: parts([600, 600]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    // The dialog's state says no job (uploading jobs are hidden from it)...
    expect((await jobs.recordingState()).job).toBeNull();
    // ...but Make notes on another recording is refused as "already writing out (Abandoned, 0 of 2)".
    expect(await jobs.startRecordingJob({ subjectId, name: "New", ext: "wav", parts: parts([600, 60]) })).toMatchObject({ ok: true, result: { status: "job_running", job: { name: "Abandoned", partsDone: 0, partCount: 2, status: "uploading" } } });
  });
});

describe("one tab at a time (QA)", () => {
  it("a second tab with another id waits; once the first has been quiet for 90 s it may take over", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id, driver);
    const other = "33333333-3333-4333-8333-333333333333";
    expect(await part(job.id, other)).toMatchObject({ ok: true, result: { status: "other_tab" } });
    store.recordingJobs.get(repo.userId)!.drivenAt = new Date(Date.now() - 91_000).toISOString();
    expect(await part(job.id, other)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 2 } } });
    expect(await part(job.id, driver)).toMatchObject({ ok: true, result: { status: "other_tab" } });
  });

  // Finding LR-3: "Duplicate tab" (and window.open) copies sessionStorage, so both tabs carry the
  // same driver id and the same job id, and both drive. The server's claim accepts the same id, so two
  // requests for one part can be in flight together and both send the audio to Groq.
  it("finding LR-3: two requests with the same driver id at once send the same part to Groq only once", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const transcribeCalls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/audio/transcriptions")) {
        transcribeCalls.push(String(url));
        await gate;
        return verbose("An enzyme is a protein that speeds up a reaction in the cell.", 30);
      }
      return new Response("{}", { status: 500 });
    }));
    const a = part(job.id);
    const b = part(job.id);
    await new Promise((r) => setTimeout(r, 50));
    release();
    await Promise.all([a, b]);
    expect(transcribeCalls.length).toBe(1);
  });

  it("the same part is appended to the note once even when two requests race", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    await Promise.all([part(job.id), part(job.id)]);
    const text = (await repo.getNote(job.noteId!))!.contentText;
    expect(text.split("⏱ 0:30").length - 1).toBeLessThanOrEqual(1);
    expect((await repo.getRecordingJob())!.partsDone).toBe(1);
  });
});

describe("clean-up races (QA, from the /code-review pass)", () => {
  // Finding LR-4: the app layout and the page both call loadRecordingJob for one navigation, at the
  // same time. A stale upload is then cancelled twice: the go is given back twice.
  it("finding LR-4: two page loads at once cancel a stale upload only once (one go back, not two)", async () => {
    const subjectId = await setup();
    // An earlier recording today, kept.
    const a = await started(subjectId, [20]);
    expect(await runToEnd(a.id)).toMatchObject({ status: "done" });
    const s = await jobs.startRecordingJob({ subjectId, name: "Left behind", ext: "wav", parts: parts([600, 60]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    expect(await repo.aiUsageCount(day(), "audio")).toBe(2);
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    await Promise.all([jobs.recordingState(), jobs.recordingState()]);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
  });
});
