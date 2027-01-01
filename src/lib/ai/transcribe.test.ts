import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audioRateLimitFrom, fakeTranscript, readVerbose, runTranscription } from "./transcribe";
import type { AiBudget } from "./run";

const audio = { bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4, 5, 6, 7, 8]), ext: "ogg" as const };
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const ok = (duration = 30) => reply({ text: " Enzymes are catalysts.", duration, segments: [{ start: 0, end: duration, text: " Enzymes are catalysts.", no_speech_prob: 0.01, avg_logprob: -0.1 }] });

function budget(opts: { deny?: string[] } = {}) {
  const calls = { reserve: [] as string[], tokens: [] as [string, number][], exhausted: [] as string[] };
  const b: AiBudget = {
    reserve: async (_p, model) => { calls.reserve.push(model); return !opts.deny?.includes(model); },
    addTokens: async (_p, model, n) => { calls.tokens.push([model, n]); },
    exhausted: async (_p, model) => { calls.exhausted.push(model); },
  };
  return { b, calls };
}

beforeEach(() => { vi.stubEnv("GROQ_API_KEY", "test-key"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("audioRateLimitFrom", () => {
  it("tells the hourly limit (busy) from the daily one", () => {
    expect(audioRateLimitFrom(429, new Headers({ "retry-after": "900" }))).toMatchObject({ daily: false, retryAfterSec: 900 });
    expect(audioRateLimitFrom(429, new Headers({ "retry-after": "20000" }))).toMatchObject({ daily: true });
    expect(audioRateLimitFrom(429, new Headers({ "x-ratelimit-remaining-requests": "0", "retry-after": "30" }))).toMatchObject({ daily: true });
    expect(audioRateLimitFrom(429, new Headers())).toMatchObject({ daily: false, retryAfterSec: null });
  });
});

describe("readVerbose", () => {
  it("reads text, length and segments, and refuses other shapes", () => {
    expect(readVerbose({ text: "hi", duration: 3.2, segments: [{ start: 0, end: 3, text: "hi", no_speech_prob: 0.1 }] })).toMatchObject({ text: "hi", durationSec: 3.2, segments: [{ noSpeechProb: 0.1 }] });
    expect(readVerbose({ text: "hi", segments: [{ start: 0, end: 7, text: "hi" }] })?.durationSec).toBe(7);
    expect(readVerbose({ nope: 1 })).toBeNull();
    expect(readVerbose(null)).toBeNull();
  });
});

describe("runTranscription", () => {
  it("sends the audio to whisper-large-v3 and counts its seconds (at least 10)", async () => {
    const fetchMock = vi.fn(async () => ok(4));
    vi.stubGlobal("fetch", fetchMock);
    const { b, calls } = budget();
    const out = await runTranscription(audio, b);
    expect(out).toMatchObject({ ok: true, model: "whisper-large-v3" });
    expect(calls.tokens).toEqual([["whisper-large-v3", 10]]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    const form = init.body as FormData;
    expect(form.get("model")).toBe("whisper-large-v3");
    expect(form.get("response_format")).toBe("verbose_json");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
  });
  it("falls back to the turbo model when the first is used up for the day, and marks it", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(reply({ error: {} }, 429, { "retry-after": "40000" }))
      .mockResolvedValueOnce(ok(60));
    vi.stubGlobal("fetch", fetchMock);
    const { b, calls } = budget();
    const out = await runTranscription(audio, b);
    expect(out).toMatchObject({ ok: true, model: "whisper-large-v3-turbo" });
    expect(calls.exhausted).toEqual(["whisper-large-v3"]);
  });
  it("skips a model the app's own budget has stopped", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok()));
    const { b, calls } = budget({ deny: ["whisper-large-v3"] });
    expect(await runTranscription(audio, b)).toMatchObject({ ok: true, model: "whisper-large-v3-turbo" });
    expect(calls.reserve).toEqual(["whisper-large-v3", "whisper-large-v3-turbo"]);
  });
  it("says busy (with the shortest wait) when an hourly limit is hit, allowance when both are out", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(reply({}, 429, { "retry-after": "1200" }))
      .mockResolvedValueOnce(reply({}, 429, { "retry-after": "600" })));
    expect(await runTranscription(audio, budget().b)).toEqual({ ok: false, reason: "busy", retryAfterSec: 600 });
    expect(await runTranscription(audio, budget({ deny: ["whisper-large-v3", "whisper-large-v3-turbo"] }).b)).toMatchObject({ ok: false, reason: "allowance" });
  });
  it("calls a file Groq can't decode a bad file, without trying the second model", async () => {
    const fetchMock = vi.fn(async () => reply({ error: { message: "could not process file" } }, 400));
    vi.stubGlobal("fetch", fetchMock);
    expect(await runTranscription(audio, budget().b)).toMatchObject({ ok: false, reason: "bad_file" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("fails on server errors without logging, and stops when cancelled", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({}, 500)));
    expect(await runTranscription(audio, budget().b)).toMatchObject({ ok: false, reason: "failed" });
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(runTranscription(audio, budget().b, { signal: ctrl.signal })).rejects.toThrow("cancelled");
  });
  it("uses the local transcript without a key outside production", async () => {
    vi.stubEnv("GROQ_API_KEY", "");
    const out = await runTranscription(audio, budget().b, { claimedSec: 42 });
    expect(out).toMatchObject({ ok: true, model: "local", transcript: { durationSec: 42 } });
    expect(fakeTranscript(42)).toEqual(fakeTranscript(42));
  });
});
