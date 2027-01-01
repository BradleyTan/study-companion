import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

// Security review of long recordings (docs/security/recording-notes.md, "Long recordings (up to 2
// hours)"). These tests assert the SAFE behaviour, so they fail on c97a66c and must pass once
// LR-S1, LR-S2 and LR-S3 are fixed. Demo repo; Groq is a stubbed fetch, nothing is called live.
let repo: Repo;
let demoUser = true;
const signed: string[] = [];
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: demoUser, lastSignInAt: null }),
}));
// Storage stand-in for a signed-in (non-demo) student: targets are counted, files live in the demo store.
vi.mock("./files", async (orig) => {
  const real = await orig<typeof import("./files")>();
  return {
    ...real,
    createSignedUpload: async (_user: unknown, path: string) => { signed.push(path); return { path, token: `t-${signed.length}` }; },
    readFile: async (_user: unknown, path: string) => store.files.get(path) ?? null,
    removeFiles: async (_user: unknown, paths: string[]) => { for (const p of paths) store.files.delete(p); },
    // What Storage's listing would say for the job's folder (re-review of LR-S3: the real size check).
    recordingPartSizes: async (user: { id: string }, jobId: string) => {
      const folder = `${user.id}/recordings/${jobId}/`;
      const sizes = new Map<number, number>();
      for (const [path, bytes] of store.files) {
        const m = path.startsWith(folder) ? /^part-(\d{2})$/.exec(path.slice(folder.length)) : null;
        if (m && bytes.byteLength > 0) sizes.set(Number(m[1]), bytes.byteLength);
      }
      return sizes;
    },
  };
});
const jobs = await import("./recording-job");
const { recordingPartPath } = await import("./files");
const { utcDay } = await import("./ai");
const { wav } = await import("./recording.test-audio");
const { PART_TRIES } = await import("@/lib/limits/ai");

const driver = "11111111-1111-4111-8111-111111111111";
const day = () => utcDay();
const parts = (secs: number[]) => secs.map((sec) => ({ sec, size: 16000 * sec + 44 }));
const speech = "An enzyme is a protein that speeds up a reaction in the cell, and it is not used up.";

async function setup() {
  repo = demoRepo(crypto.randomUUID());
  return (await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" })).id;
}

async function started(subjectId: string, secs: number[]) {
  const s = await jobs.startRecordingJob({ subjectId, name: "Lecture 5", ext: "wav", parts: parts(secs) });
  if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
  const id = s.result.job.id;
  for (let i = 0; i < secs.length; i++) {
    const up = await jobs.recordingPartUpload({ jobId: id, index: i, size: 1000 });
    if (!up.ok) throw new Error(up.error);
    store.files.set(recordingPartPath(repo.userId, id, i), wav(secs[i]));
  }
  const fin = await jobs.finishRecordingUpload({ jobId: id });
  if (!fin.ok) throw new Error(fin.error);
  return fin.job;
}

/** One request for the next part whose Groq call is cancelled by the tab once it's been sent. */
function cancelledPart(jobId: string, when: (url: string) => boolean, calls: string[]) {
  const ctrl = new AbortController();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(String(url));
    if (when(String(url))) { ctrl.abort(); throw new DOMException("aborted", "AbortError"); }
    if (String(url).includes("/audio/transcriptions")) {
      return new Response(JSON.stringify({ text: speech, duration: 30, segments: [{ start: 0, end: 30, text: speech, no_speech_prob: 0.01, avg_logprob: -0.1 }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 500 });
  }));
  return jobs.runRecordingPart({ jobId, driver }, ctrl.signal);
}

beforeEach(() => {
  demoUser = true;
  signed.length = 0;
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("LR-S1: cancelled speech requests are paid for from the student's own listening time", () => {
  it("the app-wide Whisper seconds a job spends never exceed the listening time the student is charged", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    const calls: string[] = [];
    // Every speech request is cancelled after it's sent: 3 tries a part, then the part is marked.
    for (let i = 0; i < 2 * PART_TRIES; i++) await cancelledPart(job.id, (u) => u.includes("/audio/transcriptions"), calls);
    // The summary step (nothing was heard, so it just finishes).
    await cancelledPart(job.id, () => false, calls);
    const sent = calls.filter((u) => u.includes("/audio/transcriptions")).length;
    // Each cancelled request counts its measured 30 s against the app's shared Whisper day (transcribe.ts).
    const appSeconds = sent * 30;
    const charged = await repo.audioSecondsUsed(day());
    // Today: 6 requests = 180 app seconds, and the student is charged 19 s. A student can do this
    // with 12 ten-minute parts for 21,600 s, more than both Whisper models' 13,200 s a day.
    expect(appSeconds).toBeLessThanOrEqual(charged + 15 + 2 * 2);
  });

  it("Stop while a part is with Groq doesn't give that part's listening time back", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30, 30]);
    let stop: Promise<unknown> | null = null;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/audio/transcriptions")) {
        // The student presses Stop while Groq is listening to part 1.
        stop = jobs.stopRecordingJob({ jobId: job.id });
        await stop;
        return new Response(JSON.stringify({ text: speech, duration: 30, segments: [{ start: 0, end: 30, text: speech, no_speech_prob: 0.01, avg_logprob: -0.1 }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 500 });
    }));
    await jobs.runRecordingPart({ jobId: job.id, driver });
    expect(stop).not.toBeNull();
    // 30 s were sent to Groq; today all 60 s are given back.
    expect(await repo.audioSecondsUsed(day())).toBeGreaterThanOrEqual(30);
  });
});

