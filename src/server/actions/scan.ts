"use server";
// Reading scans and handwritten notes (scan-reading.md). Public endpoints: every argument is
// checked with zod and every source and page must be the student's own.
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { inputHash } from "@/lib/ai/cache";
import { aiMode } from "@/lib/ai/providers";
import { runAiTask } from "@/lib/ai/run";
import { scanTask } from "@/lib/ai/scan";
import { DAILY_ATTEMPTS, DAILY_LIMITS, type Quota } from "@/lib/limits/ai";
import { checkPageImage, type ImageMime, type Rotation } from "@/lib/scan/image";
import { MAX_PAGE_IMAGE_BYTES, MAX_PHOTO_SET_BYTES, MAX_VISION_BYTES, SCAN_LOCK_STALE_MS } from "@/lib/scan/limits";
import { isScanSource } from "@/lib/scan/run";
import { cleanScanText, normaliseScanReply } from "@/lib/scan/text";
import {
  id as idSchema, MAX_TOTAL_BYTES, pageImageInput, pageRotationInput, pageTextInput, photoUploadInput, readPageInput, scanPageRef, scanRunInput, UPLOADS_PER_DAY,
} from "@/lib/validation";
import { appAllowanceLeft, appBudget, quotaFor, studentDay } from "../ai";
import { createSignedUpload, isPageImagePath, pageImagePath, readFile, removeFiles } from "../files";
import { store } from "../repo/demo";
import type { Repo, ScanPage, Source } from "../repo/types";
import { pageView, scanPagesOf, syncPageText, type ScanPageView } from "../scan";
import { getRepo, requireUser, type CurrentUser } from "../session";
import { firstIssue, type ActionResult } from "./result";

/** Where the browser puts one page picture: a signed upload (Supabase) or the demo action. */
export type UploadTarget = { page: number; path: string; token: string | null };

const MAX_CACHE_BYTES = 100_000;
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function ownScanSource(repo: Repo, sourceId: string): Promise<Source | null> {
  const source = await repo.getSource(sourceId);
  return source && isScanSource(source) ? source : null;
}

async function target(user: CurrentUser, sourceId: string, page: number): Promise<UploadTarget> {
  const path = pageImagePath(user.id, sourceId, page);
  if (user.demo) return { page, path, token: null };
  const signed = await createSignedUpload(user, path);
  return { page, path: signed.path, token: signed.token };
}

const revalidate = (subjectId: string, sourceId: string) => {
  revalidatePath(`/subjects/${subjectId}`);
  revalidatePath(`/subjects/${subjectId}/sources/${sourceId}`);
};

// ---- photo sets ------------------------------------------------------------------------------

/**
 * "New notes from photos" (scan-reading.md 3.3), step 1: check the limits (one upload against
 * "20 files per 24 h", the total size against the 100 MB storage limit), make the source and its
 * page rows, and hand out one upload target per photo.
 */
export async function startPhotoUpload(raw: unknown): Promise<ActionResult<{ sourceId: string; targets: UploadTarget[] }>> {
  const parsed = photoUploadInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, name, photos } = parsed.data;
  const total = photos.reduce((n, b) => n + b, 0);
  if (total > MAX_PHOTO_SET_BYTES) return { ok: false, error: "These photos are too big to upload together. Try fewer pages in this set." };
  const user = await requireUser();
  const repo = await getRepo();
  if (!(await repo.getSubject(subjectId))) return { ok: false, error: "Subject not found." };
  const stats = await repo.uploadStats(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
  if (stats.countSince >= UPLOADS_PER_DAY) return { ok: false, error: `You've uploaded ${UPLOADS_PER_DAY} files in the last 24 hours. Try again tomorrow.` };
  if (stats.totalBytes + total > MAX_TOTAL_BYTES) return { ok: false, error: "You're out of storage space (100 MB). Delete some files first." };

  const sourceId = crypto.randomUUID();
  await repo.recordUpload(total);
  // Its folder stands in for a file path (the pictures are in the page rows).
  await repo.createSource({ id: sourceId, subjectId, fileName: name, kind: "photos", sizeBytes: 0, storagePath: `${user.id}/${sourceId}/photos` });
  const targets = await Promise.all(photos.map((_, i) => target(user, sourceId, i + 1)));
  await repo.ensureScanPages(sourceId, photos.length, targets.map((t) => ({ page: t.page, path: t.path })));
  await repo.updateSource(sourceId, { pageCount: photos.length });
  revalidatePath(`/subjects/${subjectId}`);
  return { ok: true, sourceId, targets };
}

