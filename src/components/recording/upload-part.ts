"use client";
// Uploading one part of a long recording (recording-notes.md 6.5): a one-time signed upload to
// Storage (Supabase), or the demo action. Used by the dialog (the first parts) and by the app
// shell's driver (an uploaded file's later parts, just in time).
import { AUDIO_MIME, type AudioExt } from "@/lib/recording/audio";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { recordingPartUpload, recordingPartUploaded, uploadDemoRecordingPart } from "@/server/actions/recording";

export type SupabasePublic = { url: string; key: string } | null;
/** Each part is uploaded up to 3 times (2 retries by itself, 6.5). */
export const UPLOAD_TRIES = 3;

async function uploadOnce(supabase: SupabasePublic, jobId: string, index: number, blob: Blob, ext: AudioExt): Promise<boolean> {
  const target = await recordingPartUpload({ jobId, index, size: blob.size }).catch(() => null);
  if (!target?.ok) return false;
  // Already in Storage and seen by the server (a retry after its confirmation got lost).
  if (target.upload.mode === "done") return true;
  if (target.upload.mode === "supabase") {
    if (!supabase) return false;
    const sb = createSupabaseBrowserClient(supabase.url, supabase.key);
    const { error } = await sb.storage.from("sources").uploadToSignedUrl(target.upload.path, target.upload.token, blob, { contentType: AUDIO_MIME[ext] });
    // A retry after an upload that did arrive: it's there already, which is fine.
    if (error && !/exists|duplicate/i.test(error.message)) return false;
    const done = await recordingPartUploaded({ jobId, index }).catch(() => null);
    return !!done?.ok;
  }
  const form = new FormData();
  form.set("file", blob, `part.${ext}`);
  form.set("jobId", jobId);
  form.set("index", String(index));
  const res = await uploadDemoRecordingPart(form).catch(() => null);
  return !!res?.ok;
}

/** Uploads part `index`, trying up to 3 times; false when it still didn't go (or `stopped()` says to give up). */
export async function uploadPart(supabase: SupabasePublic, jobId: string, index: number, blob: Blob, ext: AudioExt, stopped: () => boolean = () => false): Promise<boolean> {
  for (let t = 0; t < UPLOAD_TRIES && !stopped(); t++) {
    if (await uploadOnce(supabase, jobId, index, blob, ext)) return true;
  }
  return false;
}
