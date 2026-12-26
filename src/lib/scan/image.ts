// Page pictures: what the server accepts (checked from the bytes, never the name or the browser's
// type) and the size maths the browser uses when it scales and turns a picture.
import { IMAGE_LONG_SIDE, MAX_PAGE_IMAGE_BYTES } from "./limits";

export type ImageMime = "image/jpeg" | "image/png" | "image/webp";

const startsWith = (b: Uint8Array, magic: number[], at = 0) => b.length >= at + magic.length && magic.every((x, i) => b[at + i] === x);

/** The picture's real type from its first bytes: JPEG, PNG or WebP, else null. */
export function detectImage(bytes: Uint8Array): ImageMime | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  // RIFF....WEBP
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

export type ImageCheck = { ok: true; mime: ImageMime } | { ok: false; error: "missing" | "too_big" | "not_image" };

/** A stored page picture is usable: present, not empty, at most 10 MB, and really a JPEG, PNG or WebP. */
export function checkPageImage(bytes: Uint8Array | null): ImageCheck {
  if (!bytes || bytes.byteLength === 0) return { ok: false, error: "missing" };
  if (bytes.byteLength > MAX_PAGE_IMAGE_BYTES) return { ok: false, error: "too_big" };
  const mime = detectImage(bytes);
  return mime ? { ok: true, mime } : { ok: false, error: "not_image" };
}

export type Rotation = 0 | 90 | 180 | 270;

/** "Turn": 90° clockwise. */
export function nextRotation(r: number): Rotation {
  return ((((Math.round(r / 90) * 90) % 360) + 360 + 90) % 360) as Rotation;
}

/**
 * Size of a picture scaled to at most `longSide` on its long side (never enlarged), after turning
 * it by `rotation` (90 and 270 swap width and height). Whole pixels, at least 1.
 */
export function fitSize(width: number, height: number, rotation: number = 0, longSide = IMAGE_LONG_SIDE): { width: number; height: number } {
  const turned = rotation % 180 !== 0;
  const w = turned ? height : width;
  const h = turned ? width : height;
  const scale = Math.min(1, longSide / Math.max(w, h, 1));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}
