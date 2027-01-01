import "server-only";
import { revalidatePath } from "next/cache";
import { fitPassages } from "@/lib/ai/prompts";
import { AiCancelled, aiMode } from "@/lib/ai/providers";
import { runAiTask } from "@/lib/ai/run";
import { summaryTask, toPassages, windowSummaryTask } from "@/lib/ai/tasks";
import { runTranscription } from "@/lib/ai/transcribe";
import { chunkPages } from "@/lib/extract/chunk";
import {
  AUDIO_SECONDS_PER_DAY, DAILY_ATTEMPTS, DAILY_LIMITS, FILE_PARTS_WAITING, JOB_MAX_BYTES, PART_BYTES_SLACK, PART_MAX_BYTES, PART_MAX_SEC, PART_SLACK_SEC, PART_TRIES, RECORDING_DRIVER_STALE_MS, RECORDING_JOB_STALE_MS, RECORDING_LONG_MAX_SEC,
  RECORDING_MAX_BYTES, RECORDING_TARGETS_PER_DAY, SUMMARY_MAX_CHARS, SUMMARY_WINDOW_PARTS, type Quota,
} from "@/lib/limits/ai";
import { sniffAudio } from "@/lib/recording/audio";
import type { RecordingSummary } from "@/lib/recording/doc";
import { appendPart, asLongDoc, longDocText, longIntro, startLongDoc, transcriptOf, withIntro, withSummary, type LongDoc, type LongNoteState, type PartOutcome } from "@/lib/recording/long";
import { partStarts } from "@/lib/recording/split";
import { hasSpeech, toParagraphs, transcriptText, wordCount } from "@/lib/recording/transcript";
import { recordingJobInput, recordingPartInput, recordingPartUploadedInput, recordingPartUploadInput, startRecordingJobInput } from "@/lib/validation";
import { firstIssue, type ActionResult } from "./actions/result";
import { appBudget, quotaFor, studentDay } from "./ai";
import { measureAudio } from "./audio-length";
import { createSignedUpload, readFile, recordingPartPath, recordingPartSizes, removeFiles } from "./files";
import { syncNoteChunks } from "./passages";
import type { RecordingJob, Repo } from "./repo/types";
import { getRepo, requireUser, type CurrentUser } from "./session";

// Long recordings, up to 2 hours (docs/design/screens/recording-notes.md section 6). The browser
// cuts the recording into parts (never uploading the whole file) and uploads each to a one-time
// Storage path this module hands out after the checks. Then the tab that drives the job asks
// /api/recording/part for one part at a time: the part is read, measured on the server, sent to
// Groq's free Whisper, appended to the note and deleted. Every ~20 minutes are summed up with
// gpt-oss-20b; the final summary and key points are made by gpt-oss-120b from those.
//
// Quota: one recording go, reserved at the start and kept (given back only when the upload is
// cancelled), and the recording's whole length in listening seconds on the day it starts. Every
// request sent to the speech model is paid for, also one cancelled or stopped mid-way (spentSec,
// security review LR-S1): past the reserved length, a further try comes out of the day's listening
// time first, and only what was never sent is given back at the end. The app-wide Whisper budget is
// spent per request.

const MAX_NOTES_PER_SUBJECT = 500;
/** Measured lengths may run a little past what the browser said. */
const LENGTH_SLACK_SEC = 15;
const slackFor = (parts: number) => LENGTH_SLACK_SEC + 2 * parts;
/**
 * A job still uploading with no part asked for or finished for this long was left behind (the tab
 * closed). Long enough for a 24 MB part on a slow connection (QA LR-14).
 */
const UPLOAD_STALE_MS = 30 * 60_000;
/** A new long recording replaces an unfinished upload that has been quiet this long (QA LR-7). */
const UPLOAD_REPLACE_MS = 2 * 60_000;
/** How long one request may hold the current part (the route's limit is 300 s). */
const PART_LOCK_MS = 330_000;
/** While waiting for tomorrow's listening time the driving tab asks every 10 minutes, so it still holds the job (QA LR-16). */
const ALLOWANCE_DRIVER_STALE_MS = 11 * 60_000;
/** Longest note text the transcript may fill (the notes table allows 200,000 characters). */
const NOTE_TRANSCRIPT_CHARS = 180_000;
/** Demo mode and the no-key generator fake each part in about 2 seconds (6.1). */
const LOCAL_PART_MS = process.env.NODE_ENV === "test" ? 0 : 2000;
/** Short summary sentences kept per ~20-minute window. */
const WINDOW_SENTENCES = 10;

/** What the screens show about a job (no transcript, no audio). */
export type RecordingJobView = {
  id: string;
  subjectId: string;
  noteId: string | null;
  name: string;
  status: RecordingJob["status"];
  partCount: number;
  partsDone: number;
  totalSec: number;
  /** Audio left to write out (seconds): the time hint, since writing out takes about as long. */
  leftSec: number;
  /** Seconds until the next try when waiting (busy, or the day's listening time used up). */
  waitSec: number | null;
  waitReason: "busy" | "allowance" | null;
  /** The tab that holds it (to tell "this tab" from "another tab"), while it keeps asking for parts. */
  driver: string | null;
  /** Time left before it stops by itself when nobody drives it (6.7 "carry on within 18 h"). */
  staleInSec: number;
  /** "file": an uploaded file, whose later parts are uploaded just in time from the tab that has it. */
  source: RecordingJob["source"];
  partsUploaded: number;
  /** The uploaded file's name and size (to check it's the same file when it's chosen again). */
  fileName: string | null;
  fileSize: number | null;
  /** Each part's length as cut, to check a file chosen again cuts the same way. */
  partSecs: number[];
};

