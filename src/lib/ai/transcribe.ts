import "server-only";
// Notes from a recording (docs/design/screens/recording-notes.md): speech to text with Groq's free
// Whisper models, server-side only. Not a chat generation, so it has its own runner beside
// runAiTask, with the same rules: the app-wide budget is reserved before every request and settled
// after it (for these models "tokens" are audio seconds), a daily refusal marks the model used up
// for the day, and without GROQ_API_KEY a deterministic local transcript stands in (demo mode and
// outside production) or "not_configured" is reported (production).
import type { AudioExt } from "../recording/audio";
import { AUDIO_MIME } from "../recording/audio";
import type { Segment, Transcript } from "../recording/transcript";
import { AiCancelled, AiUnavailable, aiConfig, aiMode, GROQ_AUDIO_MODELS, GROQ_TRANSCRIBE_URL } from "./providers";
import type { AiBudget } from "./run";

/** Groq's hourly audio limit clears within the hour; a wait longer than that means the day's is spent. */
export const AUDIO_DAILY_RETRY_SEC = 3600;

/** The speech model couldn't decode the file (HTTP 400/415): the file's fault, so no second model is tried (QA F3). */
export class AudioUnreadable extends Error {}

/** A 429 from the speech endpoint: the daily allowance (skip the model today) or the hourly one (busy). */
export class AudioRateLimited extends Error {
  constructor(public retryAfterSec: number | null, public daily: boolean) { super("rate limited"); }
}

/**
 * Reads a 429 from the speech endpoint. Daily when Groq says no requests are left today, or the
 * wait is longer than the hourly window; otherwise the per-minute or per-hour limit (busy).
 */
export function audioRateLimitFrom(status: number, headers: Pick<Headers, "get">): AudioRateLimited {
  const ra = Number(headers.get("retry-after"));
  const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
  const noRequestsLeft = headers.get("x-ratelimit-remaining-requests")?.trim() === "0";
  return new AudioRateLimited(retryAfter, status === 429 && (noRequestsLeft || (retryAfter !== null && retryAfter > AUDIO_DAILY_RETRY_SEC)));
}

export type AudioInput = { bytes: Uint8Array; ext: AudioExt; /** Context that helps spelling (the subject's name). */ prompt?: string };

type VerboseReply = {
  text?: string;
  duration?: number;
  segments?: { start?: number; end?: number; text?: string; no_speech_prob?: number; avg_logprob?: number }[];
};

/** The transcript in a verbose_json reply; null when it isn't one. */
export function readVerbose(json: unknown): Transcript | null {
  if (!json || typeof json !== "object") return null;
  const r = json as VerboseReply;
  if (typeof r.text !== "string") return null;
  const segments: Segment[] = Array.isArray(r.segments)
    ? r.segments.slice(0, 5000).flatMap((s) => (typeof s?.text === "string" ? [{
      start: Number(s.start) || 0, end: Number(s.end) || 0, text: s.text,
      noSpeechProb: typeof s.no_speech_prob === "number" ? s.no_speech_prob : undefined,
      avgLogprob: typeof s.avg_logprob === "number" ? s.avg_logprob : undefined,
    }] : []))
    : [];
  const duration = Number(r.duration);
  const lastEnd = segments.length ? segments[segments.length - 1].end : 0;
  return { text: r.text, durationSec: Number.isFinite(duration) && duration > 0 ? duration : lastEnd, segments };
}

/** One transcription request (multipart upload, verbose JSON reply with segments and the length). */
export async function callGroqTranscription(key: string, model: string, audio: AudioInput, signal?: AbortSignal): Promise<Transcript> {
  if (signal?.aborted) throw new AiCancelled();
  const form = new FormData();
  // A copy into a plain ArrayBuffer: Blob wants ArrayBuffer-backed views.
  const copy = new Uint8Array(audio.bytes.byteLength);
  copy.set(audio.bytes);
  form.set("file", new Blob([copy.buffer], { type: AUDIO_MIME[audio.ext] }), `recording.${audio.ext}`);
  form.set("model", model);
  form.set("response_format", "verbose_json");
  form.set("temperature", "0");
  if (audio.prompt) form.set("prompt", audio.prompt.slice(0, 200));
  let res: Response;
  try {
    res = await fetch(GROQ_TRANSCRIBE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: signal ? AbortSignal.any([AbortSignal.timeout(90_000), signal]) : AbortSignal.timeout(90_000),
      cache: "no-store",
    });
  } catch {
    if (signal?.aborted) throw new AiCancelled(true);
    throw new AiUnavailable("network");
  }
  if (res.status === 429) throw audioRateLimitFrom(res.status, res.headers);
  if (res.status === 400 || res.status === 415) throw new AudioUnreadable(`HTTP ${res.status}`);
  // Never log the request (it holds the student's voice); the status is enough.
  if (!res.ok) throw new AiUnavailable(`HTTP ${res.status}`);
  let json: unknown;
  try { json = await res.json(); } catch {
    if (signal?.aborted) throw new AiCancelled(true);
    throw new AiUnavailable("bad json");
  }
  const t = readVerbose(json);
  if (!t) throw new AiUnavailable("bad reply");
  return t;
}

