import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

// Long recordings (recording-notes.md section 6), on the demo repo. No AI key: the local transcript
// and summaries stand in. Groq answers are played with a stubbed fetch; nothing calls Groq live.
let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: true, lastSignInAt: null }),
}));
const jobs = await import("./recording-job");
const { recordingPartPath } = await import("./files");
const { makeRecordingNote } = await import("./recording");
const { recordingPath } = await import("./files");
const { utcDay } = await import("./ai");
const { wav } = await import("./recording.test-audio");

const driver = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

async function setup() {
  repo = demoRepo(crypto.randomUUID());
  return (await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" })).id;
}
const parts = (secs: number[]) => secs.map((sec) => ({ sec, size: 16000 * sec + 44 }));

/** Starts a job, "uploads" its parts (WAVs of the given real lengths) and finishes the upload. */
async function started(subjectId: string, secs: number[], real: number[] = secs) {
  const s = await jobs.startRecordingJob({ subjectId, name: "Lecture 5", ext: "wav", parts: parts(secs) });
  if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
  const id = s.result.job.id;
  for (let i = 0; i < real.length; i++) {
    const up = await jobs.recordingPartUpload({ jobId: id, index: i, size: 1000 });
    expect(up).toMatchObject({ ok: true, upload: { mode: "demo" } });
    store.files.set(recordingPartPath(repo.userId, id, i), wav(real[i]));
  }
  const fin = await jobs.finishRecordingUpload({ jobId: id });
  if (!fin.ok) throw new Error(fin.error);
  return fin.job;
}
const part = (jobId: string, d = driver) => jobs.runRecordingPart({ jobId, driver: d });
const day = () => utcDay();
const hasPart = (jobId: string, i: number) => store.files.has(recordingPartPath(repo.userId, jobId, i));

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("starting a long recording", () => {
  it("reserves one go and the whole length in listening time on the day it starts", async () => {
    const subjectId = await setup();
    const r = await jobs.startRecordingJob({ subjectId, name: "Lecture 5", ext: "wav", parts: parts([600, 600, 300]) });
    if (!r.ok || r.result.status !== "started") throw new Error(JSON.stringify(r));
    expect(r.result.job).toMatchObject({ partCount: 3, partsDone: 0, totalSec: 1500, status: "uploading" });
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
    expect(await repo.audioSecondsUsed(day())).toBe(1500);
  });

  it("one at a time: a second start is told which one is running", async () => {
    const subjectId = await setup();
    await started(subjectId, [30, 30]);
    const r = await jobs.startRecordingJob({ subjectId, name: "Another", ext: "wav", parts: parts([600, 600]) });
    expect(r).toMatchObject({ ok: true, result: { status: "job_running", job: { name: "Lecture 5", partCount: 2 } } });
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
  });

  it("refuses more than today's listening time, over 2 hours, too many parts and bad input", async () => {
    const subjectId = await setup();
    await repo.reserveAudioSeconds(day(), 5000, 7200);
    const r = await jobs.startRecordingJob({ subjectId, name: "Long", ext: "mp3", parts: parts([600, 600, 600, 600]) });
    expect(r).toMatchObject({ ok: true, result: { status: "audio_limit", leftSec: 2200 } });
    expect(await repo.aiUsageCount(day(), "audio")).toBe(0);
    await repo.refundAudioSeconds(day(), 5000);
    expect((await jobs.startRecordingJob({ subjectId, name: "Huge", ext: "mp3", parts: parts(Array(13).fill(600)) }))).toMatchObject({ ok: true, result: { status: "too_long" } });
    expect((await jobs.startRecordingJob({ subjectId, name: "x", ext: "mp3", parts: parts(Array(17).fill(60)) })).ok).toBe(false);
    expect((await jobs.startRecordingJob({ subjectId, name: "x", ext: "exe", parts: parts([600]) })).ok).toBe(false);
    expect((await jobs.startRecordingJob({ subjectId, name: "x", ext: "mp3", parts: [{ sec: 8000, size: 10 }] })).ok).toBe(false);
    expect(await jobs.startRecordingJob({ subjectId: crypto.randomUUID(), name: "x", ext: "mp3", parts: parts([600]) })).toEqual({ ok: false, error: "Subject not found." });
  });

  it("refuses when today's 3 recordings are used", async () => {
    const subjectId = await setup();
    for (let i = 0; i < 3; i++) await repo.reserveAi(day(), "audio", 3, 9);
    expect(await jobs.startRecordingJob({ subjectId, name: "x", ext: "mp3", parts: parts([600, 60]) })).toMatchObject({ ok: true, result: { status: "limit" } });
    expect(await repo.audioSecondsUsed(day())).toBe(0);
  });

  it("cancel while uploading deletes the parts and gives the go and the listening time back", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "L", ext: "wav", parts: parts([600, 300]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    store.files.set(recordingPartPath(repo.userId, s.result.job.id, 0), wav(5));
    expect(await jobs.cancelRecordingJob({ jobId: s.result.job.id })).toEqual({ ok: true });
    expect(hasPart(s.result.job.id, 0)).toBe(false);
    expect(await repo.getRecordingJob()).toBeNull();
    expect(await repo.aiUsageCount(day(), "audio")).toBe(0);
    expect(await repo.audioSecondsUsed(day())).toBe(0);
  });

  it("an upload left behind for 30 minutes is cancelled the next time the student comes back", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "L", ext: "wav", parts: parts([600, 300]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 31 * 60_000).toISOString();
    expect((await jobs.recordingState()).job).toBeNull();
    expect(await repo.aiUsageCount(day(), "audio")).toBe(0);
  });
});