/** Whether the tab holding the job still counts as driving it (it asks less often while waiting for tomorrow). */
function driverFresh(job: RecordingJob, now: number): boolean {
  if (!job.driver || !job.drivenAt) return false;
  const allowanceWait = job.waitReason === "allowance" && !!job.waitUntil && Date.parse(job.waitUntil) > now;
  return now - Date.parse(job.drivenAt) < (allowanceWait ? ALLOWANCE_DRIVER_STALE_MS : RECORDING_DRIVER_STALE_MS);
}

export function jobView(job: RecordingJob, now = Date.now()): RecordingJobView {
  const starts = partStarts(job.partSecs);
  const doneSec = job.partsDone >= job.partCount ? job.totalSec : starts[job.partsDone] ?? 0;
  const wait = job.waitUntil ? Math.ceil((Date.parse(job.waitUntil) - now) / 1000) : 0;
  const fresh = driverFresh(job, now);
  return {
    id: job.id, subjectId: job.subjectId, noteId: job.noteId, name: job.name, status: job.status, partCount: job.partCount, partsDone: job.partsDone, totalSec: job.totalSec,
    leftSec: Math.max(0, Math.round(job.totalSec - doneSec)),
    waitSec: wait > 0 ? wait : null,
    waitReason: wait > 0 ? job.waitReason : null,
    driver: fresh ? job.driver : null,
    staleInSec: Math.max(0, Math.round((Date.parse(job.touchedAt) + RECORDING_JOB_STALE_MS - now) / 1000)),
    source: job.source, partsUploaded: job.partsUploaded, fileName: job.fileName, fileSize: job.fileSize, partSecs: job.partSecs,
  };
}

// ---- Loading, with the clean-up rules -------------------------------------------------------------

/**
 * The student's job, after the clean-up rules (6.8): an upload left behind is cancelled (its go and
 * listening time given back), and a job nobody has driven or continued for a day is stopped.
 */
export async function loadRecordingJob(repo: Repo, user: CurrentUser, now = Date.now()): Promise<RecordingJob | null> {
  const job = await repo.getRecordingJob();
  if (!job) return null;
  const quiet = now - Date.parse(job.touchedAt);
  if (job.status === "uploading" && quiet > UPLOAD_STALE_MS) { await cancelJob(repo, user, job); return null; }
  if (job.status !== "uploading" && quiet > RECORDING_JOB_STALE_MS) { await endJob(repo, (p) => removeFiles(user, p), user.id, job, "stale"); return null; }
  return job;
}

/**
 * Cancel while uploading: nothing saved, parts deleted, the go and the listening time given back.
 * The row goes first and only the call that deleted it gives anything back, so two page loads at
 * once can't refund twice (QA LR-4). `remove` deletes Storage paths.
 */
async function cancelJobWith(repo: Repo, remove: (paths: string[]) => Promise<void>, userId: string, job: RecordingJob): Promise<boolean> {
  if (!(await repo.deleteRecordingJob(job.id))) return false;
  const paths: string[] = [];
  for (let i = 0; i < job.partCount; i++) paths.push(recordingPartPath(userId, job.id, i));
  await remove(paths);
  await repo.settleAi(job.day, "audio", false, 0, 0);
  await repo.refundAudioSeconds(job.day, job.totalSec);
  return true;
}
const cancelJob = (repo: Repo, user: CurrentUser, job: RecordingJob) => cancelJobWith(repo, (p) => removeFiles(user, p), user.id, job);

/**
 * Stops a running job (the student's Stop, a day untouched, or its note deleted): the parts not yet
 * written out are deleted, the unheard listening time is given back, and the note keeps what was
 * written with its first line saying why. The go still counts (listening was used). `remove`
 * deletes Storage paths (the student's own client, or the secret key in the daily clean-up).
 */
export async function endJob(repo: Repo, remove: (paths: string[]) => Promise<void>, userId: string, job: RecordingJob, why: "stopped" | "stale" | "note_gone"): Promise<boolean> {
  // Only the call that deleted the row goes on (QA LR-3, LR-4): one refund, one note write.
  if (!(await repo.deleteRecordingJob(job.id))) return false;
  const paths: string[] = [];
  for (let i = job.partsDone; i < job.partCount; i++) paths.push(recordingPartPath(userId, job.id, i));
  await remove(paths);
  // Only what was never sent to the speech model goes back (LR-S1): a part with Groq when Stop was pressed is paid for.
  await repo.refundAudioSeconds(job.day, Math.max(0, job.totalSec - job.spentSec));
  if (why === "note_gone" || !job.noteId) return true;
  const note = await repo.getNote(job.noteId);
  if (!note) return true;
  const state: LongNoteState = why === "stale"
    ? { kind: "stale", done: job.partsDone, total: job.partCount }
    : { kind: "stopped", writtenSec: job.partsDone >= job.partCount ? job.totalSec : partStarts(job.partSecs)[job.partsDone] ?? 0 };
  await saveDoc(repo, note.id, note.subjectId, note.title, withIntro(asLongDoc(note.contentJson), longIntro(job.name, job.totalSec, state)));
  return true;
}

