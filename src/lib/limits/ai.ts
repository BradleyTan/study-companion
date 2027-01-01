// Free-plan AI limits. docs/PLAN.md sections 3b and 4.

export type AiKind = "flashcards" | "mindmap" | "quiz" | "chat" | "notes" | "scan" | "podcast" | "audio";

/**
 * Reading scans and handwritten notes (scan-reading.md section 1): page reads per student per
 * local day. One page is one request to a vision model whose free plan allows about 100 a day for
 * the whole app, so this is deliberately small (Bradley, 2026-12-25: 10, not the spec's 20).
 */
export const SCAN_PAGE_READS = 10;

/**
 * Podcast episodes per student per local day (podcast.md section 7). One episode is the heaviest
 * request in the app (~5,000–6,500 tokens of gpt-oss-120b, whose app-wide budget is shared with
 * quizzes, chat, mindmaps and study notes), so 3 keeps one keen student to about a tenth of it.
 */
export const PODCAST_EPISODES = 3;

/**
 * Notes from a recording (recording-notes.md section 1): recordings per student per local day.
 * Groq's free speech models allow about 2 hours of audio a day and 30 minutes an hour for the
 * whole app, so one student's 3 recordings of up to 10 minutes is about a quarter of a model's day.
 */
export const RECORDINGS_PER_DAY = 3;
/** Longest recording (seconds): in-app recording stops here; longer files are refused. */
export const RECORDING_MAX_SEC = 600;
/** Biggest audio file: Groq's free-plan limit for one transcription request. */
export const RECORDING_MAX_BYTES = 25 * 1024 * 1024;
/**
 * Long recordings (recording-notes.md section 6, Bradley 2027-01-01: "Up to 2 hours on Groq, in
 * parts"). Longer than RECORDING_MAX_SEC or bigger than RECORDING_MAX_BYTES goes in parts, cut in
 * the browser; each part is written out on its own.
 */
export const RECORDING_LONG_MAX_SEC = 2 * 3600;
/** Audio seconds per student per local day, short and long recordings together (6.9). */
export const AUDIO_SECONDS_PER_DAY = 2 * 3600;
/** A part is up to 10 minutes... */
export const PART_MAX_SEC = 600;
/** How far over 10 minutes a part may run: an in-app part is cut by a timer, and a background tab's timers can run up to a minute late. */
export const PART_SLACK_SEC = 75;
/** ...and under 24 MB (Groq's file limit is 25 MB; a little room for headers). */
export const PART_MAX_BYTES = 24 * 1024 * 1024 - 64 * 1024;
/** Most parts in one recording (12 ten-minute parts; a big WAV's parts are shorter). */
export const JOB_MAX_PARTS = 16;
/**
 * Most bytes a recording made in StudyNest may have in Storage at once: all its parts are uploaded
 * before writing out starts (2 hours at 32 kbps is about 29 MB). Uploaded files never park whole:
 * their parts go up just in time, at most FILE_PARTS_WAITING at once (under 48 MB). Supabase's free
 * plan has 1 GB of Storage for everyone (QA LR-11).
 */
export const JOB_MAX_BYTES = 64 * 1024 * 1024;
/** An uploaded file's parts waiting in Storage at once: the one being written out and the next. */
export const FILE_PARTS_WAITING = 2;
/** A part file older than this is deleted by the daily clean-up, whatever its job is doing (privacy page). */
export const RECORDING_PART_MAX_AGE_MS = 24 * 3600_000;
/**
 * Upload targets for long-recording parts a student may be handed in 24 hours, across all jobs
 * (security review LR-S3): one job's 16 parts with room for retries and a file chosen again.
 * A signed target lasts 2 hours and can't be taken back, so Cancel and start again can't collect more.
 */
