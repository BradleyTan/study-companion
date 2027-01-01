import "server-only";
// Free AI providers, called only from the server with keys from the environment.
// Groq (OpenAI-compatible chat API, free plan) first; Cloudflare Workers AI (free plan)
// as the fallback. No paid service, no card attached: at a limit they answer 429.
import { isDemoMode } from "@/lib/env";
import type { AiMessage } from "./types";

export const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
// Mindmaps moved to 120b with study notes (2026-10-28): both must copy details accurately.
// Reading scans (scan-reading.md): Qwen 3.8 27B, a vision model (preview on Groq). One page per request.
// Podcasts (podcast.md) share gpt-oss-120b, so they count against the same app-wide budget (keyed by model).
export const GROQ_MODELS = { flashcards: "openai/gpt-oss-20b", mindmap: "openai/gpt-oss-120b", quiz: "openai/gpt-oss-120b", chat: "openai/gpt-oss-120b", notes: "openai/gpt-oss-120b", scan: "qwen/qwen3.8-27b", podcast: "openai/gpt-oss-120b", audio: "whisper-large-v3" } as const;
export const CLOUDFLARE_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
/**
 * Reading scans' fallback: the same Qwen 3.8 27B on Workers AI (vision, zero data retention;
 * Cloudflare's suggested replacement for the vision models retired on 2026-11-20). Same model as
 * the Groq one, so a page reads the same whichever provider answers. See docs/PLAN.md 3j.
 */
export const CLOUDFLARE_SCAN_MODEL = "@cf/qwen/qwen3.8-27b";

/**
 * Notes from a recording (recording-notes.md): Groq's free Whisper models, tried in this order.
 * Each has its own free allowance (about 2 hours of audio a day), so the turbo model doubles the
 * day's listening time. No Cloudflare fallback for audio: Workers AI speech costs neurons the text
 * features' fallback needs.
 */
export const GROQ_AUDIO_MODELS = ["whisper-large-v3", "whisper-large-v3-turbo"] as const;
export const GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

/** The Cloudflare fallback model a kind of generation uses. */
export function cloudflareModelFor(kind: keyof typeof GROQ_MODELS): string {
  return kind === "scan" ? CLOUDFLARE_SCAN_MODEL : CLOUDFLARE_MODEL;
}

/**
 * Per-request settings. gpt-oss takes reasoning_effort "low" (keeps hidden reasoning small);
 * Qwen 3.8 on Groq takes "none" (instruct mode, no thinking tokens).
 */
export type CallOptions = { reasoningEffort?: "low" | "none"; temperature?: number; /** Aborts the request (the student pressed Cancel). Never sent to the provider. */ signal?: AbortSignal };

export type Provider = "groq" | "cloudflare";
export type CallResult = { text: string; inputTokens: number; outputTokens: number };

/**
 * A Retry-After longer than this means the daily allowance is spent, not the per-minute one
 * (Groq's per-minute limits clear within a minute; its daily request and token limits reset later).
 */
export const DAILY_LIMIT_RETRY_SEC = 120;

/** Free allowance used up (HTTP 429) or request too big for the per-minute limit. */
export class AiRateLimited extends Error {
  /**
   * `daily`: the provider's daily allowance for this model is spent (Groq: 429 with no requests
   * left today, or a Retry-After past DAILY_LIMIT_RETRY_SEC), so asking again today is pointless.
   */
  constructor(public retryAfterSec: number | null = null, public daily = false) { super("rate limited"); }
}