async function saveDoc(repo: Repo, noteId: string, subjectId: string, title: string, doc: LongDoc) {
  const contentText = longDocText(doc);
  await repo.updateNote(noteId, { title, contentJson: doc as unknown as Record<string, unknown>, contentText });
  await syncNoteChunks(repo, { id: noteId, subjectId, title, contentText });
}

const safeRevalidate = (path: string) => { try { revalidatePath(path); } catch { /* outside a request (the daily clean-up) */ } };

// ---- Starting: checks, then upload targets -------------------------------------------------------

export type JobStart =
  | { status: "started"; job: RecordingJobView; quota: Quota }
  | { status: "job_running"; job: RecordingJobView; quota: Quota }
  | { status: "audio_limit"; leftSec: number; quota: Quota }
  | { status: "limit" | "full" | "too_long"; quota: Quota };

/** Listening seconds left today (6.9). */
export async function audioLeftSec(repo: Repo, day?: string): Promise<number> {
  return Math.max(0, AUDIO_SECONDS_PER_DAY - (await repo.audioSecondsUsed(day ?? (await studentDay(repo)))));
}

/**
 * "Make notes" on a long recording: checks the one-at-a-time rule, the notes cap, the length, the
 * day's listening time and the recording go, then starts the job. The parts come next, one upload
 * target each (recordingPartUpload).
 */
export async function startRecordingJob(raw: unknown): Promise<ActionResult<{ result: JobStart }>> {
  const parsed = startRecordingJobInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, name, parts, source } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  if (!(await repo.getSubject(subjectId))) return { ok: false, error: "Subject not found." };
  const quota = () => quotaFor(repo, "audio");
  const result = (r: JobStart) => ({ ok: true as const, result: r });

  let running = await loadRecordingJob(repo, user);
  // An upload nobody has carried on with for a couple of minutes (a closed dialog or tab) gives way
  // to the new recording, with its go and listening time given back (QA LR-7).
  if (running && running.status === "uploading" && Date.now() - Date.parse(running.touchedAt) > UPLOAD_REPLACE_MS) {
    await cancelJob(repo, user, running);
    running = await loadRecordingJob(repo, user);
  }
  if (running) return result({ status: "job_running", job: jobView(running), quota: await quota() });
  if ((await repo.listNotes(subjectId)).length >= MAX_NOTES_PER_SUBJECT) return result({ status: "full", quota: await quota() });
  // The browser's lengths are hints (QA LR-1): each is capped at a part's most, and every part is measured.
  const partSecs = parts.map((p) => Math.round(Math.min(p.sec, PART_MAX_SEC + PART_SLACK_SEC) * 10) / 10);
  const totalSec = Math.ceil(partSecs.reduce((s, p) => s + p, 0));
  const totalBytes = parts.reduce((s, p) => s + p.size, 0);
  // A recording made here has all its parts in Storage at once, so it's capped; a file's parts go up just in time (LR-11).
  if (totalSec > RECORDING_LONG_MAX_SEC + LENGTH_SLACK_SEC || (source === "recorded" && totalBytes > JOB_MAX_BYTES)) return result({ status: "too_long", quota: await quota() });
  const claimed = Math.min(totalSec, RECORDING_LONG_MAX_SEC);

  const day = await studentDay(repo);
  if ((await quota()).left === 0) return result({ status: "limit", quota: await quota() });
  if (!(await repo.reserveAudioSeconds(day, claimed, AUDIO_SECONDS_PER_DAY))) return result({ status: "audio_limit", leftSec: await audioLeftSec(repo, day), quota: await quota() });
  if (!(await repo.reserveAi(day, "audio", DAILY_LIMITS.audio, DAILY_ATTEMPTS.audio))) {
    await repo.refundAudioSeconds(day, claimed);
    return result({ status: "limit", quota: await quota() });
  }
  try {
    const job = await repo.createRecordingJob({
      subjectId, name, day, partSecs, totalSec: claimed, totalBytes, source,
      fileName: source === "file" ? parsed.data.fileName ?? null : null, fileSize: source === "file" ? parsed.data.fileSize ?? null : null,
    });
    return result({ status: "started", job: jobView(job), quota: await quota() });
  } catch (e) {
    await repo.settleAi(day, "audio", false, 0, 0);
    await repo.refundAudioSeconds(day, claimed);
    if (e instanceof Error && e.message === "recording job exists") {
      const other = await repo.getRecordingJob();
      if (other) return result({ status: "job_running", job: jobView(other), quota: await quota() });
    }
    throw e;
  }
}

/** "done": that part is in Storage already (a retry after its confirmation got lost). */
export type PartUpload = { mode: "supabase"; path: string; token: string } | { mode: "demo" } | { mode: "done" };

