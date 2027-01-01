import "server-only";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { fitPassages } from "@/lib/ai/prompts";
import { AiCancelled, aiMode } from "@/lib/ai/providers";
import { runAiTask } from "@/lib/ai/run";
import { summaryTask, toPassages } from "@/lib/ai/tasks";
import { runTranscription } from "@/lib/ai/transcribe";
import { chunkPages } from "@/lib/extract/chunk";
import { DAILY_ATTEMPTS, DAILY_LIMITS, RECORDING_MAX_BYTES, RECORDING_MAX_SEC, SUMMARY_MAX_CHARS, type Quota } from "@/lib/limits/ai";
import { sniffAudio, type AudioExt } from "@/lib/recording/audio";
import { recordingDocument, type RecordingSummary } from "@/lib/recording/doc";
import { hasSpeech, toParagraphs, transcriptText, TRANSCRIPT_MAX_CHARS, wordCount } from "@/lib/recording/transcript";
import { makeRecordingInput, MAX_TOTAL_BYTES, recordingUploadInput } from "@/lib/validation";
import { firstIssue, type ActionResult } from "./actions/result";
import { appBudget, quotaFor, studentDay } from "./ai";
import { createSignedUpload, readFile, recordingPath, removeFiles, removeStaleRecordings } from "./files";
import { syncNoteChunks } from "./passages";
import type { Repo } from "./repo/types";
import { getRepo, requireUser } from "./session";

// Notes from a recording (docs/design/screens/recording-notes.md). The browser uploads the audio
// to a one-time Storage path, then the /api/recording route calls makeRecordingNote: the audio is
// read back, checked by its bytes, deleted, sent to Groq's free Whisper, summed up by gpt-oss-120b,
// and saved as an ordinary note. Nothing of the audio is kept.

const MAX_NOTES_PER_SUBJECT = 500;
const MAX_CACHE_BYTES = 200_000;
/** The speech model may measure a little longer than the browser did. */
const LENGTH_SLACK_SEC = 15;

export type RecordingUpload = { mode: "supabase"; uploadId: string; path: string; token: string } | { mode: "demo"; uploadId: string };

/** Step 1: checks the quota and space, then hands out a one-time upload target for the audio. */
export async function startRecordingUpload(raw: unknown): Promise<ActionResult<{ upload: RecordingUpload; quota: Quota }>> {
  const parsed = recordingUploadInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, ext, size } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  if (!(await repo.getSubject(subjectId))) return { ok: false, error: "Subject not found." };
  const quota = await quotaFor(repo, "audio");
  if (quota.left === 0) return { ok: false, error: `You've made ${quota.limit} notes from recordings today. More tomorrow.` };
  await removeStaleRecordings(user);
  const stats = await repo.uploadStats(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
  if (stats.totalBytes + size > MAX_TOTAL_BYTES) return { ok: false, error: "You're out of storage space (100 MB). Delete some files first." };
  const uploadId = crypto.randomUUID();
  if (user.demo) return { ok: true, upload: { mode: "demo", uploadId }, quota };
  const signed = await createSignedUpload(user, recordingPath(user.id, uploadId, ext));
  return { ok: true, upload: { mode: "supabase", uploadId, path: signed.path, token: signed.token }, quota };
}

export type RecordingResult =
  | { status: "made"; noteId: string; title: string; durationSec: number; words: number; summary: boolean; points: number; cached: boolean; quota: Quota }
  | { status: "busy"; retryAfterSec: number | null; quota: Quota }
  | { status: "limit" | "allowance" | "failed" | "not_configured" | "no_speech" | "too_long" | "bad_file" | "missing" | "full" | "cancelled"; quota: Quota };

type Cached = { transcript: string; durationSec: number; summary: RecordingSummary | null };

function readCached(v: unknown): Cached | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Partial<Cached>;
  if (typeof c.transcript !== "string" || typeof c.durationSec !== "number") return null;
  const s = c.summary;
  const okList = (l: unknown) => Array.isArray(l) && l.every((x) => typeof x === "string");
  const summary = s && okList(s.overview) && okList(s.points) ? { overview: s.overview, points: s.points } : null;
  return { transcript: c.transcript.slice(0, TRANSCRIPT_MAX_CHARS), durationSec: c.durationSec, summary };
}

/**
 * Step 2: transcribes the uploaded audio and saves the note. Quota: one go per new transcript,
 * reserved first and settled on save; refunded on failure, cancel or "no speech". The summary
 * failing still saves the note and uses the go. The same audio again is free (cache by content hash).
 */