/** A fresh upload target for one page: a photo that didn't upload, a scanned PDF page's picture, or a turned picture. */
export async function pageUploadTarget(raw: unknown): Promise<ActionResult<{ target: UploadTarget }>> {
  const parsed = scanPageRef.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Page not found." };
  const user = await requireUser();
  const repo = await getRepo();
  const source = await ownScanSource(repo, parsed.data.sourceId);
  const row = source ? (await scanPagesOf(repo, source))?.find((p) => p.page === parsed.data.page) : undefined;
  if (!source || !row) return { ok: false, error: "Page not found." };
  // A signed upload can't cap the file below the bucket limit, and a picture that is uploaded but
  // never saved has no row counting it: so a new target needs the bytes really stored to be under
  // the 100 MB limit (security review SR-1).
  const stats = await repo.uploadStats(new Date().toISOString());
  if (stats.totalBytes >= MAX_TOTAL_BYTES) return { ok: false, error: "You're out of storage space (100 MB). Delete some files first." };
  const fresh = await target(user, source.id, row.page);
  // A photo that didn't upload (not checked yet): the new path becomes the page's picture, so
  // finishPhotoUpload checks the file that arrived, and whatever reached the old path is deleted.
  if (source.kind === "photos" && row.imageBytes === 0) {
    await repo.updateScanPage(source.id, row.page, { imagePath: fresh.path, imageHash: null });
    if (row.imagePath && row.imagePath !== fresh.path) await removeFiles(user, [row.imagePath]);
  }
  return { ok: true, target: fresh };
}

/** Demo mode only: a page picture's bytes come through the server instead of Storage. */
export async function uploadDemoPage(form: FormData): Promise<ActionResult> {
  const user = await requireUser();
  if (!user.demo) return { ok: false, error: "Not available." };
  const sourceId = String(form.get("sourceId") ?? "");
  const page = Number(form.get("page"));
  const path = String(form.get("path") ?? "");
  const file = form.get("file");
  if (!(file instanceof File) || !idSchema.safeParse(sourceId).success || !Number.isInteger(page) || !isPageImagePath(user.id, sourceId, page, path)) {
    return { ok: false, error: "This one didn't upload." };
  }
  if (file.size > MAX_PAGE_IMAGE_BYTES) return { ok: false, error: "This photo is too big to upload. Try taking it again." };
  if (!(await ownScanSource(await getRepo(), sourceId))) return { ok: false, error: "This one didn't upload." };
  store.files.set(path, new Uint8Array(await file.arrayBuffer()));
  return { ok: true };
}

/**
 * Step 2: check every stored picture (magic bytes, size). Pictures that didn't arrive are listed
 * so the tray can try them again; a file that isn't really a picture is deleted.
 */
export async function finishPhotoUpload(raw: unknown): Promise<ActionResult<{ missing: number[] }>> {
  const parsed = scanRunInput.pick({ sourceId: true }).safeParse(raw);
  if (!parsed.success) return { ok: false, error: "That upload didn't go through. Try again." };
  const user = await requireUser();
  const repo = await getRepo();
  const source = await repo.getSource(parsed.data.sourceId);
  if (!source || source.kind !== "photos") return { ok: false, error: "That upload didn't go through. Try again." };
  const pages = await repo.listScanPages(source.id);
  const missing: number[] = [];
  let total = 0;
  for (const p of pages) {
    // Already checked (an earlier finish): not downloaded again, so repeating this can't be used
    // to spend the shared Storage egress (security review SR-2).
    if (p.imagePath && p.imageBytes > 0 && p.imageHash) { total += p.imageBytes; continue; }
    const bytes = p.imagePath ? await readFile(user, p.imagePath) : null;
    const check = checkPageImage(bytes);
    if (!check.ok) {
      // Never keep a file we wouldn't have accepted.
      if (bytes && p.imagePath) await removeFiles(user, [p.imagePath]);
      missing.push(p.page);
      continue;
    }
    total += bytes!.byteLength;
    await repo.updateScanPage(source.id, p.page, { imageBytes: bytes!.byteLength, imageHash: sha256(bytes!) });
  }
  if (total > MAX_PHOTO_SET_BYTES) return { ok: false, error: "These photos are too big to upload together. Try fewer pages in this set." };
  await repo.updateSource(source.id, { sizeBytes: total, pageCount: pages.length, extractStatus: missing.length ? "pending" : "no_text", extractError: null });
  revalidate(source.subjectId, source.id);
  return { ok: true, missing };
}