/**
 * Whether part `index` may be uploaded at this stage. A recording made here uploads every part
 * before writing out starts. An uploaded file's parts go up just in time, with at most
 * FILE_PARTS_WAITING parts waiting in Storage (QA LR-11). Either way parts go up one at a time, in
 * order: the next target only once the server has seen the part before it (recordingPartUpload).
 */
export function partUploadAllowed(job: RecordingJob, index: number): boolean {
  if (index >= job.partCount) return false;
  if (job.source === "recorded") return job.status === "uploading";
  if (job.status === "summary") return false;
  return index >= job.partsDone && index < job.partsDone + FILE_PARTS_WAITING;
}

/**
 * What is really in Storage for the job (security review LR-S3): how many parts in a row, from
 * partsUploaded up to `upTo`, are there with audio; "too_big" when any part, or all of them together,
 * is bigger than the job may hold (a recording made here: what it said plus a little, at most
 * JOB_MAX_BYTES; a file: FILE_PARTS_WAITING parts); null when Storage can't be read.
 */
async function storedUpTo(user: CurrentUser, job: RecordingJob, upTo: number): Promise<number | "too_big" | null> {
  const sizes = await recordingPartSizes(user, job.id);
  if (!sizes) return null;
  const cap = job.source === "recorded" ? Math.min(JOB_MAX_BYTES, job.totalBytes + PART_BYTES_SLACK * job.partCount) : FILE_PARTS_WAITING * PART_MAX_BYTES;
  let total = 0;
  for (const size of sizes.values()) {
    if (size > PART_MAX_BYTES + PART_BYTES_SLACK) return "too_big";
    total += size;
  }
  if (total > cap) return "too_big";
  let n = job.partsUploaded;
  while (n < upTo && sizes.has(n)) n++;
  return n;
}

/** A part bigger than the job said: its audio is deleted and the job ends (cancelled while uploading, stopped after). */
async function stopTooBig(repo: Repo, user: CurrentUser, job: RecordingJob): Promise<{ ok: false; error: string }> {
  if (job.status === "uploading") await cancelJob(repo, user, job);
  else {
    await endJob(repo, (p) => removeFiles(user, p), user.id, job, "stopped");
    safeRevalidate(`/subjects/${job.subjectId}`);
  }
  return { ok: false, error: "This recording is bigger than it said, so we stopped it. Try again." };
}

const TARGET_WINDOW_MS = 24 * 3600_000;

/** A one-time upload target for one part of the student's job (see partUploadAllowed). */
export async function recordingPartUpload(raw: unknown): Promise<ActionResult<{ upload: PartUpload }>> {
  const parsed = recordingPartUploadInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { jobId, index } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const job = await repo.getRecordingJob();
  if (!job || job.id !== jobId || !partUploadAllowed(job, index)) return { ok: false, error: "This recording isn't uploading any more." };
  // One target at a time (LR-S3): part `index` only once every part before it is really in Storage,
  // within the job's size. Nothing is asked of Storage for the first part.
  let uploaded = job.partsUploaded;
  if (index > uploaded) {
    const stored = await storedUpTo(user, job, index);
    if (stored === "too_big") return stopTooBig(repo, user, job);
    uploaded = stored ?? uploaded;
    if (index > uploaded) return { ok: false, error: "The part before this one didn't upload. Try again." };
  }
  if (index < uploaded) return { ok: true, upload: { mode: "done" } };
  // A day's worth of signed targets at most, across jobs: a target lasts 2 hours and can't be taken back.
  if (!user.demo && (await repo.logRecordingTarget(new Date(Date.now() - TARGET_WINDOW_MS).toISOString())) > RECORDING_TARGETS_PER_DAY) {
    return { ok: false, error: "You've uploaded a lot of recording parts today. Try again tomorrow." };
  }
  await repo.updateRecordingJob(job.id, { partsUploaded: uploaded, touchedAt: new Date().toISOString() });
  if (user.demo) return { ok: true, upload: { mode: "demo" } };
  const signed = await createSignedUpload(user, recordingPartPath(user.id, job.id, index));
  return { ok: true, upload: { mode: "supabase", path: signed.path, token: signed.token } };
}

/**
 * A part's upload finished: once the server has seen it in Storage, within the job's size, it
 * counts as waiting (and the job as touched, LR-14). The browser's word alone isn't enough (LR-S3).
 */
export async function recordingPartUploaded(raw: unknown): Promise<ActionResult<{ partsUploaded: number }>> {
  const parsed = recordingPartUploadedInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const user = await requireUser();
  const repo = await getRepo();
  const job = await repo.getRecordingJob();
  const { index } = parsed.data;
  if (!job || job.id !== parsed.data.jobId || !partUploadAllowed(job, index)) return { ok: false, error: "This recording isn't uploading any more." };
  if (index < job.partsUploaded) return { ok: true, partsUploaded: job.partsUploaded };
  const stored = await storedUpTo(user, job, index + 1);
  if (stored === "too_big") return stopTooBig(repo, user, job);
  if (stored === null || stored < index + 1) return { ok: false, error: "That part didn't upload. Try again." };
  await repo.updateRecordingJob(job.id, { partsUploaded: stored, touchedAt: new Date().toISOString() });
  return { ok: true, partsUploaded: stored };
}

