"use server";
import { RECORDING_MAX_BYTES } from "@/lib/limits/ai";
import { audioExtFromName } from "@/lib/recording/audio";
import { id as idSchema } from "@/lib/validation";
import { quotaFor } from "../ai";
import { recordingPath } from "../files";
import { startRecordingUpload as start } from "../recording";
import { store } from "../repo/demo";
import { getRepo, requireUser } from "../session";
import type { ActionResult } from "./result";

// Notes from a recording (recording-notes.md). Step 2, the transcription, is the /api/recording
// route (so Cancel can abort it); these are step 1 and the dialog's quota.

/** Step 1: a one-time upload target for the audio, after the quota and space checks. */
export async function startRecordingUpload(raw: unknown) {
  return start(raw);
}

/** Demo mode only: the audio comes through the server action instead of Storage. */
export async function uploadDemoRecording(form: FormData): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.demo) return { ok: false, error: "Not available." };
  const uploadId = String(form.get("uploadId") ?? "");
  const file = form.get("file");
  const ext = audioExtFromName(String(form.get("fileName") ?? ""));
  if (!(file instanceof File) || !ext || !idSchema.safeParse(uploadId).success) return { ok: false, error: "That upload didn't go through. Try again." };
  if (file.size > RECORDING_MAX_BYTES) return { ok: false, error: "That file is over 25 MB." };
  store.files.set(recordingPath(user.id, uploadId, ext), new Uint8Array(await file.arrayBuffer()));
  return { ok: true };
}

/** Today's recordings left, for the dialog's chip. */
export async function recordingQuota() {
  return quotaFor(await getRepo(), "audio");
}