export const RECORDING_TARGETS_PER_DAY = 24;
/** How much bigger than claimed a recording's parts may be in Storage before the job is stopped (LR-S3). */
export const PART_BYTES_SLACK = 64 * 1024;
/**
 * A written-out part is overwritten with an empty placeholder rather than deleted, so a signed
 * upload target (valid 2 hours) can't put it back (LR-S3). The daily clean-up removes placeholders
 * older than this.
 */
export const RECORDING_PLACEHOLDER_MS = 2 * 3600_000 + 5 * 60_000;
/** Parts per ~20-minute summary (gpt-oss-20b), before the final summary (gpt-oss-120b). */
export const SUMMARY_WINDOW_PARTS = 2;
/** A long recording nobody has driven or continued for this long is stopped (6.8). */
export const RECORDING_JOB_STALE_MS = 24 * 3600_000;
/** A tab that hasn't asked for a part for this long no longer holds the job (6.1 one-tab rule). */
export const RECORDING_DRIVER_STALE_MS = 90_000;
/** Tries per part before it becomes "(we couldn't write out this part)" (6.6). */
export const PART_TRIES = 3;
/** Transcript characters the summary request reads (like study notes); more is sampled evenly. */
export const SUMMARY_MAX_CHARS = 10_000;

/** Successful, non-cached generations per student per local day. */
export const DAILY_LIMITS: Record<AiKind, number> = { flashcards: 15, mindmap: 3, quiz: 3, chat: 20, notes: 5, scan: SCAN_PAGE_READS, podcast: PODCAST_EPISODES, audio: RECORDINGS_PER_DAY };

/**
 * Tries per student per local day, failed ones included. A failed generation gives the go
 * back, but it still used the shared allowance, so retries can't be endless. Recordings get only
 * 2 spare tries (security review RN-5): a try can spend up to 10 minutes of the app's shared
 * listening time, so 5 × 600 s is at most 45% of one Whisper model's day.
 */
export const DAILY_ATTEMPTS: Record<AiKind, number> = { flashcards: 45, mindmap: 9, quiz: 9, chat: 60, notes: 15, scan: SCAN_PAGE_READS * 3, podcast: PODCAST_EPISODES * 3, audio: RECORDINGS_PER_DAY + 2 };

/**
 * App-wide daily budget per model, kept below the free plan's limits so students get a
 * friendly "try tomorrow" instead of errors. Groq free plan (rate-limits docs, checked
 * 2026-12-27): 100 requests and 200,000 tokens a day per model, 10 requests and 8,000 tokens a
 * minute. Cloudflare Workers AI: 10,000 neurons a day.
 * Each model is counted on its own (`ai_app_usage` is keyed by day and model), so
 * `openai/gpt-oss-120b` (quizzes, chat, mindmaps, study notes, podcasts) has its own budget beside
 * `openai/gpt-oss-20b` (flashcards); see `appBudgetFor`.
 */
export const APP_BUDGET: Record<"groq" | "cloudflare", { requests: number; tokens: number }> = {
  groq: { requests: 90, tokens: 180_000 },
  cloudflare: { requests: 300, tokens: 150_000 },
};

/**
 * Per-model overrides of APP_BUDGET. Groq's free plan gives gpt-oss-120b the same daily
 * allowance as gpt-oss-20b, counted separately: 100 requests a day each (lowered from the 900 the
 * app assumed until 2026-12-27), so the app stops itself at 90. If Groq still refuses with its
 * daily limit first (another app on the same key, or a count drift), the 429 marks the model used
 * up for the day (`AiBudget.exhausted`).
 */