/** The recording's first parts are uploaded (all of them, or a file's first two): the note is made and writing out starts (6.5 step 3). */
export async function finishRecordingUpload(raw: unknown): Promise<ActionResult<{ job: RecordingJobView }>> {
  const parsed = recordingJobInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const user = await requireUser();
  const repo = await getRepo();
  const job = await repo.getRecordingJob();
  if (!job || job.id !== parsed.data.jobId) return { ok: false, error: "This recording isn't uploading any more." };
  if (job.status !== "uploading") return { ok: true, job: jobView(job) };
  // Every part of a recording made here, or a file's first two, must really be in Storage (LR-S3).
  const need = job.source === "file" ? Math.min(job.partCount, FILE_PARTS_WAITING) : job.partCount;
  let uploaded = job.partsUploaded;
  if (uploaded < need) {
    const stored = await storedUpTo(user, job, need);
    if (stored === "too_big") return stopTooBig(repo, user, job);
    uploaded = stored ?? uploaded;
  }
  if (uploaded < need) return { ok: false, error: "The recording didn't upload. Try again." };
  if ((await repo.listNotes(job.subjectId)).length >= MAX_NOTES_PER_SUBJECT) {
    await cancelJob(repo, user, job);
    return { ok: false, error: "A subject can hold up to 500 notes." };
  }
  const { title, doc } = startLongDoc(job.name, job.totalSec, job.partCount);
  const { id } = await repo.createNote(job.subjectId);
  await saveDoc(repo, id, job.subjectId, title, doc);
  const now = new Date().toISOString();
  if (!(await repo.updateRecordingJob(job.id, { status: "running", noteId: id, partsUploaded: uploaded, touchedAt: now }, { status: "uploading" }))) {
    await repo.deleteNote(id);
    return { ok: false, error: "This recording isn't uploading any more." };
  }
  safeRevalidate(`/subjects/${job.subjectId}`);
  return { ok: true, job: jobView({ ...job, status: "running", noteId: id, partsUploaded: uploaded, touchedAt: now }) };
}

/** Cancel or Stop while preparing or uploading (6.5): nothing saved, the go given back. */
export async function cancelRecordingJob(raw: unknown): Promise<ActionResult> {
  const parsed = recordingJobInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const user = await requireUser();
  const repo = await getRepo();
  const job = await repo.getRecordingJob();
  if (!job || job.id !== parsed.data.jobId) return { ok: true };
  if (job.status !== "uploading") return { ok: false, error: "It's already being written out. Use Stop instead." };
  await cancelJob(repo, user, job);
  return { ok: true };
}

/** Stop writing out (6.7): keeps what's written, deletes the rest of the recording. */
export async function stopRecordingJob(raw: unknown): Promise<ActionResult> {
  const parsed = recordingJobInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const user = await requireUser();
  const repo = await getRepo();
  const job = await repo.getRecordingJob();
  if (!job || job.id !== parsed.data.jobId) return { ok: true };
  if (job.status === "uploading") { await cancelJob(repo, user, job); return { ok: true }; }
  await endJob(repo, (p) => removeFiles(user, p), user.id, job, "stopped");
  safeRevalidate(`/subjects/${job.subjectId}`);
  return { ok: true };
}

/** What the dialog, the job strip and the note's status line need (6.5 to 6.9). */
export async function recordingState(): Promise<{ job: RecordingJobView | null; quota: Quota; audioLeftSec: number }> {
  const user = await requireUser();
  const repo = await getRepo();
  const job = await loadRecordingJob(repo, user);
  const [quota, left] = await Promise.all([quotaFor(repo, "audio"), audioLeftSec(repo)]);
  return { job: job && job.status !== "uploading" ? jobView(job) : null, quota, audioLeftSec: left };
}

/** Whether a note is being written out (read-only until it's finished, 6.6). */
export async function noteBeingWritten(repo: Repo, noteId: string): Promise<boolean> {
  const job = await repo.getRecordingJob();
  return !!job && job.noteId === noteId && job.status !== "uploading";
}

// ---- One part at a time ------------------------------------------------------------------------

export type PartResult =
  | { status: "progress"; job: RecordingJobView }
  | { status: "waiting"; job: RecordingJobView }
  | { status: "other_tab"; job: RecordingJobView }
  /** The next part isn't in Storage yet: the tab with the file uploads it (or the file is asked for again). */
  | { status: "need_part"; index: number; job: RecordingJobView }
  | { status: "done"; noteId: string; subjectId: string; title: string; durationSec: number; words: number; summary: boolean; points: number; quota: Quota }
  | { status: "stopped" | "gone" | "not_configured" };

const nextUtcDay = (now: number) => { const d = new Date(now); d.setUTCHours(24, 0, 0, 0); return d.toISOString(); };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

type NoteRef = { id: string; subjectId: string; title: string; contentJson: Record<string, unknown> };

/**
 * Writes out the next part of the student's job, asked by the tab that drives it. One tab at a
 * time: another tab's request gets "other_tab" while the first keeps asking. A part's audio is
 * deleted as soon as it's been written out (or can't be); it's kept only while nothing was heard
 * yet (Groq busy, the day's listening time used up) or for another try after a failure.
 */