describe("LR-S2: the final summary can't be asked for without limit", () => {
  it("cancelling the summary request again and again stops after a few tries", async () => {
    const subjectId = await setup();
    const job = await started(subjectId, [30]);
    const calls: string[] = [];
    // The part is heard; its window summary (chat) is cancelled.
    await cancelledPart(job.id, (u) => u.includes("/chat/completions"), calls);
    calls.length = 0;
    // The tab keeps asking and cancelling the final gpt-oss-120b summary.
    for (let i = 0; i < 12; i++) await cancelledPart(job.id, (u) => u.includes("/chat/completions"), calls);
    const summaries = calls.filter((u) => u.includes("/chat/completions")).length;
    // Today: 12 requests, each one of the app's 90 gpt-oss-120b requests a day (then Cloudflare's).
    expect(summaries).toBeLessThanOrEqual(PART_TRIES);
  });
});

describe("LR-S3: upload targets can't park more than the job's cap in Storage", () => {
  it("a recording made here gets the next part's target only after the one before is in Storage", async () => {
    demoUser = false;
    const subjectId = await setup();
    // Claimed as 16 small parts (well under the 64 MB cap), but each target accepts up to 25 MB.
    const s = await jobs.startRecordingJob({ subjectId, name: "Lecture", ext: "webm", parts: Array.from({ length: 16 }, () => ({ sec: 450, size: 1_000_000 })) });
    if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
    let granted = 0;
    for (let i = 0; i < 16; i++) if ((await jobs.recordingPartUpload({ jobId: s.result.job.id, index: i, size: 1_000_000 })).ok) granted++;
    // Today: 16 targets at once = up to 400 MB for one student, whatever sizes were claimed.
    expect(granted).toBeLessThanOrEqual(2);
  });

  it("Cancel and start again can't collect more targets than one job's worth in a day", async () => {
    demoUser = false;
    const subjectId = await setup();
    for (let round = 0; round < 5; round++) {
      const s = await jobs.startRecordingJob({ subjectId, name: "Lecture", ext: "webm", parts: Array.from({ length: 16 }, () => ({ sec: 450, size: 1_000_000 })) });
      if (!s.ok || s.result.status !== "started") break;
      for (let i = 0; i < 16; i++) await jobs.recordingPartUpload({ jobId: s.result.job.id, index: i, size: 1_000_000 });
      await jobs.cancelRecordingJob({ jobId: s.result.job.id });
    }
    // Signed upload tokens live 2 hours and can't be revoked; Cancel gives the go back. Today: 80
    // targets (5 tries x 16), i.e. up to 2 GB, twice the free plan's whole Storage.
    expect(signed.length * 25).toBeLessThanOrEqual(128);
  });
});

describe("LR-S3 re-review: the server checks what was really uploaded", () => {
  it("a part far bigger than claimed stops the job before another target is handed out, and its audio is deleted", async () => {
    demoUser = false;
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "Lecture", ext: "webm", parts: Array.from({ length: 16 }, () => ({ sec: 450, size: 1_000_000 })) });
    if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
    const id = s.result.job.id;
    expect((await jobs.recordingPartUpload({ jobId: id, index: 0, size: 1_000_000 })).ok).toBe(true);
    // The student uploads 20 MB with a target for a part that claimed 1 MB.
    store.files.set(recordingPartPath(repo.userId, id, 0), new Uint8Array(20 * 1024 * 1024));
    const next = await jobs.recordingPartUpload({ jobId: id, index: 1, size: 1_000_000 });
    expect(next.ok).toBe(false);
    expect(await repo.getRecordingJob()).toBeNull();
    expect(store.files.has(recordingPartPath(repo.userId, id, 0))).toBe(false);
    expect(signed.length).toBe(1);
  });

  it("the browser's word that a part uploaded isn't enough", async () => {
    demoUser = false;
    const subjectId = await setup();
    const s = await jobs.startRecordingJob({ subjectId, name: "Lecture", ext: "webm", parts: [{ sec: 450, size: 1_000_000 }, { sec: 450, size: 1_000_000 }] });
    if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
    await jobs.recordingPartUpload({ jobId: s.result.job.id, index: 0, size: 1_000_000 });
    expect((await jobs.recordingPartUploaded({ jobId: s.result.job.id, index: 0 })).ok).toBe(false);
    expect((await jobs.finishRecordingUpload({ jobId: s.result.job.id })).ok).toBe(false);
  });
});
