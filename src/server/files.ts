import "server-only";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { store } from "./repo/demo";
import type { CurrentUser } from "./session";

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
  const db = await createSupabaseServerClient();
  await db.storage.from(BUCKET).remove(mine);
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
// <user>/recordings/<uploadId>.<ext>. The server deletes it straight after transcribing (success or
// not); anything older than RECORDING_STALE_MS (an upload nobody finished) goes on the next start.

export const RECORDING_STALE_MS = 30 * 60_000;

export function recordingPath(userId: string, uploadId: string, ext: string): string {
  return `${userId}/recordings/${uploadId}.${ext}`;
}

/** Removes the student's leftover recordings older than RECORDING_STALE_MS. */
export async function removeStaleRecordings(user: CurrentUser, now = Date.now()) {
  const prefix = `${user.id}/recordings/`;
  if (user.demo) {
    // Demo mode keeps no upload times: leftovers are simply cleared (one recording at a time).
    for (const k of [...store.files.keys()]) if (k.startsWith(prefix)) store.files.delete(k);
    return;
  }
  const db = await createSupabaseServerClient();
  const { data } = await db.storage.from(BUCKET).list(prefix.slice(0, -1), { limit: 100 });
  const old = (data ?? [])
    .filter((f) => f.name && (!f.created_at || now - Date.parse(f.created_at) > RECORDING_STALE_MS))
    .map((f) => `${prefix}${f.name}`);
  if (old.length) await db.storage.from(BUCKET).remove(old);
}