/** Reads a 429/413 answer: how long to wait, and whether the daily allowance is spent. */
export function rateLimitFrom(status: number, headers: Pick<Headers, "get">): AiRateLimited {
  const ra = Number(headers.get("retry-after"));
  const retryAfter = Number.isFinite(ra) && ra > 0 ? ra : null;
  // x-ratelimit-remaining-requests always counts requests per DAY on Groq (rate-limits docs).
  const noRequestsLeft = headers.get("x-ratelimit-remaining-requests")?.trim() === "0";
  const daily = status === 429 && (noRequestsLeft || (retryAfter !== null && retryAfter > DAILY_LIMIT_RETRY_SEC));
  return new AiRateLimited(retryAfter, daily);
}
/** Network trouble, timeouts and server errors. */
export class AiUnavailable extends Error {}
/** The caller aborted the request (podcast.md 5.2 "Cancel"): nothing is saved, the go is given back. */
export class AiCancelled extends Error {
  /** `sent`: the request had already gone to the provider, so it may have used free allowance. */
  constructor(public sent = false) { super("cancelled"); }
}

export function aiConfig() {
  const groqKey = process.env.GROQ_API_KEY || null;
  const cfAccount = process.env.CLOUDFLARE_ACCOUNT_ID || null;
  const cfToken = process.env.CLOUDFLARE_AI_TOKEN || null;
  return { groqKey, cloudflare: cfAccount && cfToken ? { account: cfAccount, token: cfToken } : null };
}

/**
 * "live": a real provider is configured. "local": no key, but this is demo mode or not a
 * production build, so the deterministic fake generator stands in. "off": a production
 * build without a key: students get "AI isn't set up yet", never fake cards.
 */
export function aiMode(): "live" | "local" | "off" {
  if (aiConfig().groqKey) return "live";
  return isDemoMode() || process.env.NODE_ENV !== "production" ? "local" : "off";
}

type OpenAiReply = {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

async function post(url: string, token: string, body: unknown, timeoutMs: number, cancel?: AbortSignal): Promise<OpenAiReply> {
  if (cancel?.aborted) throw new AiCancelled();
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: cancel ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancel]) : AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    if (cancel?.aborted) throw new AiCancelled(true);
    throw new AiUnavailable("network");
  }
  if (res.status === 429 || res.status === 413) throw rateLimitFrom(res.status, res.headers);
  if (!res.ok) {
    // Never log the request (it holds the student's notes); the status is enough.
    throw new AiUnavailable(`HTTP ${res.status}`);
  }
  try {
    return (await res.json()) as OpenAiReply;
  } catch {
    if (cancel?.aborted) throw new AiCancelled(true);
    throw new AiUnavailable("bad json envelope");
  }
}

function toResult(r: OpenAiReply): CallResult {
  const text = r.choices?.[0]?.message?.content ?? "";
  if (!text) throw new AiUnavailable("empty reply");
  return { text, inputTokens: r.usage?.prompt_tokens ?? 0, outputTokens: r.usage?.completion_tokens ?? 0 };
}

export async function callGroq(key: string, model: string, messages: AiMessage[], maxTokens: number, opts: CallOptions = {}): Promise<CallResult> {
  const reply = await post(GROQ_URL, key, {
    model,
    messages,
    response_format: { type: "json_object" },
    temperature: opts.temperature ?? 0.3,
    max_completion_tokens: maxTokens,
    reasoning_effort: opts.reasoningEffort ?? "low", // gpt-oss: keeps hidden reasoning (and token use) small
  }, 60_000, opts.signal);
  return toResult(reply);
}

export async function callCloudflare(cfg: { account: string; token: string }, messages: AiMessage[], maxTokens: number, opts: CallOptions & { model?: string } = {}): Promise<CallResult> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfg.account)}/ai/v1/chat/completions`;
  const model = opts.model ?? CLOUDFLARE_MODEL;
  const body: Record<string, unknown> = { model, messages, max_tokens: maxTokens, temperature: opts.temperature ?? 0.3 };
  // Workers AI's Qwen 3.8 reasons at "xhigh" by default (and bills those tokens): ask for the least,
  // and switch thinking off in its chat template.
  if (opts.reasoningEffort) Object.assign(body, { reasoning_effort: "low", chat_template_kwargs: { enable_thinking: false } });
  const reply = await post(url, cfg.token, body, 60_000, opts.signal);
  return toResult(reply);
}

/** Pulls the JSON object out of a reply (models sometimes wrap it in prose or ``` fences). */
export function parseJsonReply(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}