/**
 * Saves a page picture uploaded to `path` (a scanned PDF page rendered in the browser, a photo
 * uploaded again, or a turned picture): checks it, swaps it in and deletes the old one.
 */
export async function savePageImage(raw: unknown): Promise<ActionResult<{ page: ScanPageView }>> {
  const parsed = pageImageInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Couldn't save the page picture. Try again." };
  const { sourceId, page, path, rotation } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const source = await ownScanSource(repo, sourceId);
  const row = source ? (await scanPagesOf(repo, source))?.find((p) => p.page === page) : undefined;
  if (!source || !row || !isPageImagePath(user.id, sourceId, page, path)) return { ok: false, error: "Page not found." };
  const bytes = await readFile(user, path);
  const check = checkPageImage(bytes);
  if (!check.ok) {
    if (bytes) await removeFiles(user, [path]);
    return { ok: false, error: check.error === "too_big" ? "This photo is too big to upload. Try taking it again." : "Couldn't save the page picture. Try again." };
  }
  const size = bytes!.byteLength;
  const stats = await repo.uploadStats(new Date().toISOString());
  // After the swap: the rows count the new picture instead of the old one, and Storage (which
  // already holds the new file) loses the old one. The larger of the two must fit (SR-1).
  const oldStored = row.imagePath && row.imagePath !== path ? row.imageBytes : 0;
  if (Math.max(stats.rowBytes - row.imageBytes + size, stats.storedBytes - oldStored) > MAX_TOTAL_BYTES) {
    await removeFiles(user, [path]);
    return { ok: false, error: "You're out of storage space (100 MB). Delete some files first." };
  }
  const saved = await repo.updateScanPage(sourceId, page, { imagePath: path, imageBytes: size, imageHash: sha256(bytes!), rotation });
  if (row.imagePath && row.imagePath !== path) await removeFiles(user, [row.imagePath]);
  if (source.kind === "photos") {
    const pages = await repo.listScanPages(sourceId);
    await repo.updateSource(sourceId, { sizeBytes: pages.reduce((n, p) => n + p.imageBytes, 0) });
  }
  revalidate(source.subjectId, sourceId);
  return saved ? { ok: true, page: await pageView(user, sourceId, saved) } : { ok: false, error: "Page not found." };
}

/** Turns a scanned PDF page that has no stored picture yet (the browser renders it turned). */
export async function setPageRotation(raw: unknown): Promise<ActionResult<{ page: ScanPageView }>> {
  const parsed = pageRotationInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Page not found." };
  const user = await requireUser();
  const repo = await getRepo();
  const source = await ownScanSource(repo, parsed.data.sourceId);
  if (!source || source.kind !== "pdf" || !(await scanPagesOf(repo, source))?.length) return { ok: false, error: "Page not found." };
  const saved = await repo.updateScanPage(source.id, parsed.data.page, { rotation: parsed.data.rotation as Rotation });
  return saved ? { ok: true, page: await pageView(user, source.id, saved) } : { ok: false, error: "Page not found." };
}

// ---- reading -----------------------------------------------------------------------------------

