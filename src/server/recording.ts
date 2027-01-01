import "server-only";
import { revalidatePath } from "next/cache";
import { fitPassages } from "@/lib/ai/prompts";
import { AiCancelled, aiMode } from "@/lib/ai/providers";
import { runAiTask } from "@/lib/ai/run";
import { summaryTask, toPassages } from "@/lib/ai/tasks";
import { runTranscription } from "@/lib/ai/transcribe";
import { chunkPages } from "@/lib/extract/chunk";
import { AUDIO_SECONDS_PER_DAY, DAILY_ATTEMPTS, DAILY_LIMITS, RECORDING_MAX_BYTES, RECORDING_MAX_SEC, SUMMARY_MAX_CHARS, type Quota } from "@/lib/limits/ai";
import { sniffAudio } from "@/lib/recording/audio";
import { recordingDocument, type RecordingSummary } from "@/lib/recording/doc";
import { hasSpeech, toParagraphs, transcriptText, wordCount } from "@/lib/recording/transcript";
import { makeRecordingInput, MAX_TOTAL_BYTES, recordingUploadInput } from "@/lib/validation";
import { firstIssue, type ActionResult } from "./actions/result";
import { appBudget, quotaFor, studentDay } from "./ai";
import { measureAudio } from "./audio-length";
import { createSignedUpload, readFile, recordingPath, removeFiles, removeRecording } from "./files";
import { syncNoteChunks } from "./passages";
import type { Repo } from "./repo/types";
import { getRepo, requireUser } from "./session";

// Notes from a recording (docs/design/screens/recording-notes.md). The browser uploads the audio
// to a one-time Storage path, then the /api/recording route calls makeRecordingNote: the audio is
// read back, checked by its bytes, deleted, sent to Groq's free Whisper, summed up by gpt-oss-120b,
// and saved as an ordinary note. Nothing of the audio is kept.

const MAX_NOTES_PER_SUBJECT = 500;
/** Measured lengths may run a little past the 10 minutes the browser stopped at. */
const LENGTH_SLACK_SEC = 15;

export type RecordingUpload = { mode: "supabase"; path: string; token: string } | { mode: "demo" };

/** Step 1: checks the quota and space, then hands out a one-time upload target for the audio. */
export async function startRecordingUpload(raw: unknown): Promise<ActionResult<{ upload: RecordingUpload; quota: Quota }>> {
  const parsed = recordingUploadInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, size } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  if (!(await repo.getSubject(subjectId))) return { ok: false, error: "Subject not found." };
  const quota = await quotaFor(repo, "audio");
  if (quota.left === 0) return { ok: false, error: `You've made ${quota.limit} notes from recordings today. More tomorrow.` };
  // One waiting recording per student (RN-2): the old one goes before a new target is handed out.
  await removeRecording(user);
  const stats = await repo.uploadStats(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
  if (stats.totalBytes + size > MAX_TOTAL_BYTES) return { ok: false, error: "You're out of storage space (100 MB). Delete some files first." };
  if (user.demo) return { ok: true, upload: { mode: "demo" }, quota };
  const signed = await createSignedUpload(user, recordingPath(user.id));
  return { ok: true, upload: { mode: "supabase", path: signed.path, token: signed.token }, quota };
}

export type RecordingResult =
  | { status: "made"; noteId: string; title: string; durationSec: number; words: number; summary: boolean; points: number; quota: Quota }
  | { status: "busy"; retryAfterSec: number | null; quota: Quota }
  | { status: "audio_limit"; leftSec: number; quota: Quota }
  | { status: "limit" | "allowance" | "failed" | "not_configured" | "no_speech" | "too_long" | "bad_file" | "missing" | "full" | "cancelled"; quota: Quota };

type Heard = { transcript: string; durationSec: number; summary: RecordingSummary | null };

/**
 * Step 2: transcribes the uploaded audio and saves the note. Quota: one go per new transcript,
 * reserved first and settled on save; refunded on failure, cancel or "no speech". The summary
 * failing still saves the note and uses the go. The audio's real length is measured here before
 * anything is sent (security review RN-1); transcripts aren't cached, so nothing of a recording
 * outlives its note (RN-4).
 */
