import "server-only";
// Reading scans and handwritten notes (scan-reading.md): what the scan page shows, and keeping a
// scanned source's passages and status in line with its pages. Server actions are in actions/scan.ts.
import { scanPageChunks } from "@/lib/scan/chunks";
import type { Rotation } from "@/lib/scan/image";
import { isScanSource, type PageStatus } from "@/lib/scan/run";
import { backfillSubjectEmbeddings } from "./embed";
import { signedImageUrls } from "./files";
import type { Repo, ScanPage, Source } from "./repo/types";
import type { CurrentUser } from "./session";

/** A page as the scan screen sees it: its text and a short-lived link to its picture. */
export type ScanPageView = {
  page: number;
  status: PageStatus;
  text: string;
  edited: boolean;
  /** Signed link (or the demo route); null when the page has no stored picture yet (scanned PDFs). */
  imageUrl: string | null;
  rotation: Rotation;
};

const demoImageUrl = (sourceId: string, p: ScanPage) => `/api/demo-page/${sourceId}/${p.page}?v=${(p.imageHash ?? p.imagePath ?? "").slice(-12)}`;

export async function pageViews(user: CurrentUser, sourceId: string, pages: ScanPage[]): Promise<ScanPageView[]> {
  const urls = await signedImageUrls(user, pages.flatMap((p) => (p.imagePath ? [p.imagePath] : [])));
  return pages.map((p) => ({
    page: p.page, status: p.status, text: p.text, edited: p.edited, rotation: p.rotation,
    imageUrl: p.imagePath ? (user.demo ? demoImageUrl(sourceId, p) : urls.get(p.imagePath) ?? null) : null,
  }));
}

export async function pageView(user: CurrentUser, sourceId: string, page: ScanPage): Promise<ScanPageView> {
  return (await pageViews(user, sourceId, [page]))[0];
}

/**
 * A scanned source's pages, creating the page rows of a scanned PDF the first time (files
 * uploaded before reading existed have none). Null when it isn't a scanned source.
 */
export async function scanPagesOf(repo: Repo, source: Source): Promise<ScanPage[] | null> {
  if (!isScanSource(source)) return null;
  let pages = await repo.listScanPages(source.id);
  if (!pages.length && source.kind === "pdf" && source.pageCount && source.pageCount <= 500) {
    await repo.ensureScanPages(source.id, source.pageCount);
    pages = await repo.listScanPages(source.id);
  }
  return pages;
}

/**
 * After a page's text changed: its passages (unchanged passages keep their ids, so cards and
 * mindmap topics stay linked), and the source's status ("ready" once any page has text, so the
 * pickers offer it; "no_text" again if none has).
 */
export async function syncPageText(repo: Repo, user: CurrentUser, source: Source, page: number, text: string): Promise<void> {
  await repo.replaceSourcePageChunks(source.id, source.subjectId, page, scanPageChunks(page, text));
  const pages = await repo.listScanPages(source.id);
  const ready = pages.some((p) => p.status === "read" && p.text.length > 0);
  await repo.updateSource(source.id, { extractStatus: ready ? "ready" : "no_text", extractError: null, pageCount: Math.max(pages.length, source.pageCount ?? 0), origin: "ocr" });
  // After the response, so the next page isn't kept waiting (best effort; chat backfills too).
  if (text && !user.demo) backfillSubjectEmbeddings(user.id, source.subjectId);
}
