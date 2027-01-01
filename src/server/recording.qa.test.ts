import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

// QA (docs/qa/recording-notes.md): cancel, the Groq speech path (busy / used up / failed / longer
// than claimed), "full" and leftover uploads. Each one checks the go, the shared listening budget
// and that the audio is gone.

let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: true, lastSignInAt: null }),
}));
const { makeRecordingNote, startRecordingUpload } = await import("./recording");
const { recordingPath } = await import("./files");
const { utcDay } = await import("./ai");
const { wav } = await import("./recording.test-audio");


async function setup() {
  repo = demoRepo(crypto.randomUUID());
  const subject = await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" });
  return subject.id;
}
// One waiting recording per student (RN-2): the id only labels the test.
function put(label: string, sec = 60) {
  store.files.set(recordingPath(repo.userId), wav(sec));
  return label;
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the label keeps the QA call sites readable
const input = (subjectId: string, _label: string) => ({ subjectId, name: "Enzymes" });
const used = () => repo.aiUsageCount(utcDay(), "audio");
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const hasFile = (_label: string) => store.files.has(recordingPath(repo.userId));
const noteCount = async (subjectId: string) => (await repo.listNotes(subjectId)).length;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  store.appUsage.clear(); // the app-wide budget is shared by every demo student
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("cancel (recording-notes.md 3.4: nothing saved, go given back, audio deleted)", () => {
  it("cancelled before the speech model answers", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await makeRecordingNote(input(subjectId, id), ctrl.signal)).toMatchObject({ ok: true, result: { status: "cancelled", quota: { used: 0, left: 3 } } });
    expect(hasFile(id)).toBe(false);
    expect(await used()).toBe(0);
    expect(await noteCount(subjectId)).toBe(0);
  });

  it("cancelled while the summary is being written", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    const ctrl = new AbortController();
    const t = await import("@/lib/ai/transcribe");
    const real = t.fakeTranscript(60);
    vi.spyOn(t, "runTranscription").mockImplementation(async () => { ctrl.abort(); return { ok: true, model: "local", transcript: real }; });
    expect(await makeRecordingNote(input(subjectId, id), ctrl.signal)).toMatchObject({ ok: true, result: { status: "cancelled" } });
    expect(hasFile(id)).toBe(false);
    expect(await used()).toBe(0);
    expect(await noteCount(subjectId)).toBe(0);
  });
});

describe("Groq speech path (fetch stubbed, no live calls)", () => {
  beforeEach(() => { vi.stubEnv("GROQ_API_KEY", "test-key"); });

  it("both Whisper models at their hourly limit: busy with the shortest wait, go given back", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    const waits = ["900", "240"];
    const fetchMock = vi.fn(async () => json({ error: "rate" }, 429, { "retry-after": waits.shift()! }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "busy", retryAfterSec: 240, quota: { used: 0 } } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await used()).toBe(0);
    expect(hasFile(id)).toBe(false);
  });

  it("both Whisper models out for the day: allowance, and the models are marked used up", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "rate" }, 429, { "retry-after": "30", "x-ratelimit-remaining-requests": "0" })));
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "allowance" } });
    expect(await used()).toBe(0);
    expect(await repo.appBudgetLeft(utcDay(), "whisper-large-v3", 90, 6_600)).toBe(false);
    expect(await repo.appBudgetLeft(utcDay(), "whisper-large-v3-turbo", 90, 6_600)).toBe(false);
  });

  it("the speech endpoint can't decode the file: bad_file after one request, go given back, nothing saved (F3)", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    const fetchMock = vi.fn(async () => json({ error: "could not process file" }, 400));
    vi.stubGlobal("fetch", fetchMock);
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "bad_file" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await used()).toBe(0);
    expect(await noteCount(subjectId)).toBe(0);
  });

  it("a file longer than 10 minutes is refused by the server's own measurement before any request (F2)", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID(), 1500);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "too_long" } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await used()).toBe(0);
    expect(hasFile(id)).toBe(false);
  });

  it("if Groq still hears far more than measured: too_long, the real seconds are counted and the go stays used", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    const add = vi.spyOn(repo, "addAppTokens");
    vi.stubGlobal("fetch", vi.fn(async () => json({ text: " A long talk about enzymes.", duration: 1500, segments: [] })));
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "too_long" } });
    expect(add).toHaveBeenCalledWith(utcDay(), "whisper-large-v3", 1500);
    expect(await used()).toBe(1);
    expect(await noteCount(subjectId)).toBe(0);
  });

  it("a full subject is refused before the speech model is asked, and the audio is deleted", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const many = Array.from({ length: 500 }, () => ({}) as Awaited<ReturnType<Repo["listNotes"]>>[number]);
    vi.spyOn(repo, "listNotes").mockResolvedValue(many);
    expect(await makeRecordingNote(input(subjectId, id))).toMatchObject({ ok: true, result: { status: "full" } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hasFile(id)).toBe(false);
    expect(await used()).toBe(0);
  });
});

describe("leftover uploads", () => {
  it("an upload that was never written out is removed when the student starts the next recording", async () => {
    const subjectId = await setup();
    const id = put(crypto.randomUUID());
    expect(await startRecordingUpload({ subjectId, ext: "wav", size: 1000 })).toMatchObject({ ok: true });
    expect(hasFile(id)).toBe(false);
  });
});