export async function makeRecordingNote(raw: unknown, signal?: AbortSignal): Promise<ActionResult<{ result: RecordingResult }>> {
  const parsed = makeRecordingInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, uploadId, ext, name, durationSec: claimedSec } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const subject = await repo.getSubject(subjectId);
  const path = recordingPath(user.id, uploadId, ext);
  const quota = () => quotaFor(repo, "audio");
  const result = async (r: Exclude<RecordingResult, { status: "made" } | { status: "busy" }>["status"]) => ({ ok: true as const, result: { status: r, quota: await quota() } as RecordingResult });

  // The audio is read once and deleted straight away, whatever happens next.
  const bytes = await readFile(user, path);
  await removeFiles(user, [path]);
  if (!subject) return { ok: false, error: "Subject not found." };
  if (!bytes || bytes.byteLength === 0) return result("missing");
  if (bytes.byteLength > RECORDING_MAX_BYTES) return result("too_long");
  const real = sniffAudio(bytes);
  if (!real) return result("bad_file");
  if ((await repo.listNotes(subjectId)).length >= MAX_NOTES_PER_SUBJECT) return result("full");

  const mode = aiMode();
  const hash = createHash("sha256").update("audio\nv1\n").update(bytes).digest("hex");
  const cached = readCached((await repo.getAiCache("audio", hash).then((c) => (c && (c.model !== "local" || mode === "local") ? c.output : null))));
  if (cached) {
    const noteId = await saveNote(repo, subjectId, name, cached);
    return { ok: true, result: made(noteId, name, cached, true, await quota()) };
  }

  if (mode === "off") return result("not_configured");
  const day = await studentDay(repo);
  if (!(await repo.reserveAi(day, "audio", DAILY_LIMITS.audio, DAILY_ATTEMPTS.audio))) return result("limit");
  let settled = false;
  let tokens = { input: 0, output: 0 };
  const settle = async (good: boolean) => {
    if (settled) return;
    settled = true;
    await repo.settleAi(day, "audio", good, tokens.input, tokens.output);
  };
  const refunded = async (status: Parameters<typeof result>[0]) => { await settle(false); return result(status); };
  try {
    const budget = appBudget(repo);
    let heard;
    try {
      heard = await runTranscription({ bytes, ext: real as AudioExt, prompt: `A university lecture or study recording about ${subject.name}.` }, budget, { signal, claimedSec });
    } catch (e) {
      if (e instanceof AiCancelled) return await refunded("cancelled");
      throw e;
    }
    if (!heard.ok) {
      if (heard.reason === "busy") { await settle(false); return { ok: true, result: { status: "busy", retryAfterSec: heard.retryAfterSec, quota: await quota() } }; }
      return await refunded(heard.reason);
    }
    const durationSec = Math.max(1, Math.round(heard.transcript.durationSec || claimedSec));
    // Longer than the browser said, beyond the limit: refused (it was already heard, so it counts as a try).
    if (durationSec > RECORDING_MAX_SEC + LENGTH_SLACK_SEC) return await refunded("too_long");
    const transcript = transcriptText(heard.transcript);
    if (!hasSpeech(transcript)) return await refunded("no_speech");

    // The summary: one gpt-oss-120b request over the transcript (sampled evenly past SUMMARY_MAX_CHARS).
    let summary: RecordingSummary | null = null;
    const chunks = chunkPages([transcript], { paged: false });
    const picked = fitPassages(chunks.map((c, i) => ({ id: `t-${i}`, text: c.text, page: null })), SUMMARY_MAX_CHARS);
    try {
      const out = await runAiTask(summaryTask(toPassages(picked)), budget, { signal });
      if (out.ok) {
        summary = { overview: out.value.overview, points: out.value.points };
        tokens = { input: out.inputTokens, output: out.outputTokens };
      }
    } catch (e) {
      if (e instanceof AiCancelled) return await refunded("cancelled");
      throw e;
    }
    const value: Cached = { transcript, durationSec, summary };
    const noteId = await saveNote(repo, subjectId, name, value);
    await settle(true);
    // Only a complete result is cached, so a missing summary gets another chance next time.
    if (summary && JSON.stringify(value).length <= MAX_CACHE_BYTES) await repo.putAiCache("audio", hash, heard.model, value).catch(() => {});
    return { ok: true, result: made(noteId, name, value, false, await quota()) };
  } finally {
    await settle(false);
  }
}

function made(noteId: string, name: string, v: Cached, cached: boolean, quota: Quota): RecordingResult {
  return { status: "made", noteId, title: name, durationSec: v.durationSec, words: wordCount(v.transcript), summary: !!v.summary, points: v.summary?.points.length ?? 0, cached, quota };
}

async function saveNote(repo: Repo, subjectId: string, name: string, v: Cached): Promise<string> {
  const doc = recordingDocument({ name, durationSec: v.durationSec, summary: v.summary, paragraphs: toParagraphs(v.transcript) });
  const { id } = await repo.createNote(subjectId);
  await repo.updateNote(id, { title: doc.title, contentJson: doc.contentJson, contentText: doc.contentText });
  await syncNoteChunks(repo, { id, subjectId, title: doc.title, contentText: doc.contentText });
  revalidatePath(`/subjects/${subjectId}`);
  return id;
}
