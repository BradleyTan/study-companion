// Notes from a recording (recording-notes.md section 4): turning the speech model's reply into the
// note's text. Pure: no network, no database.

/** One piece of the speech model's verbose reply (Groq / OpenAI `verbose_json` segment). */
export type Segment = { start: number; end: number; text: string; noSpeechProb?: number; avgLogprob?: number };
export type Transcript = { text: string; durationSec: number; segments: Segment[] };

/** Fewer characters of words than this counts as "no speech" (the go is given back). */
export const MIN_TRANSCRIPT_CHARS = 20;
/** Longest transcript kept (10 minutes of fast speech is about 12,000 characters). */
export const TRANSCRIPT_MAX_CHARS = 30_000;
/** Paragraph length the transcript is split into, at sentence ends. */
export const PARAGRAPH_CHARS = 700;

/**
 * Phrases Whisper is known to invent over silence or music (from subtitle training data). A whole
 * segment that is only one of these, in a part the model itself thinks may be silence, is dropped.
 */
const SILENCE_PHRASES = [
  "thank you", "thanks for watching", "thank you for watching", "thanks for listening", "thank you for listening",
  "please subscribe", "subscribe", "bye", "you", "music", "applause", "silence", "subtitles by the amara.org community",
];

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Keeps the segments that are speech. A segment goes when the model is fairly sure it's silence
 * (no-speech probability over 0.6 with low confidence), or when it is only a stock "silence" phrase
 * and the model isn't confident in it.
 */
export function speechSegments(segments: Segment[]): Segment[] {
  return segments.filter((s) => {
    const words = bare(s.text);
    if (!words) return false;
    const nsp = s.noSpeechProb ?? 0;
    const lp = s.avgLogprob ?? 0;
    if (nsp > 0.6 && lp < -0.5) return false;
    if (SILENCE_PHRASES.includes(words) && (nsp > 0.2 || lp < -0.6)) return false;
    return true;
  });
}

/** Collapses whitespace and removes control characters; keeps the words as spoken. */
export function cleanText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The transcript text after dropping silence. With segments, it's rebuilt from the kept ones; a
 * reply without segments keeps its plain text. Repeated identical segments in a row (a Whisper
 * loop) are kept once.
 */
export function transcriptText(t: Transcript): string {
  if (!t.segments.length) return cleanText(t.text).slice(0, TRANSCRIPT_MAX_CHARS);
  const kept: string[] = [];
  for (const s of speechSegments(t.segments)) {
    const text = cleanText(s.text);
    if (kept.length && bare(kept[kept.length - 1]) === bare(text)) continue;
    kept.push(text);
  }
  return kept.join(" ").slice(0, TRANSCRIPT_MAX_CHARS);
}

/** Whether there are enough words to call it speech. */
export function hasSpeech(text: string): boolean {
  return bare(text).replace(/ /g, "").length >= MIN_TRANSCRIPT_CHARS;
}

/** Splits text into paragraphs of about PARAGRAPH_CHARS, at sentence ends (or spaces when a sentence runs on). */
export function toParagraphs(text: string, target = PARAGRAPH_CHARS): string[] {
  const sentences = text.match(/[^.!?。！？]+(?:[.!?。！？]+["')\]]*|$)\s*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  const out: string[] = [];
  let cur = "";
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ""; };
  for (const sentence of sentences) {
    // A run-on "sentence" far longer than a paragraph is broken at spaces.
    const pieces = sentence.length > target * 1.5 ? wrap(sentence, target) : [sentence];
    for (const piece of pieces) {
      if (cur && cur.length + piece.length + 1 > target) push();
      cur = cur ? `${cur} ${piece}` : piece;
    }
  }
  push();
  return out;
}

function wrap(s: string, target: number): string[] {
  const words = s.split(" ");
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur && cur.length + w.length + 1 > target) { out.push(cur); cur = ""; }
    cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

export const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);