export async function runRecordingPart(raw: unknown, signal?: AbortSignal): Promise<ActionResult<{ result: PartResult }>> {
  const parsed = recordingPartInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { jobId, driver, previous } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const out = (r: PartResult) => ({ ok: true as const, result: r });
  const now = Date.now();

  const job = await loadRecordingJob(repo, user, now);
  if (!job || job.id !== jobId || job.status === "uploading") return out({ status: "gone" });
  const staleBefore = new Date(now - (driverFresh(job, now) && job.waitReason === "allowance" ? ALLOWANCE_DRIVER_STALE_MS : RECORDING_DRIVER_STALE_MS)).toISOString();
  if (!(await repo.claimRecordingJob(job.id, driver, staleBefore, previous))) return out({ status: "other_tab", job: jobView(job, now) });
  const held: RecordingJob = { ...job, driver, drivenAt: new Date(now).toISOString() };
  if (aiMode() === "off") return out({ status: "not_configured" });

  // Waiting for Groq: nothing to do yet. Waiting for tomorrow's listening time with a tab open keeps the job alive (6.8).
  if (job.waitUntil && Date.parse(job.waitUntil) > now) {
    if (job.waitReason === "allowance") await repo.updateRecordingJob(job.id, { touchedAt: new Date(now).toISOString() });
    return out({ status: "waiting", job: jobView(held, now) });
  }

  const note = job.noteId ? await repo.getNote(job.noteId) : null;
  if (!note) {
    await endJob(repo, (p) => removeFiles(user, p), user.id, job, "note_gone");
    return out({ status: "stopped" });
  }
  const index = job.partsDone;
  const summarising = job.status === "summary" || index >= job.partCount;
  // An uploaded file's next part isn't there yet: nothing to lock or send.
  if (!summarising && index >= job.partsUploaded) return out({ status: "need_part", index, job: jobView(held, now) });

  // One request per part (QA LR-3): a second request for the same part (a duplicated tab, a retry
  // while the first is still with Groq) waits a moment and reports progress instead of sending it again.
  if (!(await repo.lockRecordingPart(job.id, index, new Date(now + PART_LOCK_MS).toISOString(), new Date(now).toISOString()))) {
    await sleep(2000, signal);
    return out({ status: "progress", job: jobView(held, now) });
  }
  const release = () => repo.updateRecordingJob(job.id, { partLockUntil: null }, { partsDone: index }).catch(() => false);
  try {
    if (summarising) return out(await finish(repo, held, note, signal));
    return out(await runPart(repo, user, held, note, index, now, signal));
  } finally {
    await release();
  }
}

