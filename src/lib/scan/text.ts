// The vision model's reply for one page, treated as untrusted plain text (scan-reading.md 0 and 10):
// validated with zod, stripped of control and direction-override characters, capped at 8,000
// characters, and only ever shown as text (never HTML or Markdown, never linkified). Text in a
// picture that looks like an instruction is just more text on the page.
import { z } from "zod";
import { PAGE_TEXT_MAX } from "./limits";

/** The reply we ask for: {"text": "..."} ("" when the page has no readable words). */
export const scanReply = z.object({ text: z.string().max(100_000) });

// C0 controls except tab and newline, DEL and C1 controls, zero-width and BOM, bidi overrides and
// isolates (which can make shown text read differently from what is stored), line/paragraph separators.
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\ufff9-\ufffb]/g;

/** A line without its trailing spaces and tabs. */
function trimLineEnd(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return end === line.length ? line : line.slice(0, end);
}

/**
 * One page's text, cleaned: newlines normalised, unsafe characters removed, trailing spaces
 * trimmed, runs of blank lines kept to one, at most `max` characters (cut at a line or word end
 * when there is one near the limit).
 */
export function cleanScanText(raw: string, max = PAGE_TEXT_MAX): string {
  let s = raw
    .replace(/\r\n?|\u2028|\u2029/g, "\n")
    .replace(UNSAFE, "")
    // Linear (security review SR-6): /[ \t]+$/gm backtracks quadratically on a long run of
    // spaces inside a line (100,000 spaces took 14 s of CPU).
    .split("\n").map(trimLineEnd).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (s.length > max) {
    const cut = s.slice(0, max);
    const at = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
    s = (at > max * 0.9 ? cut.slice(0, at) : cut).trimEnd();
  }
  return s;
}

/** What a page reply comes to: the cleaned text ("" = no words found), or null when unusable. */
export function normaliseScanReply(json: unknown): { text: string } | null {
  const parsed = scanReply.safeParse(json);
  if (!parsed.success) return null;
  const text = cleanScanText(stripFence(parsed.data.text));
  // Models sometimes answer an empty page with a placeholder instead of "".
  return { text: NO_TEXT.test(text) ? "" : text };
}

/** A whole reply wrapped in a ``` fence (some models do it inside the JSON string too). */
function stripFence(s: string): string {
  const m = /^\s*```[a-z]*\n([\s\S]*?)\n```\s*$/i.exec(s);
  return m ? m[1] : s;
}

const NO_TEXT = /^[([]?(no (readable )?(text|words)( found)?|blank( page)?|empty( page)?|none|n\/a)[.)\]]?$/i;

/**
 * Reads the reply text. JSON as asked; a fallback model that ignores JSON mode and answers with
 * the page's text alone is accepted as that text, but a broken JSON object is not.
 */
export function parseScanReply(text: string, parseJson: (t: string) => unknown): unknown {
  const json = parseJson(text);
  if (json !== null) return json;
  return text.trimStart().startsWith("{") ? null : { text };
}
