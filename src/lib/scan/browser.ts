"use client";
// Browser side of reading scans (scan-reading.md 3.2 and 4): photos are decoded, turned, scaled
// to 2,000 px and re-saved as JPEG (which drops camera metadata such as location); scanned PDF
// pages are drawn with the pdf.js build inside unpdf (no new dependency). A free pixel check
// spots blank pages before anything is sent.
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { uploadDemoPage, type UploadTarget } from "@/server/actions/scan";
import { BLANK_SAMPLE, looksBlank } from "./blank";
import { fitSize, type Rotation } from "./image";
import { JPEG_QUALITY, MAX_PAGE_IMAGE_BYTES, MAX_VISION_BYTES } from "./limits";

export type PreparedPicture = { blob: Blob; width: number; height: number; blank: boolean };
export type PhotoProblem = "heic" | "broken" | "too_big";

/** The tray's row copy for each photo problem (3.2). */
export const PHOTO_PROBLEM: Record<PhotoProblem, string> = {
  heic: "This browser can't open HEIC photos. Try Safari, or save the photo as a JPEG first.",
  broken: "We couldn't open this photo. Try taking it again.",
  too_big: "This photo is too big to upload. Try taking it again.",
};

const isHeic = (f: File | Blob) => /image\/hei[cf]/i.test(f.type) || ("name" in f && /\.hei[cf]$/i.test(f.name));

type Drawable = ImageBitmap | HTMLCanvasElement;

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** Draws `src` turned by `rotation` and scaled to fit 2,000 px. */
function drawTurned(src: Drawable, rotation: Rotation): HTMLCanvasElement {
  const { width, height } = fitSize(src.width, src.height, rotation);
  const c = canvasOf(width, height);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff"; // transparent PNGs become white paper, not black
  ctx.fillRect(0, 0, width, height);
  ctx.translate(width / 2, height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  const turned = rotation % 180 !== 0;
  const dw = turned ? height : width;
  const dh = turned ? width : height;
  ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  return c;
}

function blankOf(c: HTMLCanvasElement): boolean {
  const s = canvasOf(BLANK_SAMPLE, BLANK_SAMPLE);
  const ctx = s.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(c, 0, 0, BLANK_SAMPLE, BLANK_SAMPLE);
  return looksBlank(ctx.getImageData(0, 0, BLANK_SAMPLE, BLANK_SAMPLE).data, BLANK_SAMPLE, BLANK_SAMPLE);
}

const toJpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", q));

/** JPEG small enough for the reader (≤ 3 MB): lower quality first, then a smaller picture. */
async function encode(c: HTMLCanvasElement): Promise<Blob | null> {
  let canvas = c;
  for (let shrink = 0; shrink < 3; shrink++) {
    for (const q of [JPEG_QUALITY, 0.7, 0.55]) {
      const blob = await toJpeg(canvas, q);
      if (!blob) return null;
      if (blob.size <= MAX_VISION_BYTES) return blob;
      if (q === 0.55 && shrink === 2 && blob.size <= MAX_PAGE_IMAGE_BYTES) return blob;
    }
    const smaller = canvasOf(Math.max(1, Math.round(canvas.width * 0.75)), Math.max(1, Math.round(canvas.height * 0.75)));
    smaller.getContext("2d")!.drawImage(canvas, 0, 0, smaller.width, smaller.height);
    canvas = smaller;
  }
  return null;
}

/** A photo (or a stored page picture) turned, scaled and re-saved; or why it can't be used. */
export async function preparePicture(file: Blob, rotation: Rotation): Promise<PreparedPicture | { problem: PhotoProblem }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return { problem: isHeic(file) ? "heic" : "broken" };
  }
  try {
    const c = drawTurned(bitmap, rotation);
    const blob = await encode(c);
    if (!blob) return { problem: "too_big" };
    return { blob, width: c.width, height: c.height, blank: blankOf(c) };
  } catch {
    return { problem: "broken" };
  } finally {
    bitmap.close();
  }
}

/** Whether a stored picture looks blank (free check before a read). False when it can't be fetched. */
export async function pictureLooksBlank(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return false;
    const bitmap = await createImageBitmap(await res.blob());
    try {
      const c = canvasOf(bitmap.width, bitmap.height);
      c.getContext("2d")!.drawImage(bitmap, 0, 0);
      return blankOf(c);
    } finally {
      bitmap.close();
    }
  } catch {
    return false;
  }
}

/** A stored picture turned 90° more (the "Turn picture" menu item). */
export async function turnedPicture(url: string): Promise<PreparedPicture | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const out = await preparePicture(await res.blob(), 90);
    return "problem" in out ? null : out;
  } catch {
    return null;
  }
}

// ---- scanned PDFs ----------------------------------------------------------------------------

type PdfDoc = { numPages: number; getPage: (n: number) => Promise<PdfPage> };
type PdfPage = {
  getViewport: (o: { scale: number; rotation?: number }) => { width: number; height: number };
  render: (o: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: unknown }) => { promise: Promise<void> };
};

const docs = new Map<string, Promise<PdfDoc>>();

/** Opens the scanned PDF once per page view (fetched from the file's short-lived link). */
export function openPdf(sourceId: string, url: () => Promise<string | null>): Promise<PdfDoc> {
  let p = docs.get(sourceId);
  if (!p) {
    p = (async () => {
      const href = await url();
      if (!href) throw new Error("no url");
      const res = await fetch(href, { cache: "no-store" });
      if (!res.ok) throw new Error("fetch failed");
      const { getDocumentProxy } = await import("unpdf");
      return (await getDocumentProxy(new Uint8Array(await res.arrayBuffer()))) as unknown as PdfDoc;
    })();
    p.catch(() => docs.delete(sourceId));
    docs.set(sourceId, p);
  }
  return p;
}

/** One PDF page drawn as a picture (long side 2,000 px), turned as the student chose. */
export async function renderPdfPage(doc: PdfDoc, page: number, rotation: Rotation): Promise<PreparedPicture | null> {
  const p = await doc.getPage(page);
  const base = p.getViewport({ scale: 1, rotation });
  const scale = Math.min(4, 2000 / Math.max(base.width, base.height, 1));
  const viewport = p.getViewport({ scale, rotation });
  const c = canvasOf(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  await p.render({ canvas: c, canvasContext: ctx, viewport }).promise;
  const blob = await encode(c);
  return blob ? { blob, width: c.width, height: c.height, blank: blankOf(c) } : null;
}

// ---- upload ----------------------------------------------------------------------------------

/** Puts one picture at its upload target: straight to Storage (signed, one path) or through the demo action. */
export async function uploadPicture(sourceId: string, target: UploadTarget, blob: Blob, supabase: { url: string; key: string } | null): Promise<boolean> {
  try {
    if (target.token) {
      if (!supabase) return false;
      const sb = createSupabaseBrowserClient(supabase.url, supabase.key);
      const { error } = await sb.storage.from("sources").uploadToSignedUrl(target.path, target.token, blob, { contentType: "image/jpeg" });
      return !error;
    }
    const form = new FormData();
    form.set("sourceId", sourceId);
    form.set("page", String(target.page));
    form.set("path", target.path);
    form.set("file", new File([blob], `page-${target.page}.jpg`, { type: "image/jpeg" }));
    return (await uploadDemoPage(form)).ok;
  } catch {
    return false;
  }
}