/** Reads, measures and writes out part `index` (the caller holds its lock). */
async function runPart(repo: Repo, user: CurrentUser, job: RecordingJob, note: NoteRef, index: number, now: number, signal?: AbortSignal): Promise<PartResult> {
  const held = job;
  const out = (r: PartResult) => r;
  const startSec = partStarts(job.partSecs)[index] ?? 0;
  const path = recordingPartPath(user.id, job.id, index);
  const budget = appBudget(repo);
  const drop = () => removeFiles(user, [path]);
  const write = (outcome: PartOutcome, heardSec: number, text: string) => writePart(repo, held, note, { index, startSec, outcome, heardSec, text }, budget, signal);
  const retryLater = async (): Promise<PartResult> => {
    const tries = job.partTries + 1;
    if (tries >= PART_TRIES) { await drop(); return write({ kind: "failed" }, 0, ""); }
    await repo.updateRecordingJob(job.id, { partTries: tries, touchedAt: new Date().toISOString() });
    return { status: "progress", job: jobView({ ...held, partTries: tries }) };
  };

  const bytes = await readFile(user, path);
  if (!bytes || bytes.byteLength === 0) {
    // Missing or unreadable (QA LR-13). A file's part is asked for again from the tab with the file;
    // a recorded part gets the same 3 tries as a failed send before it's marked.
    if (job.source === "file") {
      await repo.updateRecordingJob(job.id, { partsUploaded: index, touchedAt: new Date().toISOString() }, { partsDone: index });
      return { status: "need_part", index, job: jobView({ ...held, partsUploaded: index }) };
    }
    return retryLater();
  }
  const real = sniffAudio(bytes);
  if (bytes.byteLength > RECORDING_MAX_BYTES || !real) { await drop(); return out(await write({ kind: "failed" }, 0, "")); }
  // The real length, measured before any listening time is spent (RN-1), and the total against the job (6.9).
  const measured = await measureAudio(bytes, real);
  if (measured === null) { await drop(); return out(await write({ kind: "failed" }, 0, "")); }
  if (measured > PART_MAX_SEC + PART_SLACK_SEC || job.heardSec + measured > job.totalSec + slackFor(job.partCount)) {
    await drop();
    return out(await write({ kind: "past" }, 0, ""));
  }

  // Paid for before it's sent (LR-S1), in one conditional update: a request that's cancelled or
  // stopped mid-way has still used the app's shared listening time. Past what the recording reserved
  // (tries after cancelled requests), each further try comes out of today's listening time first;
  // when that's used up too, the part is marked without being sent.
  const sec = Math.ceil(measured);
  const room = job.totalSec + slackFor(job.partCount) - job.spentSec;
  const extra = Math.min(sec, Math.max(0, sec - room));
  const today = extra > 0 ? await studentDay(repo) : job.day;
  if (extra > 0 && !(await repo.reserveAudioSeconds(today, extra, AUDIO_SECONDS_PER_DAY))) {
    await drop();
    return out(await write({ kind: "failed" }, 0, ""));
  }
  if (!(await repo.updateRecordingJob(job.id, { spentSec: job.spentSec + sec }, { partsDone: index, spentSec: job.spentSec }))) {
    if (extra > 0) await repo.refundAudioSeconds(today, extra);
    return { status: "progress", job: jobView(held) };
  }
  const spent: RecordingJob = { ...job, spentSec: job.spentSec + sec };
  /** Nothing was heard (Groq busy or out of allowance, or AI switched off): the seconds go back. */
  const unspend = async () => {
    await repo.updateRecordingJob(job.id, { spentSec: job.spentSec }, { partsDone: index, spentSec: spent.spentSec });
    if (extra > 0) await repo.refundAudioSeconds(today, extra);
  };

  let heard;
  try {
    heard = await runTranscription({ bytes, ext: real, prompt: "A university lecture or study recording." }, budget, { signal, claimedSec: measured });
  } catch (e) {
    if (!(e instanceof AiCancelled)) throw e;
    // The tab went away mid-request. It has used listening time (paid above), so it counts as a try.
    return out(await retryLater());
  }
  if (heard.ok && heard.model === "local" && LOCAL_PART_MS) await sleep(LOCAL_PART_MS, signal);
  if (!heard.ok) {
    if (heard.reason === "busy" || heard.reason === "allowance" || heard.reason === "not_configured") await unspend();
    if (heard.reason === "busy" || heard.reason === "allowance") {
      // Nothing was heard: the part waits for its turn (6.5 busy wait / used up for today).
      const waitUntil = heard.reason === "busy" ? new Date(now + Math.max(30, heard.retryAfterSec ?? 60) * 1000).toISOString() : nextUtcDay(now);
      const patch = { waitUntil, waitReason: heard.reason, touchedAt: new Date().toISOString() };
      await repo.updateRecordingJob(job.id, patch);
      return out({ status: "waiting", job: jobView({ ...held, ...patch }) });
    }
    if (heard.reason === "not_configured") return out({ status: "not_configured" });
    if (heard.reason === "bad_file") { await drop(); return out(await write({ kind: "failed" }, 0, "")); }
    return out(await retryLater());
  }
  await drop();
  const text = transcriptText(heard.transcript).slice(0, Math.floor(NOTE_TRANSCRIPT_CHARS / job.partCount));
  if (!hasSpeech(text)) return out(await write({ kind: "empty" }, measured, ""));
  return out(await write({ kind: "text", paragraphs: toParagraphs(text) }, measured, text));
}

/** Records one part as written out: the job moves on, the note gets the part, and every ~20 minutes a short summary. */
async function writePart(repo: Repo, job: RecordingJob, note: NoteRef, p: { index: number; startSec: number; outcome: PartOutcome; heardSec: number; text: string }, budget: ReturnType<typeof appBudget>, signal?: AbortSignal): Promise<PartResult> {
  const windowText = `${job.windowText} ${p.text}`.trim().slice(0, 40_000);
  const doneNow = p.index + 1;
  const last = doneNow >= job.partCount;
  const patch = {
    partsDone: doneNow, partTries: 0, heardSec: Math.min(8000, job.heardSec + Math.round(p.heardSec)), windowText, waitUntil: null, waitReason: null,
    touchedAt: new Date().toISOString(), status: last ? ("summary" as const) : ("running" as const),
  };
  // Only if no other request wrote this part meanwhile.
  if (!(await repo.updateRecordingJob(job.id, { ...patch, partLockUntil: null }, { partsDone: p.index }))) return { status: "progress", job: jobView(job) };
  // Stopped meanwhile (QA LR-5): the stop has written the note's first line; leave the note alone.
  const still = await repo.getRecordingJob();
  if (!still || still.id !== job.id) return { status: "stopped" };
  let doc = appendPart(asLongDoc(note.contentJson), { index: p.index, startSec: p.startSec, outcome: p.outcome });
  doc = withIntro(doc, longIntro(job.name, job.totalSec, { kind: "writing", done: doneNow, total: job.partCount }));
  await saveDoc(repo, note.id, note.subjectId, note.title, doc);
  safeRevalidate(`/subjects/${job.subjectId}`);
  let next: RecordingJob = { ...job, ...patch };
  if ((doneNow % SUMMARY_WINDOW_PARTS === 0 || last) && hasSpeech(windowText)) {
    // Kept for the next window when it can't be summed up now (cancelled by a reload, or the AI failed), QA LR-12.
    const sentences = await summariseWindow(windowText, budget, signal).catch(() => null);
    if (sentences?.length) {
      const summaries = [...job.summaries, ...sentences].slice(0, 80);
      await repo.updateRecordingJob(job.id, { windowText: "", summaries });
      next = { ...next, windowText: "", summaries };
    }
  }
  return { status: "progress", job: jobView(next) };
}