export async function makeRecordingNote(raw: unknown, signal?: AbortSignal): Promise<ActionResult<{ result: RecordingResult }>> {
  const parsed = makeRecordingInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, name } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const subject = await repo.getSubject(subjectId);
  const path = recordingPath(user.id);
  const quota = () => quotaFor(repo, "audio");
  const result = async (r: Exclude<RecordingResult, { status: "made" } | { status: "busy" } | { status: "audio_limit" }>["status"]) => ({ ok: true as const, result: { status: r, quota: await quota() } as RecordingResult });

  // The audio is read once and deleted straight away, whatever happens next.
  const bytes = await readFile(user, path);
  await removeFiles(user, [path]);
  if (!subject) return { ok: false, error: "Subject not found." };
  if (!bytes || bytes.byteLength === 0) return result("missing");
  if (bytes.byteLength > RECORDING_MAX_BYTES) return result("too_long");
  const real = sniffAudio(bytes);
  if (!real) return result("bad_file");
  if ((await repo.listNotes(subjectId)).length >= MAX_NOTES_PER_SUBJECT) return result("full");
  // The real length, from the file (the browser's is only a hint): refused before any listening time is spent.
  const measured = await measureAudio(bytes, real);
  if (measured === null) return result("bad_file");
  if (measured > RECORDING_MAX_SEC + LENGTH_SLACK_SEC) return result("too_long");

  const mode = aiMode();
  if (mode === "off") return result("not_configured");
  const day = await studentDay(repo);
  if (!(await repo.reserveAi(day, "audio", DAILY_LIMITS.audio, DAILY_ATTEMPTS.audio))) return result("limit");
  // The day's listening time (6.9: 2 hours, short and long recordings together), by the measured length.
  const seconds = Math.ceil(measured);
  if (!(await repo.reserveAudioSeconds(day, seconds, AUDIO_SECONDS_PER_DAY))) {
    await repo.settleAi(day, "audio", false, 0, 0);
    const leftSec = Math.max(0, AUDIO_SECONDS_PER_DAY - (await repo.audioSecondsUsed(day)));
    return { ok: true, result: { status: "audio_limit", leftSec, quota: await quota() } };
  }
  let settled = false;
  let tokens = { input: 0, output: 0 };
  const settle = async (good: boolean) => {
    if (settled) return;
    settled = true;
    await repo.settleAi(day, "audio", good, tokens.input, tokens.output);
    // A failed try gives its listening time back too (nothing of it was kept).
    if (!good) await repo.refundAudioSeconds(day, seconds);
  };
  const refunded = async (status: Parameters<typeof result>[0]) => { await settle(false); return result(status); };
  try {
    const budget = appBudget(repo);
    let heard;
    try {
      heard = await runTranscription({ bytes, ext: real, prompt: `A university lecture or study recording about ${subject.name}.` }, budget, { signal, claimedSec: measured });
    } catch (e) {
      if (e instanceof AiCancelled) return await refunded("cancelled");
      throw e;
    }
    if (!heard.ok) {
      if (heard.reason === "busy") { await settle(false); return { ok: true, result: { status: "busy", retryAfterSec: heard.retryAfterSec, quota: await quota() } }; }
      return await refunded(heard.reason);
    }
    const durationSec = Math.max(1, Math.round(heard.transcript.durationSec || measured));
    // Groq heard more than we measured: it was listened to, so the go is used (RN-1).
    if (durationSec > RECORDING_MAX_SEC + LENGTH_SLACK_SEC) { await settle(true); return result("too_long"); }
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
    const value: Heard = { transcript, durationSec, summary };
    const noteId = await saveNote(repo, subjectId, name, value);
    await settle(true);
    return { ok: true, result: made(noteId, name, value, await quota()) };
  } finally {
    await settle(false);
  }
}

function made(noteId: string, name: string, v: Heard, quota: Quota): RecordingResult {
  return { status: "made", noteId, title: name, durationSec: v.durationSec, words: wordCount(v.transcript), summary: !!v.summary, points: v.summary?.points.length ?? 0, quota };
}

async function saveNote(repo: Repo, subjectId: string, name: string, v: Heard): Promise<string> {
  const doc = recordingDocument({ name, durationSec: v.durationSec, summary: v.summary, paragraphs: toParagraphs(v.transcript) });
  const { id } = await repo.createNote(subjectId);
  await repo.updateNote(id, { title: doc.title, contentJson: doc.contentJson, contentText: doc.contentText });
  await syncNoteChunks(repo, { id, subjectId, title: doc.title, contentText: doc.contentText });
  revalidatePath(`/subjects/${subjectId}`);
  return id;
}
