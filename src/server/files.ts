import "server-only";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { store } from "./repo/demo";
import type { CurrentUser } from "./session";
import { RECORDING_PART_MAX_AGE_MS, RECORDING_PLACEHOLDER_MS } from "@/lib/limits/ai";

const BUCKET = "sources";

export function storagePathFor(userId: string, sourceId: string, fileName: string) {
  const safe = fileName.normalize("NFKD").replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").slice(-120) || "file";
  return `${userId}/${sourceId}/${safe}`;
}

/**
 * Signed upload target so big files go straight from the browser to Storage (Vercel caps
 * request bodies at 4.5 MB). Students have no Storage insert policy, so this one-path URL,
 * created after the limits pass, is the only way a file gets in.
 */
export async function createSignedUpload(user: CurrentUser, path: string) {
  if (!path.startsWith(`${user.id}/`)) throw new Error("Bad upload path");
  const { data, error } = await createSupabaseAdminClient().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error) throw new Error(`createSignedUploadUrl: ${error.message}`);
  return { path: data.path, token: data.token };
}

export async function readFile(user: CurrentUser, path: string): Promise<Uint8Array | null> {
  if (!path.startsWith(`${user.id}/`)) return null;
  if (user.demo) return store.files.get(path) ?? null;
  const db = await createSupabaseServerClient();
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

export async function removeFiles(user: CurrentUser, paths: string[]) {
  const mine = paths.filter((p) => p.startsWith(`${user.id}/`));
  if (!mine.length) return;
  if (user.demo) return mine.forEach((p) => store.files.delete(p));
  // Recording audio is overwritten with an empty placeholder instead (security review LR-S3): a
  // signed upload target lasts 2 hours and never overwrites, so it can't put the audio back.
  const recordings = mine.filter((p) => p.startsWith(`${user.id}/recordings/`));
  if (recordings.length) await emptyRecordingFiles(recordings);
  const others = mine.filter((p) => !p.startsWith(`${user.id}/recordings/`));
  if (!others.length) return;
  const db = await createSupabaseServerClient();
  const { error } = await db.storage.from(BUCKET).remove(others);
  // Logged (never the paths' contents); the daily sweep catches a recording left behind.
  if (error) console.error("storage remove", error.message);
}

/**
 * Replaces recording audio with 0 bytes (secret key, upsert). No audio is kept, and the path stays
 * taken, so an old upload target can't fill it again; readers treat 0 bytes as missing. The daily
 * clean-up removes placeholders once every target that could have written there has run out.
 */
export async function emptyRecordingFiles(paths: string[]) {
  const db = createSupabaseAdminClient().storage.from(BUCKET);
  for (const path of paths) {
    const { error } = await db.upload(path, new Uint8Array(0), { upsert: true, contentType: "audio/wav" });
    if (error) console.error("storage placeholder", error.message);
  }
}

export async function signedDownloadUrl(user: CurrentUser, path: string, fileName: string): Promise<string | null> {
  if (!path.startsWith(`${user.id}/`)) return null;
  if (user.demo) return null;
  const db = await createSupabaseServerClient();
  const { data } = await db.storage.from(BUCKET).createSignedUrl(path, 60, { download: fileName });
  return data?.signedUrl ?? null;
}

// ---- Phase 2: page pictures of scanned PDFs and photo sets (scan-reading.md) ----------------
// They live in the same private bucket, in the source's own folder: <user>/<source>/page-<n>-<random>.jpg.
// A new random name for every upload, so a replaced picture never shows a stale cached copy.

export function pageImagePath(userId: string, sourceId: string, page: number): string {
  const rand = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${userId}/${sourceId}/page-${page}-${rand}.jpg`;
}

/** Whether `path` is a picture path this server would have made for that page. */
export function isPageImagePath(userId: string, sourceId: string, page: number, path: string): boolean {
  const prefix = `${userId}/${sourceId}/page-${page}-`;
  return path.startsWith(prefix) && /^[0-9a-f]{12}\.jpg$/.test(path.slice(prefix.length));
}

/** Short-lived links to page pictures (1 hour), by path. Demo mode has none (the caller uses /api/demo-page). */
export async function signedImageUrls(user: CurrentUser, paths: string[]): Promise<Map<string, string>> {
  const mine = paths.filter((p) => p.startsWith(`${user.id}/`));
  const out = new Map<string, string>();
  if (!mine.length || user.demo) return out;
  const db = await createSupabaseServerClient();
  for (let i = 0; i < mine.length; i += 100) {
    const { data } = await db.storage.from(BUCKET).createSignedUrls(mine.slice(i, i + 100), 3600);
    for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  }
  return out;
}

/** Removes everything in a source's folder (its file, or a photo set's and scanned PDF's page pictures). */
export async function removeSourceFolder(user: CurrentUser, sourceId: string) {
  const prefix = `${user.id}/${sourceId}/`;
  if (user.demo) {
    for (const k of [...store.files.keys()]) if (k.startsWith(prefix)) store.files.delete(k);
    return;
  }
  const db = await createSupabaseServerClient();
  for (let round = 0; round < 10; round++) {
    const { data } = await db.storage.from(BUCKET).list(prefix.slice(0, -1), { limit: 1000 });
    const names = (data ?? []).filter((f) => f.name).map((f) => `${prefix}${f.name}`);
    if (!names.length) return;
    await db.storage.from(BUCKET).remove(names);
    if (names.length < 1000) return;
  }
}

// ---- Notes from a recording (recording-notes.md): audio waits here only until it's written out --
// One path per student, <user>/recordings/current, so at most one recording (≤ 25 MB) is ever
// stored per student however many upload targets are asked for (security review RN-2): a signed
// upload never overwrites, and each new start removes the old file first. The server deletes it
// straight after reading it (success or not); the daily cron sweeps anything older than an hour.

export const RECORDING_STALE_MS = 60 * 60_000;

export function recordingPath(userId: string): string {
  return `${userId}/recordings/current`;
}

/**
 * Removes the student's waiting recording or its placeholder, if any, for real (before a new upload
 * target is handed out for the same path, which a placeholder would block).
 */
export async function removeRecording(user: CurrentUser) {
  const path = recordingPath(user.id);
  if (user.demo) { store.files.delete(path); return; }
  const db = await createSupabaseServerClient();
  const { error } = await db.storage.from(BUCKET).remove([path]);
  if (error) console.error("storage remove", error.message);
}

// Long recordings (recording-notes.md 6): each part waits at <user>/recordings/<job id>/part-NN only
// until it's written out. The job's folder goes when the job ends (done, stopped, or a day untouched).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function recordingPartPath(userId: string, jobId: string, index: number): string {
  if (!UUID.test(jobId) || !Number.isInteger(index) || index < 0 || index > 99) throw new Error("Bad part path");
  return `${userId}/recordings/${jobId}/part-${String(index).padStart(2, "0")}`;
}

/**
 * The size in Storage of each part of a job that holds audio (placeholders and missing parts left
 * out), by index: the server's own check of what was really uploaded (security review LR-S3).
 * Null when Storage can't be read.
 */
export async function recordingPartSizes(user: CurrentUser, jobId: string): Promise<Map<number, number> | null> {
  const folder = `${user.id}/recordings/${jobId}`;
  if (!UUID.test(jobId)) return null;
  const sizes = new Map<number, number>();
  const add = (name: string, size: number) => {
    const m = /^part-(\d{2})$/.exec(name);
    if (m && size > 0) sizes.set(Number(m[1]), size);
  };
  if (user.demo) {
    for (const [path, bytes] of store.files) if (path.startsWith(`${folder}/`)) add(path.slice(folder.length + 1), bytes.byteLength);
    return sizes;
  }
  try {
    const db = await createSupabaseServerClient();
    const { data, error } = await db.storage.from(BUCKET).list(folder, { limit: 100 });
    if (error) return null;
    for (const o of data ?? []) if (o.name && o.id) add(o.name, Number((o.metadata as { size?: number } | null)?.size ?? 0));
    return sizes;
  } catch {
    return null;
  }
}

/** Removes every recording file of the student for real (account deletion, LR-S4). */
export async function removeAllRecordings(user: CurrentUser) {
  const root = `${user.id}/recordings`;
  if (user.demo) {
    for (const k of [...store.files.keys()]) if (k.startsWith(`${root}/`)) store.files.delete(k);
    return;
  }
  const db = createSupabaseAdminClient().storage.from(BUCKET);
  const { data } = await db.list(root, { limit: 1000 });
  const paths: string[] = [];
  for (const o of data ?? []) {
    if (!o.name) continue;
    if (o.id) { paths.push(`${root}/${o.name}`); continue; }
    const { data: parts } = await db.list(`${root}/${o.name}`, { limit: 100 });
    for (const p of parts ?? []) if (p.name && p.id) paths.push(`${root}/${o.name}/${p.name}`);
  }
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db.remove(paths.slice(i, i + 100));
    if (error) console.error("storage remove", error.message);
  }
}

/** Removes parts [from, count) of a job (all of them by default). */
export async function removeRecordingParts(user: CurrentUser, jobId: string, count: number, from = 0) {
  const paths: string[] = [];
  for (let i = from; i < count; i++) paths.push(recordingPartPath(user.id, jobId, i));
  await removeFiles(user, paths);
}

/**
 * Daily sweep (RN-3), with the secret key: every student's waiting recording older than
 * RECORDING_STALE_MS (an upload nobody finished), and the parts of long recordings whose job is
 * gone (it ended but a delete failed). Parts of a job that still exists are left for the job:
 * stale jobs are stopped first (sweepStaleRecordingJobs), which deletes their parts. `liveJobs`
 * says which job ids still exist. Returns how many files were removed.
 */
export async function sweepStaleRecordings(now = Date.now(), liveJobs: (ids: string[]) => Promise<Set<string>> = liveJobIds): Promise<number> {
  const db = createSupabaseAdminClient().storage.from(BUCKET);
  let removed = 0;
  const remove = async (paths: string[]) => {
    if (!paths.length) return;
    const { error: rmError } = await db.remove(paths);
    if (rmError) throw new Error(`sweep remove: ${rmError.message}`);
    removed += paths.length;
  };
  type Obj = { created_at?: string | null; updated_at?: string | null; metadata?: Record<string, unknown> | null };
  const changedAt = (o: Obj) => o.updated_at ?? o.created_at;
  const placeholder = (o: Obj) => Number(o.metadata?.size ?? -1) === 0;
  // A placeholder (LR-S3) stays until every upload target that could have written there has run out.
  const since = (o: Obj, ms: number) => { const t = changedAt(o); return !t || now - Date.parse(t) > ms; };
  const old = (o: Obj) => since(o, placeholder(o) ? RECORDING_PLACEHOLDER_MS : RECORDING_STALE_MS);
  for (let offset = 0; offset < 100_000; offset += 1000) {
    const { data: folders, error } = await db.list("", { limit: 1000, offset });
    if (error) throw new Error(`sweep list: ${error.message}`);
    for (const f of folders ?? []) {
      if (!f.name || f.id) continue; // folders only (files have an id)
      const { data } = await db.list(`${f.name}/recordings`, { limit: 100 });
      const entries = data ?? [];
      // Files straight in recordings/ (the one-step upload).
      await remove(entries.filter((o) => o.name && o.id && old(o)).map((o) => `${f.name}/recordings/${o.name}`));
      // Folders in recordings/ are long recordings' parts: swept when their job is gone, and any part
      // older than a day whatever its job is doing (the privacy page's promise, QA LR-15). A file's part
      // swept while its job waits is simply asked for again; a recorded one is marked after 3 tries.
      const jobFolders = entries.filter((o) => o.name && !o.id && UUID.test(o.name)).map((o) => o.name);
      if (!jobFolders.length) continue;
      const live = await liveJobs(jobFolders);
      const dayOld = (o: Obj) => (placeholder(o) ? since(o, RECORDING_PLACEHOLDER_MS) : !o.created_at || now - Date.parse(o.created_at) > RECORDING_PART_MAX_AGE_MS);
      for (const job of jobFolders) {
        const { data: parts } = await db.list(`${f.name}/recordings/${job}`, { limit: 100 });
        const gone = !live.has(job);
        await remove((parts ?? []).filter((o) => o.name && o.id && (gone ? old(o) : dayOld(o))).map((o) => `${f.name}/recordings/${job}/${o.name}`));
      }
    }
    if (!folders || folders.length < 1000) break;
  }
  return removed;
}

async function liveJobIds(ids: string[]): Promise<Set<string>> {
  const { data, error } = await createSupabaseAdminClient().from("recording_jobs").select("id").in("id", ids);
  if (error) throw new Error(`sweep jobs: ${error.message}`);
  return new Set((data ?? []).map((r) => r.id as string));
}