describe("writing out part by part", () => {
  it("fills the note in part by part, deletes each part once written, then adds the summary", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 20]);
    expect(job.noteId).toBeTruthy();
    let note = (await repo.getNote(job.noteId!))!;
    expect(note.title).toBe("Recording: Lecture 5");
    expect(note.contentText).toContain("Still writing: 0 of 3 parts.");
    expect(await jobs.noteBeingWritten(repo, note.id)).toBe(true);

    let r = await part(job.id);
    expect(r).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 1, leftSec: 50 } } });
    expect(hasPart(job.id, 0)).toBe(false);
    expect(hasPart(job.id, 1)).toBe(true);
    note = (await repo.getNote(job.noteId!))!;
    expect(note.contentText).toContain("Still writing: 1 of 3 parts.");
    expect(note.contentText).toContain("An enzyme is a protein");
    // Other features can use the words so far.
    expect((await repo.listChunks({ noteId: note.id })).length).toBeGreaterThan(0);

    r = await part(job.id);
    expect(r).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 2 } } });
    // After two parts (~20 minutes) a short summary was kept and the window emptied.
    expect((await repo.getRecordingJob())!.summaries.length).toBeGreaterThan(0);
    expect((await repo.getRecordingJob())!.windowText).toBe("");
    r = await part(job.id);
    expect(r).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 3, status: "summary" } } });
    r = await part(job.id);
    if (!r.ok || r.result.status !== "done") throw new Error(JSON.stringify(r));
    expect(r.result).toMatchObject({ noteId: note.id, title: "Lecture 5", summary: true, quota: { used: 1 } });
    expect(await repo.getRecordingJob()).toBeNull();
    note = (await repo.getNote(job.noteId!))!;
    const blocks = note.contentText.split("\n\n");
    expect(blocks[0]).toMatch(/formulas\.$/);
    expect(blocks.indexOf("Summary")).toBeLessThan(blocks.indexOf("What was said"));
    expect(blocks).toContain("⏱ 0:30");
    expect(blocks).toContain("⏱ 1:00");
    expect(await jobs.noteBeingWritten(repo, note.id)).toBe(false);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
    // Listening time: what was heard (80 s) stays used.
    expect(await repo.audioSecondsUsed(day())).toBeGreaterThanOrEqual(80);
    expect([...store.files.keys()].some((k) => k.includes(job.id))).toBe(false);
  });

  it("one tab at a time: another tab gets 'other_tab' while the first keeps asking", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    await part(job.id, driver);
    expect(await part(job.id, other)).toMatchObject({ ok: true, result: { status: "other_tab", job: { driver } } });
    // The first tab goes quiet for 90 s: the other one may take over (Continue).
    store.recordingJobs.get(repo.userId)!.drivenAt = new Date(Date.now() - 91_000).toISOString();
    expect(await part(job.id, other)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 2 } } });
  });

  it("a part past the recording's length is refused, deleted and marked", async () => {
    const subjectId = await setup();
    // The browser said 30 + 30 s; the second part is swapped for 120 s once the upload was checked.
    const job = await started(subjectId, [30, 30]);
    store.files.set(recordingPartPath(repo.userId, job.id, 1), wav(120));
    await part(job.id);
    await part(job.id);
    expect(hasPart(job.id, 1)).toBe(false);
    expect((await repo.getNote(job.noteId!))!.contentText).toContain("⏱ 0:30 (this part was past the recording's length)");
  });

  it("a missing part gets 3 tries (QA LR-13), an unreadable one is marked at once, and the job carries on", async () => {
    const subjectId = await setup();
    // All three were uploaded and checked; then part 2 went missing and part 3 turned unreadable.
    const job = await started(subjectId, [30, 30, 30]);
    store.files.delete(recordingPartPath(repo.userId, job.id, 1));
    store.files.set(recordingPartPath(repo.userId, job.id, 2), new TextEncoder().encode("not audio at all, just text"));
    await part(job.id);
    await part(job.id);
    await part(job.id);
    expect((await repo.getRecordingJob())!.partsDone).toBe(1);
    await part(job.id);
    await part(job.id);
    const text = (await repo.getNote(job.noteId!))!.contentText;
    expect(text).toContain("⏱ 0:30 (we couldn't write out this part)");
    expect(text).toContain("⏱ 1:00 (we couldn't write out this part)");
    expect(hasPart(job.id, 2)).toBe(false);
  });

  it("Groq busy: the part waits (kept, nothing heard), and asking again early just waits", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await part(job.id);
    if (!r.ok || r.result.status !== "waiting") throw new Error(JSON.stringify(r));
    expect(r.result.job.waitReason).toBe("busy");
    expect(r.result.job.waitSec).toBeGreaterThan(100);
    expect(hasPart(job.id, 0)).toBe(true);
    const calls = fetchMock.mock.calls.length;
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "waiting" } });
    expect(fetchMock.mock.calls.length).toBe(calls);
    // Only the Groq speech endpoint was asked.
    for (const c of fetchMock.mock.calls as unknown as [string][]) expect(String(c[0])).toContain("api.groq.com");
  });

  it("a part that fails 3 times is marked and the job carries on", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    await part(job.id);
    await part(job.id);
    expect(hasPart(job.id, 0)).toBe(true);
    const r = await part(job.id);
    expect(r).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 1 } } });
    expect(hasPart(job.id, 0)).toBe(false);
    expect((await repo.getNote(job.noteId!))!.contentText).toContain("⏱ 0:00 (we couldn't write out this part)");
  });

  it("Stop keeps what's written, deletes the rest, gives unheard listening time back and keeps the go", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id);
    expect(await jobs.stopRecordingJob({ jobId: job.id })).toEqual({ ok: true });
    expect(hasPart(job.id, 1) || hasPart(job.id, 2)).toBe(false);
    expect(await repo.getRecordingJob()).toBeNull();
    const note = (await repo.getNote(job.noteId!))!;
    expect(note.contentText.split("\n\n")[0]).toMatch(/We stopped after 0:30 of 1:30, so there's no summary\.$/);
    expect(note.contentText).not.toContain("Summary");
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
    expect(await repo.audioSecondsUsed(day())).toBe(30);
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "gone" } });
  });

  it("a job untouched for a day is stopped with the spec's line", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id);
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 25 * 3600_000).toISOString();
    expect((await jobs.recordingState()).job).toBeNull();
    expect((await repo.getNote(job.noteId!))!.contentText).toContain("We stopped writing this out after a day away, and deleted the rest of the recording. 1 of 3 parts were written out.");
    expect(hasPart(job.id, 1)).toBe(false);
  });

  it("the daily clean-up stops stale jobs with the secret key's remover", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 25 * 3600_000).toISOString();
    const removed: string[] = [];
    const n = await jobs.sweepStaleRecordingJobs(async () => [{ userId: repo.userId }], () => repo, async (p) => { removed.push(...p); });
    expect(n).toBe(1);
    expect(removed).toEqual([recordingPartPath(repo.userId, job.id, 0), recordingPartPath(repo.userId, job.id, 1)]);
    expect(await repo.getRecordingJob()).toBeNull();
  });

  it("the note's text can't be edited while it's written out", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30]);
    expect(await jobs.noteBeingWritten(repo, job.noteId!)).toBe(true);
    expect(await jobs.noteBeingWritten(repo, crypto.randomUUID())).toBe(false);
  });

  it("the note deleted mid-way stops the job and deletes the parts", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    await repo.deleteNote(job.noteId!);
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "stopped" } });
    expect(hasPart(job.id, 0)).toBe(false);
    expect(await repo.getRecordingJob()).toBeNull();
  });

  it("refuses a bad driver id and another student's job id", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30]);
    expect((await jobs.runRecordingPart({ jobId: job.id, driver: "not-a-uuid" })).ok).toBe(false);
    expect(await part(crypto.randomUUID())).toMatchObject({ ok: true, result: { status: "gone" } });
  });
});

