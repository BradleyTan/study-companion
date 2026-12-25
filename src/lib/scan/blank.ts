// The free pixel check (scan-reading.md section 1): a page that looks blank is skipped before it is
// sent to the model, so it uses no read. Runs in the browser on a small copy of the picture.

/** Side of the small grey copy the check looks at. */
export const BLANK_SAMPLE = 64;

/**
 * Whether RGBA pixels look like an empty page: almost no pixel differs much from the page's own
 * background (the median brightness). Lenient on purpose: a faint page is sent to the model
 * (which may find no words, also free), never silently skipped.
 */
export function looksBlank(rgba: ArrayLike<number>, width: number, height: number): boolean {
  const n = width * height;
  if (!n || rgba.length < n * 4) return false;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3] / 255;
    // Transparent pixels count as white paper.
    lum[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) * a + 255 * (1 - a);
  }
  const sorted = Float32Array.from(lum).sort();
  const background = sorted[Math.floor(n / 2)];
  let ink = 0;
  for (let i = 0; i < n; i++) if (Math.abs(lum[i] - background) > 40) ink++;
  return ink / n < 0.003;
}
