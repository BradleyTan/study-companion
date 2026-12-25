// Reading scans and handwritten notes (docs/design/screens/scan-reading.md): the numbers in one place.
// The daily page-read allowance itself is SCAN_PAGE_READS in src/lib/limits/ai.ts (with the other AI quotas).
export { SCAN_PAGE_READS } from "../limits/ai";

/** Photos in one set of notes (scan-reading.md 3.1). */
export const MAX_PHOTOS = 20;
/** One page picture after scaling (scan-reading.md 3.2). */
export const MAX_PAGE_IMAGE_BYTES = 10 * 1024 * 1024;
/** A whole photo set (the sources.size_bytes check in the database, the same as one lecture file). */
export const MAX_PHOTO_SET_BYTES = 25 * 1024 * 1024;
/**
 * Largest picture sent to the vision model. Groq takes base64 images up to 4 MB (about 3 MB of
 * bytes); the browser re-encodes anything bigger at a lower JPEG quality before uploading.
 */
export const MAX_VISION_BYTES = 3 * 1024 * 1024;
/** Recognised text per page, in characters (also the database check). */
export const PAGE_TEXT_MAX = 8000;
/** Pictures are scaled to at most this many pixels on the long side and saved as JPEG. */
export const IMAGE_LONG_SIDE = 2000;
export const JPEG_QUALITY = 0.85;
/** The name of a set of photos. */
export const PHOTO_NAME_MAX = 120;
/** Most pages a scanned source can have (the PDF page limit, and the database check). */
export const MAX_SCAN_PAGES = 500;
/** A reading run's lock is free again when its last page started this long ago. */
export const SCAN_LOCK_STALE_MS = 120_000;
/** The other window's run is checked this often (scan-reading.md 4.4). */
export const LOCKED_POLL_MS = 5_000;