export type ReadPageResult =
  /** The page's text came back (`cached`: the same picture was read before, no read used). */
  | { status: "read"; page: ScanPageView; quota: Quota; cached: boolean }
  /** Blank (pixel check) or no words found: free. */
  | { status: "blank" | "no_words"; page: ScanPageView; quota: Quota }
  /** Already read (another window, or a retried request): nothing sent. */
  | { status: "already"; page: ScanPageView; quota: Quota }
  /** The service failed on this page: it is still waiting, no read used. */
  | { status: "missed"; quota: Quota }
  /** The page has no picture yet: the browser must upload one first. */
  | { status: "no_image"; quota: Quota }
  | { status: "limit" | "tries" | "allowance" | "not_configured"; quota: Quota }
  /** Another window is reading this source. */
  | { status: "locked"; quota: Quota };

/**
 * Reads one page (scan-reading.md 4.4: the open page asks for pages one at a time, which fits
 * serverless time limits and pauses when the student leaves). Quota (section 1): a page read
 * successfully uses one read; blank pages, pages with no words and failures give it back but
 * still count as a try; a picture read before is free (cached by its hash).
 */
export async function readScanPage(raw: unknown): Promise<ActionResult<{ result: ReadPageResult }>> {
  const parsed = readPageInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Page not found." };
  const { sourceId, page, runId, again = false, blank = false } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const source = await ownScanSource(repo, sourceId);
  const row = source ? (await scanPagesOf(repo, source))?.find((p) => p.page === page) : undefined;
  if (!source || !row) return { ok: false, error: "Page not found." };
  const quota = () => quotaFor(repo, "scan");
  const done = async (status: "read" | "blank" | "no_words" | "already", saved: ScanPage, extra: { cached?: boolean } = {}): Promise<ActionResult<{ result: ReadPageResult }>> => {
    const view = await pageView(user, sourceId, saved);
    const q = await quota();
    revalidate(source.subjectId, sourceId);
    return { ok: true, result: status === "read" ? { status, page: view, quota: q, cached: !!extra.cached } : { status, page: view, quota: q } };
  };

  if (!(await repo.claimScanRun(sourceId, runId, new Date(Date.now() - SCAN_LOCK_STALE_MS).toISOString()))) {
    return { ok: true, result: { status: "locked", quota: await quota() } };
  }
  if (row.status !== "waiting" && !again) return done("already", row);
  if (blank && row.status === "waiting") {
    const saved = await repo.updateScanPage(sourceId, page, { status: "blank", text: "", edited: false, readAt: new Date().toISOString() });
    if (source.origin !== "ocr") await repo.updateSource(sourceId, { origin: "ocr" });
    return done("blank", saved ?? row);
  }
  if (!row.imagePath) return { ok: true, result: { status: "no_image", quota: await quota() } };
  const imagePath = row.imagePath;
  const missed = async (): Promise<ActionResult<{ result: ReadPageResult }>> => ({ ok: true, result: { status: "missed", quota: await quota() } });
  // Each picture download is Supabase egress (5 GB a month on the free plan), so a page picture
  // is only downloaded to be sent, after a read is reserved; the cache is found by the hash saved
  // when the picture was checked (security review SR-2). A picture never checked (a photo set
  // whose finish step didn't run) is checked once here and its size and hash saved.
  let image: { bytes: Uint8Array; mime: ImageMime } | null = null;
  let size = row.imageBytes;
  let hash = row.imageHash;
  if (!hash || size <= 0) {
    const bytes = await readFile(user, imagePath);
    const check = checkPageImage(bytes);
    if (!check.ok) return missed();
    image = { bytes: bytes!, mime: check.mime };
    size = bytes!.byteLength;
    hash = sha256(bytes!);
    await repo.updateScanPage(sourceId, page, { imageBytes: size, imageHash: hash });
  }
  if (size > MAX_VISION_BYTES) return missed();
  const key = inputHash("scan", [hash]);

  // The text a read brings: saved as the page's text, or (no words) the page marked as such.
  const apply = async (text: string): Promise<ScanPage> => {
    const now = new Date().toISOString();
    if (!text && again && row.status === "read") return row; // "Read again" found nothing: keep the old text
    const saved = await repo.updateScanPage(sourceId, page, text ? { status: "read", text, edited: false, readAt: now } : { status: "no_words", text: "", edited: false, readAt: now });
    await syncPageText(repo, user, source, page, text);
    return saved ?? row;
  };

  // The same picture read before: never pay twice ("Read again" asks the model afresh).
  const mode = aiMode();
  if (!again) {
    const cached = await repo.getAiCache("scan", key);
    const norm = cached && (cached.model !== "local" || mode === "local") ? normaliseScanReply(cached.output) : null;
    if (norm) {
      const saved = await apply(norm.text);
      return done(norm.text ? "read" : "no_words", saved, { cached: true });
    }
  }
  if (mode === "off") return { ok: true, result: { status: "not_configured", quota: await quota() } };

  const day = await studentDay(repo);
  if (!(await repo.reserveAi(day, "scan", DAILY_LIMITS.scan, DAILY_ATTEMPTS.scan))) {
    const used = await repo.aiUsageCount(day, "scan");
    return { ok: true, result: { status: used >= DAILY_LIMITS.scan ? "limit" : "tries", quota: await quota() } };
  }
  let settled = false;
  let tokens = { input: 0, output: 0 };
  try {
    if (!image) {
      const bytes = await readFile(user, imagePath);
      const check = checkPageImage(bytes);
      // Changed since it was checked (it can't be, short of a deleted and re-uploaded file): not sent.
      if (!check.ok || bytes!.byteLength > MAX_VISION_BYTES || sha256(bytes!) !== hash) return missed();
      image = { bytes: bytes!, mime: check.mime };
    }
    const out = await runAiTask(scanTask(image, page), appBudget(repo));
    if (!out.ok) {
      // "allowance" means every provider answered 429. While the app's own daily budget still has
      // room that is a per-minute limit (about two pages a minute on the free plan), not the day's
      // allowance: the page reader is busy, try again in a few minutes (scan-reading.md 4.5).
      const reason = out.reason;
      if (reason === "failed" || (reason === "allowance" && (await appAllowanceLeft(repo, "scan")))) return { ok: true, result: { status: "missed", quota: await quota() } };
      return { ok: true, result: { status: reason, quota: await quota() } };
    }
    tokens = { input: out.inputTokens, output: out.outputTokens };
    if (JSON.stringify(out.raw).length <= MAX_CACHE_BYTES) await repo.putAiCache("scan", key, out.model, out.raw);
    const saved = await apply(out.value.text);
    // A page with no words gives the read back (it still counted as a try).
    await repo.settleAi(day, "scan", !!out.value.text, tokens.input, tokens.output);
    settled = true;
    return done(out.value.text ? "read" : "no_words", saved);
  } finally {
    if (!settled) await repo.settleAi(day, "scan", false, tokens.input, tokens.output);
  }
}