/** Deterministic local transcript (no AI key): a short spoken-style explanation, the same every time. */
export function fakeTranscript(durationSec: number): Transcript {
  const lines = [
    "Okay, so today we're looking at how enzymes speed up reactions in the cell.",
    "An enzyme is a protein that acts as a biological catalyst.",
    "It lowers the activation energy, which is the energy needed to start a reaction.",
    "The substrate binds to the active site, and that forms the enzyme substrate complex.",
    "Enzymes are specific, so each one only fits certain substrates, a bit like a lock and key.",
    "If the temperature gets too high, the enzyme is denatured and the active site changes shape.",
    "Most human enzymes work best at around thirty seven degrees Celsius.",
    "So remember: the rate goes up with temperature until the optimum, then drops quickly.",
  ];
  const d = Math.max(1, Math.round(durationSec));
  const step = d / lines.length;
  const segments = lines.map((text, i) => ({ start: i * step, end: (i + 1) * step, text: ` ${text}`, noSpeechProb: 0.01, avgLogprob: -0.1 }));
  return { text: lines.join(" "), durationSec: d, segments };
}

export type TranscribeOutcome =
  | { ok: true; transcript: Transcript; model: string }
  | { ok: false; reason: "allowance" | "busy" | "failed" | "not_configured" | "bad_file"; retryAfterSec: number | null };

/**
 * Transcribes one recording: whisper-large-v3, then whisper-large-v3-turbo when the first is out of
 * allowance, busy or down. "allowance" = both out for the day; "busy" = at least one only hit its
 * per-minute or per-hour limit (retryAfterSec is the shortest wait); "failed" = anything else.
 * `claimedSec` is the browser's length, used for the local transcript only.
 */
export async function runTranscription(audio: AudioInput, budget: AiBudget, opts: { signal?: AbortSignal; claimedSec?: number } = {}): Promise<TranscribeOutcome> {
  const cfg = aiConfig();
  const signal = opts.signal;
  if (!cfg.groqKey) {
    if (aiMode() === "off") return { ok: false, reason: "not_configured", retryAfterSec: null };
    if (signal?.aborted) throw new AiCancelled();
    return { ok: true, transcript: fakeTranscript(opts.claimedSec ?? 60), model: "local" };
  }
  let allOut = true;
  let busy: number | null | undefined;
  for (const model of GROQ_AUDIO_MODELS) {
    if (signal?.aborted) throw new AiCancelled();
    if (!(await budget.reserve("groq", model))) continue;
    try {
      const t = await callGroqTranscription(cfg.groqKey, model, audio, signal);
      await budget.addTokens("groq", model, Math.ceil(Math.max(10, t.durationSec))); // Groq bills at least 10 seconds
      return { ok: true, transcript: t, model };
    } catch (e) {
      if (e instanceof AiCancelled) {
        // Sent and cancelled: it may still have used listening time, so count the most it could be.
        if (e.sent) await budget.addTokens("groq", model, Math.ceil(Math.max(10, opts.claimedSec ?? 600))).catch(() => {});
        throw e;
      }
      if (e instanceof AudioUnreadable) return { ok: false, reason: "bad_file", retryAfterSec: null };
      if (e instanceof AudioRateLimited) {
        if (e.daily) await budget.exhausted?.("groq", model).catch(() => {});
        else busy = busy === undefined || busy === null ? e.retryAfterSec : e.retryAfterSec === null ? busy : Math.min(busy, e.retryAfterSec);
      } else allOut = false;
    }
  }
  if (busy !== undefined) return { ok: false, reason: "busy", retryAfterSec: busy };
  return { ok: false, reason: allOut ? "allowance" : "failed", retryAfterSec: null };
}
