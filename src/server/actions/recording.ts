"use server";
import { PART_MAX_BYTES, RECORDING_MAX_BYTES } from "@/lib/limits/ai";
import { recordingPartUploadInput } from "@/lib/validation";
import { quotaFor } from "../ai";
import { recordingPartPath, recordingPath } from "../files";
import { startRecordingUpload as start } from "../recording";
import * as jobs from "../recording-job";
import { store } from "../repo/demo";
import { getRepo, requireUser } from "../session";
import type { ActionResult } from "./result";

// Notes from a recording (recording-notes.md). Step 2 of a short recording, the transcription, is
// the /api/recording route (so Cancel can abort it); a long recording's parts are written out by
// /api/recording/part. These are the steps around them and the dialog's numbers.

/** Step 1: a one-time upload target for the audio, after the quota and space checks. */
export async function startRecordingUpload(raw: unknown) {
  return start(raw);
}

/** Demo mode only: the audio comes through the server action instead of Storage. */
export async function uploadDemoRecording(form: FormData): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.demo) return { ok: false, error: "Not available." };
  const file = form.get("file");
  if (!(file instanceof File)) return { ok: false, error: "That upload didn't go through. Try again." };
  if (file.size > RECORDING_MAX_BYTES) return { ok: false, error: "That file is over 25 MB." };
  store.files.set(recordingPath(user.id), new Uint8Array(await file.arrayBuffer()));
  return { ok: true };
}

/** Today's recordings left, for the dialog's chip. */
export async function recordingQuota() {
  return quotaFor(await getRepo(), "audio");
}

// ---- Long recordings (recording-notes.md section 6) ----------------------------------------------

export async function startRecordingJob(raw: unknown) {
  return jobs.startRecordingJob(raw);
}

export async function recordingPartUpload(raw: unknown) {
  return jobs.recordingPartUpload(raw);
}

/** Demo mode only: a part comes through the server action instead of Storage. */
export async function uploadDemoRecordingPart(form: FormData): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.demo) return { ok: false, error: "Not available." };
  const file = form.get("file");
  const parsed = recordingPartUploadInput.safeParse({ jobId: form.get("jobId"), index: Number(form.get("index")), size: file instanceof File ? file.size : 0 });
  if (!(file instanceof File) || !parsed.success || file.size > PART_MAX_BYTES) return { ok: false, error: "That upload didn't go through. Try again." };
  const job = await (await getRepo()).getRecordingJob();
  if (!job || job.id !== parsed.data.jobId || !jobs.partUploadAllowed(job, parsed.data.index)) return { ok: false, error: "This recording isn't uploading any more." };
  store.files.set(recordingPartPath(user.id, job.id, parsed.data.index), new Uint8Array(await file.arrayBuffer()));
  const done = await jobs.recordingPartUploaded({ jobId: job.id, index: parsed.data.index });
  return done.ok ? { ok: true } : done;
}

/** A part's signed upload finished (Supabase): it counts as waiting in Storage. */
export async function recordingPartUploaded(raw: unknown) {
  return jobs.recordingPartUploaded(raw);
}

export async function finishRecordingUpload(raw: unknown) {
  return jobs.finishRecordingUpload(raw);
}

export async function cancelRecordingJob(raw: unknown) {
  return jobs.cancelRecordingJob(raw);
}

export async function stopRecordingJob(raw: unknown) {
  return jobs.stopRecordingJob(raw);
}

/** The student's long recording (if any), recordings left today and listening time left. */
export async function recordingState() {
  return jobs.recordingState();
}