/** Frees the source's reading lock when a run ends or pauses. */
export async function endScanRun(raw: unknown): Promise<ActionResult> {
  const parsed = scanRunInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Not found." };
  const repo = await getRepo();
  if (!(await ownScanSource(repo, parsed.data.sourceId))) return { ok: false, error: "Not found." };
  await repo.releaseScanRun(parsed.data.sourceId, parsed.data.runId);
  return { ok: true };
}

/**
 * "Save page" (scan-reading.md 5): the student's text for a page. Never uses a read and is never
 * blocked by the allowance. Empty text makes the page blank. The page is re-split into passages;
 * passages whose text didn't change keep their ids.
 */
export async function savePageText(raw: unknown): Promise<ActionResult<{ page: ScanPageView }>> {
  const parsed = pageTextInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { sourceId, page } = parsed.data;
  const user = await requireUser();
  const repo = await getRepo();
  const source = await ownScanSource(repo, sourceId);
  const row = source ? (await scanPagesOf(repo, source))?.find((p) => p.page === page) : undefined;
  if (!source || !row) return { ok: false, error: "Couldn't save. Try again." };
  const text = cleanScanText(parsed.data.text);
  const saved = await repo.updateScanPage(sourceId, page, text ? { status: "read", text, edited: true } : { status: "blank", text: "", edited: false });
  if (!saved) return { ok: false, error: "Couldn't save. Try again." };
  await syncPageText(repo, user, source, page, text);
  revalidate(source.subjectId, sourceId);
  return { ok: true, page: await pageView(user, sourceId, saved) };
}
