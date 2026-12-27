import "server-only";
import { AiCancelled, AiRateLimited, aiConfig, aiMode, callCloudflare, callGroq, CLOUDFLARE_MODEL, parseJsonReply, type CallOptions, type CallResult, type Provider } from "./providers";
import type { AiMessage } from "./types";

/** App-wide budget hooks (implemented on top of the database by the caller). */
export type AiBudget = {
  /** Reserve one request for this model today; false when the app-wide budget is used up. */
  reserve(provider: Provider, model: string): Promise<boolean>;
  addTokens(provider: Provider, model: string, tokens: number): Promise<void>;
  /**
   * The provider said this model's daily allowance is spent (AiRateLimited.daily): mark the
   * app-wide budget used up for today, so later requests skip straight to the fallback or a
   * friendly "try tomorrow" instead of asking again and showing "busy".
   */
  exhausted?(provider: Provider, model: string): Promise<void>;
};

export type AiTask<T> = {
  groqModel: string;
  messages: AiMessage[];
  maxTokens: number;
  /** Validates the parsed JSON; null = unusable reply. */
  parse: (json: unknown) => T | null;
  /** Deterministic local output (JSON, same shape as the model's), used without an AI key. */
  fake: () => unknown;
  /** The Cloudflare fallback model (default: the small text model). */
  cloudflareModel?: string;
  /** Provider settings (reasoning effort, temperature). */
  options?: CallOptions;
  /** Reads the reply text into JSON (default: the JSON object in it). */
  parseReply?: (text: string) => unknown;
  /**
   * When Groq answers 429 with a Retry-After of at most this many seconds (its per-minute token
   * limit, not the daily one), wait that long and ask Groq once more before falling back.
   */
  rateLimitWaitSec?: number;
};

/** The most a cancelled request could have used: its prompt (about 4 characters a token) and a full reply. */
export function cancelledTokens(task: Pick<AiTask<unknown>, "messages" | "maxTokens">): number {
  return Math.ceil(JSON.stringify(task.messages).length / 4) + task.maxTokens;
}

/** Waits (replaced in tests). */
export const timing = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

export type AiOutcome<T> =
  /** `raw` is the parsed reply before validation: what gets cached (and re-validated on reuse). */
  | { ok: true; value: T; raw: unknown; model: string; inputTokens: number; outputTokens: number }
  | { ok: false; reason: "allowance" | "failed" | "not_configured" };

/**
 * Runs one generation: Groq, then Cloudflare when Groq is rate limited, down or returns
 * something unusable. Without GROQ_API_KEY it uses the local fake generator in demo mode and
 * outside production, and reports "not_configured" in a production build.
 * "allowance" = every provider tried was out of free allowance; "failed" = anything else.
 * With `signal`, aborting it stops the request and throws `AiCancelled` (no fallback is tried).
 */
export async function runAiTask<T>(task: AiTask<T>, budget: AiBudget, opts: { signal?: AbortSignal } = {}): Promise<AiOutcome<T>> {
  const cfg = aiConfig();
  const signal = opts.signal;
  const stopIfCancelled = () => { if (signal?.aborted) throw new AiCancelled(); };
  const callOpts = signal ? { ...task.options, signal } : task.options;
  if (!cfg.groqKey) {
    if (aiMode() === "off") return { ok: false, reason: "not_configured" };
    stopIfCancelled();
    const raw = task.fake();
    const value = task.parse(raw);
    return value ? { ok: true, value, raw, model: "local", inputTokens: 0, outputTokens: 0 } : { ok: false, reason: "failed" };
  }

  const groq = () => callGroq(cfg.groqKey!, task.groqModel, task.messages, task.maxTokens, callOpts);
  const attempts: { provider: Provider; model: string; call: () => Promise<CallResult> }[] = [
    {
      provider: "groq", model: task.groqModel,
      call: async () => {
        try {
          return await groq();
        } catch (e) {
          const wait = task.rateLimitWaitSec ?? 0;
          if (!(e instanceof AiRateLimited) || e.daily || e.retryAfterSec === null || e.retryAfterSec > wait) throw e;
          await timing.sleep(Math.ceil(e.retryAfterSec * 1000));
          stopIfCancelled();
          return groq();
        }
      },
    },
  ];
  if (cfg.cloudflare) {
    const cf = cfg.cloudflare;
    const model = task.cloudflareModel ?? CLOUDFLARE_MODEL;
    attempts.push({ provider: "cloudflare", model, call: () => callCloudflare(cf, task.messages, task.maxTokens, { ...callOpts, model }) });
  }

  let allOutOfAllowance = true;
  for (const a of attempts) {
    stopIfCancelled();
    if (!(await budget.reserve(a.provider, a.model))) continue; // app-wide budget used up for this model
    try {
      const r = await a.call();
      await budget.addTokens(a.provider, a.model, r.inputTokens + r.outputTokens);
      const raw = (task.parseReply ?? parseJsonReply)(r.text);
      const value = task.parse(raw);
      if (value) return { ok: true, value, raw, model: a.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
      allOutOfAllowance = false; // answered, but with something unusable
    } catch (e) {
      if (e instanceof AiCancelled) {
        // Security review PA-1: a request cancelled in flight may still have used the provider's
        // daily tokens, so the app-wide budget counts the most it could have used. Otherwise
        // cancelling just before the reply would hide those tokens from the shared budget.
        if (e.sent) await budget.addTokens(a.provider, a.model, cancelledTokens(task)).catch(() => {});
        throw e;
      }
      if (!(e instanceof AiRateLimited)) allOutOfAllowance = false;
      else if (e.daily) await budget.exhausted?.(a.provider, a.model).catch(() => {});
    }
  }
  return { ok: false, reason: allOutOfAllowance ? "allowance" : "failed" };
}
