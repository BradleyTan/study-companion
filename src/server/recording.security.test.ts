// Security review of "Notes from a recording" (docs/security/recording-notes.md): tests that
// proved findings RN-1 and RN-2 on commit a473e1e and guard the fixes (the server measures the
// audio's real length before sending it; one waiting recording per student).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: true, lastSignInAt: null }),
}));
const { makeRecordingNote, startRecordingUpload } = await import("./recording");
const { recordingPath } = await import("./files");
const { utcDay } = await import("./ai");
const { MODEL_BUDGET, RECORDING_MAX_SEC } = await import("@/lib/limits/ai");

const { wav } = await import("./recording.test-audio");
const WHISPER = "whisper-large-v3";

async function setup() {
  repo = demoRepo(crypto.randomUUID());
  (store.appUsage as Map<string, unknown>).clear();
  const subject = await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" });
  return subject.id;
}
const secondsCounted = (model = WHISPER) => (store.appUsage.get(`${utcDay()}|${model}`) as { tokens: number } | undefined)?.tokens ?? 0;

/** Groq's transcription endpoint answering with an audio length of `duration` seconds. */
function groqHears(duration: number) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    text: "Enzymes lower the activation energy of a reaction in the cell.",
    duration,
    segments: [{ start: 0, end: duration, text: "Enzymes lower the activation energy of a reaction in the cell.", no_speech_prob: 0.01, avg_logprob: -0.1 }],
  }), { status: 200, headers: { "content-type": "application/json" } })));
}

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "test-key");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("RN-1: the real audio length is not checked before it is sent to Groq", () => {
  it("a file much longer than 10 minutes must be refused before any listening time is spent", async () => {
    const subjectId = await setup();
    store.files.set(recordingPath(repo.userId), wav(1200)); // the browser can claim any length; the file can't
    groqHears(7200);
    const r = await makeRecordingNote({ subjectId, name: "Long" });
    expect(r).toMatchObject({ ok: true, result: { status: "too_long" } });
    // Safe behaviour: nothing was sent, so no shared listening time was used.
    // On a473e1e one request spends the whole app-wide day of whisper-large-v3 for every student,
    // and the student's go is handed back (refunded("too_long")).
    expect(secondsCounted()).toBeLessThanOrEqual(RECORDING_MAX_SEC + 15);
    expect(secondsCounted()).toBeLessThan(MODEL_BUDGET[WHISPER].tokens);
  });

  it("cancelling after the audio was sent must count the real length, not the browser's claim", async () => {
    const subjectId = await setup();
    store.files.set(recordingPath(repo.userId), wav(590));
    const ctrl = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      setTimeout(() => ctrl.abort(), 5);
    })));
    const r = await makeRecordingNote({ subjectId, name: "Cancelled" }, ctrl.signal);
    expect(r).toMatchObject({ ok: true, result: { status: "cancelled" } });
    // On a473e1e only max(10, claimedSec) = 10 seconds were counted, whatever the file really held.
    expect(secondsCounted()).toBeGreaterThanOrEqual(589);
  });
});

describe("RN-2: upload targets reserve nothing", () => {
  it("every upload target is the same one path, emptied first, so at most one 25 MB recording is stored per student", async () => {
    const subjectId = await setup();
    const size = 25 * 1024 * 1024;
    store.files.set(recordingPath(repo.userId), wav(1));
    for (let i = 0; i < 6; i++) expect((await startRecordingUpload({ subjectId, ext: "ogg", size })).ok).toBe(true);
    expect(store.files.has(recordingPath(repo.userId))).toBe(false);
    expect([...store.files.keys()].filter((k) => k.startsWith(`${repo.userId}/recordings/`))).toEqual([]);
    expect(recordingPath(repo.userId)).toBe(`${repo.userId}/recordings/current`);
  });
});