export const MODEL_BUDGET: Record<string, { requests: number; tokens: number }> = {
  "openai/gpt-oss-20b": { requests: 90, tokens: 180_000 },
  "openai/gpt-oss-120b": { requests: 90, tokens: 180_000 },
  // Reading scans (Groq qwen/qwen3.8-27b, vision; free plan 100 requests, 200,000 tokens a day,
  // 8,000 a minute). A page is ~2,048 image tokens + ~300 of instructions + the text read back
  // (~150 to 800), so ~2,500 to 3,200 tokens: the token budget stops it at about 60 pages a day.
  "qwen/qwen3.8-27b": { requests: 90, tokens: 180_000 },
  // Its Cloudflare fallback (same model, @cf/qwen/qwen3.8-27b) costs about 300 neurons a page
  // ($0.45/M input, $3.20/M output tokens), so a small cap keeps most of the shared 10,000-neuron
  // free day for the text features' fallback: 12 pages is about a third of it.
  "@cf/qwen/qwen3.8-27b": { requests: 12, tokens: 40_000 },
  // Notes from a recording (recording-notes.md): Groq's speech models count AUDIO SECONDS, not
  // tokens, so for these two rows "tokens" holds seconds. Free plan per model: 100 requests and
  // 7,200 audio seconds a day, 1,800 an hour. The app stops at 6,600 seconds, leaving room for one
  // more full recording (a request is let in while any budget is left, then settled at its real length).
  "whisper-large-v3": { requests: 90, tokens: 6_600 },
  "whisper-large-v3-turbo": { requests: 90, tokens: 6_600 },
};

/** The app-wide daily budget for one model of a provider (a model's own row wins). */
export function appBudgetFor(provider: "groq" | "cloudflare", model: string): { requests: number; tokens: number } {
  return MODEL_BUDGET[model] ?? APP_BUDGET[provider];
}

/**
 * Character budget per flashcard request. Groq's free plan allows ~8,000 tokens a minute per
 * model, counting the prompt and the reply, so a request stays around 4,000 input tokens.
 */
export const FLASHCARDS_MAX_CHARS = 14_000;
/** Below this a note or file is "a bit short" for flashcards (flashcards.md). */
export const MIN_SOURCE_CHARS = 200;

/**
 * Character budget per quiz request (quiz-builder.md suggests 14,000, tunable). gpt-oss-120b's
 * free plan allows ~8,000 tokens a minute, prompt and reply together, and a quiz reply is
 * longer than a card set's (four options and an explanation per question, up to 4,000 tokens),
 * so the passages stay around 3,000 tokens.
 */
export const QUIZ_MAX_CHARS = 12_000;

export type Quota = { kind: AiKind; used: number; limit: number; left: number; appAllowanceLeft: boolean };

export function quotaFrom(kind: AiKind, used: number, appAllowanceLeft: boolean): Quota {
  const limit = DAILY_LIMITS[kind];
  return { kind, used, limit, left: Math.max(0, limit - used), appAllowanceLeft };
}

/**
 * Ask your notes (chat.md): passages sent with one question. Six passages of up to 1,200
 * characters each (CHUNK_MAX) plus the last 4 messages stay around 2,500 tokens, so a question,
 * its rules and a reply of up to 1,200 tokens fit gpt-oss-120b's 8,000 tokens a minute.
 */
export const CHAT_MAX_CHARS = 7_200;

/**
 * Make study notes (make-notes.md): passages per request. A set of notes is the longest reply
 * (headings, points and key terms, up to 4,000 tokens), so the passages stay around 2,500 tokens
 * to fit gpt-oss-120b's 8,000 tokens a minute.
 */
export const NOTES_MAX_CHARS = 10_000;

/**
 * Podcast episodes (podcast.md 2.4): passages per request, same as study notes. About 2,500
 * tokens of passages + ~700 of rules + a script of up to 3,500 tokens stays under gpt-oss-120b's
 * 8,000 tokens a minute. Up to 5 sources per episode; more text than this is sampled evenly.
 */
export const PODCAST_MAX_CHARS = 10_000;
export const PODCAST_MAX_SOURCES = 5;

/** Chip text, always a full sentence ("3 of 5 left today"). */
export function quotaLabel(q: Pick<Quota, "left" | "limit">): string {
  return `${q.left} of ${q.limit} left today`;
}