async function summariseWindow(text: string, budget: ReturnType<typeof appBudget>, signal?: AbortSignal): Promise<string[] | null> {
  const chunks = chunkPages([text], { paged: false });
  const picked = fitPassages(chunks.map((c, i) => ({ id: `w-${i}`, text: c.text, page: null })), SUMMARY_MAX_CHARS);
  const res = await runAiTask(windowSummaryTask(toPassages(picked)), budget, { signal });
  if (!res.ok) return null;
  return [...res.value.overview, ...res.value.points].slice(0, WINDOW_SENTENCES);
}

/** After the last part: the summary and key points (gpt-oss-120b), above "What was said" (6.5, section 4). */
async function finish(repo: Repo, job: RecordingJob, note: NoteRef, signal?: AbortSignal): Promise<PartResult> {
  const budget = appBudget(repo);
  let doc = asLongDoc(note.contentJson);
  const transcript = transcriptOf(doc);
  // From the ~20-minute summaries, or (when none could be made) an even sample of the transcript.
  // A window that couldn't be summed up (LR-12) is still in windowText: its words go in as they are.
  const leftover = job.summaries.length && hasSpeech(job.windowText) ? chunkPages([job.windowText], { paged: false }).map((c, i) => ({ id: `w-${i}`, text: c.text, page: null })) : [];
  const source = job.summaries.length
    ? [...job.summaries.map((s, i) => ({ id: `s-${i}`, text: s, page: null })), ...leftover]
    : chunkPages([transcript], { paged: false }).map((c, i) => ({ id: `t-${i}`, text: c.text, page: null }));
  let summary: RecordingSummary | null = null;
  let tokens = { input: 0, output: 0 };
  // A bounded number of tries at the summary (LR-S2): each is counted before it's sent, and a
  // cancelled one still counts, so asking and cancelling can't spend the app's AI requests.
  // After PART_TRIES the note is finished without a summary.
  if (hasSpeech(transcript) && source.length && job.partTries < PART_TRIES) {
    if (!(await repo.updateRecordingJob(job.id, { partTries: job.partTries + 1, touchedAt: new Date().toISOString() }, { partsDone: job.partsDone, partTries: job.partTries }))) {
      return { status: "progress", job: jobView(job) };
    }
    try {
      const res = await runAiTask(summaryTask(toPassages(fitPassages(source, SUMMARY_MAX_CHARS))), budget, { signal });
      if (res.ok) { summary = { overview: res.value.overview, points: res.value.points }; tokens = { input: res.inputTokens, output: res.outputTokens }; }
    } catch (e) {
      if (e instanceof AiCancelled) return { status: "progress", job: jobView({ ...job, partTries: job.partTries + 1 }) };
      throw e;
    }
  }
  // The job row goes first, and only the request that deleted it settles (QA LR-3).
  if (!(await repo.deleteRecordingJob(job.id))) return { status: "gone" };
  if (summary) doc = withSummary(doc, summary);
  doc = withIntro(doc, longIntro(job.name, job.totalSec, { kind: "done", summarised: !!summary }));
  await saveDoc(repo, note.id, note.subjectId, note.title, doc);
  await repo.settleAi(job.day, "audio", true, tokens.input, tokens.output);
  // Listening time reserved but never sent (a shorter recording than the browser said, parts that
  // couldn't be read) goes back; everything sent to the speech model stays paid for (LR-S1).
  await repo.refundAudioSeconds(job.day, Math.max(0, job.totalSec - job.spentSec));
  safeRevalidate(`/subjects/${job.subjectId}`);
  return {
    status: "done", noteId: note.id, subjectId: job.subjectId, title: job.name, durationSec: job.heardSec || job.totalSec, words: wordCount(transcript),
    summary: !!summary, points: summary?.points.length ?? 0, quota: await quotaFor(repo, "audio"),
  };
}

// ---- The daily clean-up (cron, secret key) ----------------------------------------------------

/**
 * Stops every long recording nobody has driven or continued for a day (6.8), for all students:
 * leftover parts deleted, the note keeps what was written. `repoFor` gives a repo pinned to a
 * student; `remove` deletes Storage paths with the secret key. Returns how many were stopped.
 */
export async function sweepStaleRecordingJobs(
  stale: () => Promise<{ userId: string }[]>,
  repoFor: (userId: string) => Repo,
  remove: (paths: string[]) => Promise<void>,
): Promise<number> {
  let stopped = 0;
  for (const { userId } of await stale()) {
    const repo = repoFor(userId);
    const job = await repo.getRecordingJob();
    if (!job) continue;
    const quiet = Date.now() - Date.parse(job.touchedAt);
    if (job.status === "uploading" ? quiet <= UPLOAD_STALE_MS : quiet <= RECORDING_JOB_STALE_MS) continue;
    const done = job.status === "uploading" ? await cancelJobWith(repo, remove, userId, job) : await endJob(repo, remove, userId, job, "stale");
    if (done) stopped++;
  }
  return stopped;
}

/** The student's long recording once writing out has started (null while uploading, or with none), for pages. */
export async function currentJobView(repo: Repo, user: CurrentUser): Promise<RecordingJobView | null> {
  const job = await loadRecordingJob(repo, user).catch(() => null);
  return job && job.status !== "uploading" ? jobView(job) : null;
}