describe("short recordings and the daily listening time", () => {
  it("a short recording uses its measured length, and is refused past today's 2 hours (no go used)", async () => {
    const subjectId = await setup();
    store.files.set(recordingPath(repo.userId), wav(90));
    const r = await makeRecordingNote({ subjectId, name: "One" });
    expect(r).toMatchObject({ ok: true, result: { status: "made" } });
    expect(await repo.audioSecondsUsed(day())).toBe(90);
    await repo.reserveAudioSeconds(day(), 7050, 7200);
    store.files.set(recordingPath(repo.userId), wav(90));
    const refused = await makeRecordingNote({ subjectId, name: "Two" });
    expect(refused).toMatchObject({ ok: true, result: { status: "audio_limit", leftSec: 60, quota: { used: 1 } } });
  });
});

describe("fixes after QA (LR-1, LR-3, LR-7, LR-11, LR-12, LR-13)", () => {
  /** An uploaded file: the first two parts go up, then writing out starts. */
  async function fileJob(subjectId: string, secs: number[]) {
    const s = await jobs.startRecordingJob({ subjectId, name: "File", ext: "wav", source: "file", fileName: "lecture.wav", fileSize: 12_345_678, parts: parts(secs) });
    if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
    const id = s.result.job.id;
    return { id, upload: async (i: number, sec: number) => {
      const up = await jobs.recordingPartUpload({ jobId: id, index: i, size: 1000 });
      if (!up.ok) return up;
      store.files.set(recordingPartPath(repo.userId, id, i), wav(sec));
      return jobs.recordingPartUploaded({ jobId: id, index: i });
    } };
  }

  it("LR-11: a file's parts go up just in time, at most 2 waiting in Storage", async () => {
    const subjectId = await setup();
    const { id, upload } = await fileJob(subjectId, [30, 30, 30, 30]);
    expect(await upload(0, 30)).toMatchObject({ ok: true, partsUploaded: 1 });
    expect(await jobs.finishRecordingUpload({ jobId: id })).toMatchObject({ ok: false });
    expect(await upload(1, 30)).toMatchObject({ ok: true, partsUploaded: 2 });
    // A third part would make 3 waiting.
    expect(await upload(2, 30)).toMatchObject({ ok: false });
    const fin = await jobs.finishRecordingUpload({ jobId: id });
    expect(fin).toMatchObject({ ok: true, job: { source: "file", partsUploaded: 2, fileName: "lecture.wav", fileSize: 12_345_678 } });
    expect(await part(id)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 1 } } });
    expect(await part(id)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 2 } } });
    // Part 3 isn't there yet: the tab with the file is asked for it.
    expect(await part(id)).toMatchObject({ ok: true, result: { status: "need_part", index: 2 } });
    expect(await upload(2, 30)).toMatchObject({ ok: true });
    expect(await upload(3, 30)).toMatchObject({ ok: true });
    expect(await upload(0, 30)).toMatchObject({ ok: false });
    expect(await part(id)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 3 } } });
  });

  it("LR-11: a recording made here is capped at JOB_MAX_BYTES in Storage; a file isn't", async () => {
    const subjectId = await setup();
    const big = Array(12).fill(0).map(() => ({ sec: 600, size: 9_000_000 }));
    expect(await jobs.startRecordingJob({ subjectId, name: "R", ext: "webm", parts: big })).toMatchObject({ ok: true, result: { status: "too_long" } });
    expect(await jobs.startRecordingJob({ subjectId, name: "F", ext: "mp3", source: "file", fileName: "f.mp3", fileSize: 108_000_000, parts: big })).toMatchObject({ ok: true, result: { status: "started" } });
  });

  it("LR-13: a file part missing from Storage is asked for again, not marked as failed", async () => {
    const subjectId = await setup();
    const { id, upload } = await fileJob(subjectId, [30, 30]);
    await upload(0, 30);
    await upload(1, 30);
    await jobs.finishRecordingUpload({ jobId: id });
    store.files.delete(recordingPartPath(repo.userId, id, 0));
    expect(await part(id)).toMatchObject({ ok: true, result: { status: "need_part", index: 0, job: { partsUploaded: 0 } } });
    await upload(0, 30);
    expect(await part(id)).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 1 } } });
    expect((await repo.getNote((await repo.getRecordingJob())!.noteId!))!.contentText).not.toContain("couldn't write out");
  });

  it("LR-1: a part claimed longer than a part may be is capped, not refused; the server measures it", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "Slept", ext: "webm", parts: [{ sec: 1500, size: 50_000 }, { sec: 30, size: 5000 }] });
    expect(s).toMatchObject({ ok: true, result: { status: "started", job: { partSecs: [675, 30], totalSec: 705 } } });
  });

  it("LR-7: a new long recording replaces an upload nobody carried on with; a fresh one still blocks", async () => {
    const subjectId = await setup();
    const a = await jobs.startRecordingJob({ subjectId, name: "First", ext: "wav", parts: parts([600, 60]) });
    if (!a.ok || a.result.status !== "started") throw new Error();
    expect(await jobs.startRecordingJob({ subjectId, name: "Second", ext: "wav", parts: parts([600, 60]) })).toMatchObject({ ok: true, result: { status: "job_running" } });
    store.recordingJobs.get(repo.userId)!.touchedAt = new Date(Date.now() - 3 * 60_000).toISOString();
    expect(await jobs.startRecordingJob({ subjectId, name: "Second", ext: "wav", parts: parts([600, 60]) })).toMatchObject({ ok: true, result: { status: "started", job: { name: "Second" } } });
    // The replaced upload's go went back: one go in use.
    expect(await repo.aiUsageCount(day(), "audio")).toBe(1);
  });

  it("LR-3: a reload carries on with a new page id via `previous`; another tab's id still waits", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id, driver);
    const reloaded = "44444444-4444-4444-8444-444444444444";
    expect(await jobs.runRecordingPart({ jobId: job.id, driver: reloaded })).toMatchObject({ ok: true, result: { status: "other_tab" } });
    expect(await jobs.runRecordingPart({ jobId: job.id, driver: reloaded, previous: driver })).toMatchObject({ ok: true, result: { status: "progress", job: { partsDone: 2 } } });
    expect(await part(job.id, driver)).toMatchObject({ ok: true, result: { status: "other_tab" } });
  });

  it("LR-4: Stop twice at once refunds once", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id);
    const before = await repo.audioSecondsUsed(day());
    await Promise.all([jobs.stopRecordingJob({ jobId: job.id }), jobs.stopRecordingJob({ jobId: job.id })]);
    expect(before - (await repo.audioSecondsUsed(day()))).toBe(60);
  });

  it("LR-12: a window summary that can't be made keeps its words for the next window", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30, 30]);
    // Groq hears the parts, but the summary model fails (500, and no Cloudflare fallback is set up).
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/audio/transcriptions")) {
        const text = "An enzyme is a protein that speeds up a reaction in the cell.";
        return new Response(JSON.stringify({ text, duration: 30, segments: [{ start: 0, end: 30, text, no_speech_prob: 0.01, avg_logprob: -0.1 }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 500 });
    }));
    await part(job.id);
    await part(job.id);
    const j = (await repo.getRecordingJob())!;
    expect(j.partsDone).toBe(2);
    expect(j.summaries).toEqual([]);
    expect(j.windowText).toContain("An enzyme is a protein");
  });
});

