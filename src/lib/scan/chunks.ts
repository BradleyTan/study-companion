// A read page's passages. Each page is chunked on its own (page = N, like any PDF page), and its
// passages are numbered page × 1000 + i, so they sort in reading order across the source and
// re-chunking one page never renumbers another page's passages.
import { chunkPages, type Chunk } from "../extract/chunk";

/** Passages of one page's text ("" = none). */
export function scanPageChunks(page: number, text: string): Chunk[] {
  return chunkPages([text]).map((c, i) => ({ ...c, page, ordinal: page * 1000 + i }));
}
