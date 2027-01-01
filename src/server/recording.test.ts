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

const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, ...new Array(60).fill(7)]);

async function setup() {
  repo = demoRepo(crypto.randomUUID());
  const subject = await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" });
  return subject.id;
}
function put(uploadId: string, bytes: Uint8Array = OGG, ext = "ogg") {
  store.files.set(recordingPath(repo.userId, uploadId, ext), bytes);
}
const input = (subjectId: string, uploadId: string, extra: Record<string, unknown> = {}) => ({ subjectId, uploadId, ext: "ogg", name: "Enzymes", durationSec: 90, ...extra });
const used = () => repo.aiUsageCount(utcDay(), "audio");
const hasFile = (uploadId: string, ext = "ogg") => store.files.has(recordingPath(repo.userId, uploadId, ext));

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("startRecordingUpload", () => {
  it("hands out an upload target after the checks", async () => {
    const subjectId = await setup();
    const r = await startRecordingUpload({ subjectId, ext: "webm", size: 1000, durationSec: 30 });
    expect(r).toMatchObject({ ok: true, upload: { mode: "demo" }, quota: { left: 3, limit: 3 } });
  });
  it("refuses bad input, other subjects, long recordings and an empty quota", async () => {
    const subjectId = await setup();
    expect(await startRecordingUpload({ subjectId, ext: "exe", size: 10, durationSec: 3 })).toMatchObject({ ok: false });
    expect(await startRecordingUpload({ subjectId, ext: "ogg", size: 26 * 1024 * 1024, durationSec: 3 })).toMatchObject({ ok: false, error: "That file is over 25 MB." });
    expect(await startRecordingUpload({ subjectId, ext: "ogg", size: 10, durationSec: 700 })).toMatchObject({ ok: false });
    expect(await startRecordingUpload({ subjectId: crypto.randomUUID(), ext: "ogg", size: 10, durationSec: 3 })).toEqual({ ok: false, error: "Subject not found." });
    for (let i = 0; i < 3; i++) await repo.reserveAi(utcDay(), "audio", 3, 9);
    expect(await startRecordingUpload({ subjectId, ext: "ogg", size: 10, durationSec: 3 })).toMatchObject({ ok: false, error: expect.stringContaining("3 notes from recordings today") });
  });
});

describe("makeRecordingNote", () => {
  it("writes out the recording as a note with a summary, deletes the audio and uses one go", async () => {
    const subjectId = await setup();
    const uploadId = crypto.randomUUID();
    put(uploadId);
    const r = await makeRecordingNote(input(subjectId, uploadId));
    if (!r.ok || r.result.status !== "made") throw new Error(JSON.stringify(r));
    expect(r.result).toMatchObject({ title: "Enzymes", durationSec: 90, summary: true, cached: false, quota: { used: 1 } });
    expect(hasFile(uploadId)).toBe(false);
    expect(await used()).toBe(1);
    const note = (await repo.getNote(r.result.noteId))!;
    expect(note.title).toBe("Recording: Enzymes");
    expect(note.contentText).toContain("Summary");
    expect(note.contentText).toContain("What was said");
    expect(note.contentText).toContain("An enzyme is a protein that acts as a biological catalyst.");
    // The note has passages, so flashcards, quizzes and chat can use it.
    expect((await repo.listChunks({ noteId: note.id })).length).toBeGreaterThan(0);
  });
  it("makes the same audio again for free from the cache", async () => {
    const subjectId = await setup();
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    put(a);
    put(b);
    await makeRecordingNote(input(subjectId, a));
    const r = await makeRecordingNote(input(subjectId, b, { name: "Again" }));
    expect(r).toMatchObject({ ok: true, result: { status: "made", cached: true, title: "Again" } });
    expect(await used()).toBe(1);
  });
  it("refuses a file that isn't audio, and deletes it, without using a go", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    put(id, new TextEncoder().encode("<html><script>alert(1)</script></html>"));
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "bad_file" } });
    expect(hasFile(id)).toBe(false);
    expect(await used()).toBe(0);
  });
  it("says missing when nothing was uploaded, and never reads another student's path", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    store.files.set(`${crypto.randomUUID()}/recordings/${id}.ogg`, OGG);
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "missing" } });
  });
  it("gives the go back when the speech model finds no words", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    put(id);
    const t = await import("@/lib/ai/transcribe");
    vi.spyOn(t, "runTranscription").mockResolvedValue({ ok: true, model: "local", transcript: { text: " you", durationSec: 12, segments: [] } });
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "no_speech", quota: { used: 0 } } });
    expect(await used()).toBe(0);
  });
  it("refuses a recording the speech model measures well over 10 minutes", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    put(id);
    const t = await import("@/lib/ai/transcribe");
    vi.spyOn(t, "runTranscription").mockResolvedValue({ ok: true, model: "local", transcript: { text: "Long talk about enzymes and their active sites.", durationSec: 1800, segments: [] } });
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "too_long" } });
    expect(await used()).toBe(0);
  });
  it("reports busy with the wait, and gives the go back", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    put(id);
    const t = await import("@/lib/ai/transcribe");
    vi.spyOn(t, "runTranscription").mockResolvedValue({ ok: false, reason: "busy", retryAfterSec: 300 });
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "busy", retryAfterSec: 300 } });
    expect(await used()).toBe(0);
  });
  it("saves the transcript even when the summary can't be made", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    put(id);
    const run = await import("@/lib/ai/run");
    vi.spyOn(run, "runAiTask").mockResolvedValue({ ok: false, reason: "failed" });
    const r = await makeRecordingNote(input(subjectId, id));
    if (!r.ok || r.result.status !== "made") throw new Error(JSON.stringify(r));
    expect(r.result.summary).toBe(false);
    expect((await repo.getNote(r.result.noteId))!.contentText).toContain("We couldn't write the summary this time.");
    expect(await used()).toBe(1);
  });
  it("validates input and the subject", async () => {
    const subjectId = await setup();
    expect(await makeRecordingNote(input(subjectId, "nope"))).toMatchObject({ ok: false });
    expect(await makeRecordingNote(input(subjectId, crypto.randomUUID(), { name: "" }))).toMatchObject({ ok: false, error: "Give the recording a name." });
    expect(await makeRecordingNote(input(subjectId, crypto.randomUUID(), { ext: "exe" }))).toMatchObject({ ok: false });
    const id = crypto.randomUUID();
    put(id);
    expect(await makeRecordingNote(input(crypto.randomUUID(), id))).toEqual({ ok: false, error: "Subject not found." });
    expect(hasFile(id)).toBe(false);
  });
  it("reports not_configured in a production build without a key", async () => {
    const subjectId = await setup();
    const id = crypto.randomUUID();
    put(id);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", "");
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "not_configured" } });
  });
});