describe("fixes after the security review (LR-S1, LR-S3)", () => {
  it("LR-S1: a try past what the recording reserved is paid from today's listening time, and never given back", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30]);
    // Earlier tries were cancelled after they were sent: 60 s already spent of 30 + 17 reserved.
    store.recordingJobs.get(repo.userId)!.spentSec = 60;
    await part(job.id);
    expect(await part(job.id)).toMatchObject({ ok: true, result: { status: "done" } });
    // 30 reserved at the start + 30 for this try; nothing given back (90 s sent in all, 30 of it slack).
    expect(await repo.audioSecondsUsed(day())).toBe(60);
  });

  it("LR-S1: when today's listening time can't pay for another try, the part is marked without being sent", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30]);
    store.recordingJobs.get(repo.userId)!.spentSec = 60;
    expect(await repo.reserveAudioSeconds(day(), 7200 - 30, 7200)).toBe(true);
    await part(job.id);
    expect((await repo.getNote(job.noteId!))!.contentText).toContain("(we couldn't write out this part)");
    expect(hasPart(job.id, 0)).toBe(false);
  });

  it("LR-S1: Stop gives back only what was never sent", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30, 30]);
    await part(job.id);
    expect(await jobs.stopRecordingJob({ jobId: job.id })).toEqual({ ok: true });
    expect(await repo.audioSecondsUsed(day())).toBe(30);
  });

  it("LR-S3: parts go up in order, and a target for a part already checked says it's done", async () => {
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "L", ext: "wav", parts: parts([30, 30]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    const id = s.result.job.id;
    expect(await jobs.recordingPartUpload({ jobId: id, index: 1, size: 1000 })).toMatchObject({ ok: false });
    expect(await jobs.recordingPartUpload({ jobId: id, index: 0, size: 1000 })).toMatchObject({ ok: true, upload: { mode: "demo" } });
    expect(await jobs.recordingPartUploaded({ jobId: id, index: 0 })).toMatchObject({ ok: false });
    store.files.set(recordingPartPath(repo.userId, id, 0), wav(30));
    expect(await jobs.recordingPartUploaded({ jobId: id, index: 0 })).toEqual({ ok: true, partsUploaded: 1 });
    expect(await jobs.recordingPartUpload({ jobId: id, index: 0, size: 1000 })).toEqual({ ok: true, upload: { mode: "done" } });
    expect(await jobs.finishRecordingUpload({ jobId: id })).toMatchObject({ ok: false });
  });

  it("LR-S3: a part bigger than the recording said stops the upload, deletes it and gives the go back", async () => {
    const subjectId = await setup();
    const goes = await repo.aiUsageCount(day(), "audio");
    const s = await jobs.startRecordingJob({ subjectId, name: "L", ext: "wav", parts: parts([30, 30]) });
    if (!s.ok || s.result.status !== "started") throw new Error();
    const id = s.result.job.id;
    await jobs.recordingPartUpload({ jobId: id, index: 0, size: 1000 });
    store.files.set(recordingPartPath(repo.userId, id, 0), wav(300));
    expect(await jobs.recordingPartUpload({ jobId: id, index: 1, size: 1000 })).toMatchObject({ ok: false, error: expect.stringContaining("bigger than it said") });
    expect(await repo.getRecordingJob()).toBeNull();
    expect(hasPart(id, 0)).toBe(false);
    expect(await repo.aiUsageCount(day(), "audio")).toBe(goes);
    expect(await repo.audioSecondsUsed(day())).toBe(0);
  });

  it("LR-S3: targets are logged apart from source uploads", async () => {
    await setup();
    const since = new Date(Date.now() - 60_000).toISOString();
    expect(await repo.logRecordingTarget(since)).toBe(1);
    expect(await repo.logRecordingTarget(since)).toBe(2);
    expect((await repo.uploadStats(since)).countSince).toBe(0);
  });
});
