// Podcast episodes (docs/design/screens/podcast.md): the script's shape, the server's fixed frame
// lines and the small pure helpers the shelf, the player and the server share.
import { splitSentences } from "../speech/sentences";

export type Speaker = "sam" | "jo";
/** frame = the server's fixed intro/outro; teach = cited explanation; ask = a question Jo asks. */
export type LineKind = "frame" | "teach" | "ask";
export type PageUnit = "page" | "slide";

export type PodcastCite = {
  /** null once the source is deleted (computed when the episode is shown). */
  chunkId: string | null;
  noteId: string | null;
  sourceId: string | null;
  title: string;
  page: number | null;
  unit: PageUnit;
  scan: boolean;
  /** At most 200 characters, really in the passage; kept for "Source deleted". */
  quote: string;
};

export type PodcastLine = { n: number; speaker: Speaker; kind: LineKind; text: string; cites: PodcastCite[] };

export type PodcastSource = {
  kind: "note" | "file";
  id: string;
  /** Copied when the episode was made, so a deleted source still shows its name. */
  title: string;
  unit: PageUnit;
  range: { from: number; to: number } | null;
  scan: boolean;
};

export const PODCAST_LENGTHS = ["quick", "standard"] as const;
export type PodcastLength = (typeof PODCAST_LENGTHS)[number];
/** About 3 and 6 minutes at 160 words a minute. */
export const TARGET_WORDS: Record<PodcastLength, number> = { quick: 450, standard: 900 };
export const LENGTH_LABEL: Record<PodcastLength, string> = { quick: "Quick · about 3 min", standard: "Standard · about 6 min" };

/** Host names and emoji are the app's, never the model's (podcast.md 2.2). */
export const PODCAST_HOSTS: Record<Speaker, { name: string; emoji: string; role: string }> = {
  sam: { name: "Sam", emoji: "🦉", role: "explains" },
  jo: { name: "Jo", emoji: "🐿️", role: "asks" },
};

export const WORDS_PER_MINUTE = 160;
export const LINE_MAX = 400;
export const ASK_MAX = 160;
export const QUOTE_MAX = 200;
/** Lines in an episode, frame lines included (the database checks it too). */
export const MAX_LINES = 100;
export const TITLE_MAX = 60;
export const RENAME_MAX = 80;
/** Fewer grounded teaching lines than this = "nothing to talk about" (the go is given back). */
export const MIN_TEACH_LINES = 6;
/** Episodes per subject (database trigger + action check). */
export const MAX_EPISODES_PER_SUBJECT = 50;
/** Gap before the first sentence of a line when the speaker changes. */
export const TURN_GAP_MS = 350;
/** Voice pitches when Sam and Jo share one voice (podcast.md 4.5). */
export const SAME_VOICE_PITCH: Record<Speaker, number> = { sam: 0.9, jo: 1.2 };

export const wordCount = (text: string) => (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) ?? []).length;

/** The four fixed lines the server adds around the model's script. */
export function frameLines(title: string, subjectName: string): { start: Omit<PodcastLine, "n">[]; end: Omit<PodcastLine, "n">[] } {
  const f = (speaker: Speaker, text: string): Omit<PodcastLine, "n"> => ({ speaker, kind: "frame", text, cites: [] });
  return {
    start: [f("sam", "Hi, I'm Sam."), f("jo", `And I'm Jo. Today we're talking through ${title}, from your ${subjectName} notes.`)],
    end: [f("sam", "That's the episode. Tap any line to hear it again."), f("jo", "Nice work listening. See you next time!")],
  };
}

/** The whole episode: frame lines around the body, numbered from 1. */
export function withFrames(body: Omit<PodcastLine, "n">[], title: string, subjectName: string): PodcastLine[] {
  const { start, end } = frameLines(title, subjectName);
  return [...start, ...body, ...end].map((l, i) => ({ ...l, n: i + 1 }));
}

export const totalWords = (lines: { text: string }[]) => lines.reduce((n, l) => n + wordCount(l.text), 0);

/** Words still to say from line index `from` (0-based) to the end. */
export const wordsFrom = (lines: { text: string }[], from: number) => totalWords(lines.slice(Math.max(0, from)));

/** Whole minutes of listening at a speed, at least 1. */
export const minutesOf = (words: number, rate = 1) => Math.max(1, Math.round(words / (WORDS_PER_MINUTE * rate)));

/** "About 6 min". */
export const aboutMinutes = (words: number) => `About ${minutesOf(words)} min`;

/** "about 4 min left" (rounded up) or "under a minute left". */
export function timeLeftText(wordsLeft: number, rate = 1): string {
  const min = wordsLeft / (WORDS_PER_MINUTE * rate);
  return min < 1 ? "under a minute left" : `about ${Math.ceil(min)} min left`;
}

/** "Line 12 of 46 · about 4 min left" (`line` is 1-based). */
export const progressText = (line: number, total: number, wordsLeft: number, rate = 1) => `Line ${line} of ${total} · ${timeLeftText(wordsLeft, rate)}`;

/** "46 lines · about 6 min". */
export const readyText = (total: number, words: number) => `${total} ${total === 1 ? "line" : "lines"} · about ${minutesOf(words)} min`;

/** The shelf summary: "3 episodes · about 17 min of listening". */
export function shelfSummary(episodes: { wordCount: number }[]): string {
  const n = episodes.length;
  const words = episodes.reduce((t, e) => t + e.wordCount, 0);
  return `${n} ${n === 1 ? "episode" : "episodes"} · about ${minutesOf(words)} min of listening`;
}

/** The subject tile's sub-line ("3 episodes", "Listen to your notes"). */
export const tileLine = (count: number) => (count === 0 ? "Listen to your notes" : `${count} ${count === 1 ? "episode" : "episodes"}`);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "made today", "made yesterday", "made Tuesday" (within 7 days), then "made 12 Dec" (local time). */
export function madeWhen(iso: string, now = Date.now()): string {
  const made = new Date(iso);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date(now)) - startOf(made)) / 86_400_000);
  if (days <= 0) return "made today";
  if (days === 1) return "made yesterday";
  if (days < 7) return `made ${DAYS[made.getDay()]}`;
  return `made ${made.getDate()} ${MONTHS[made.getMonth()]}`;
}

const rangeText = (unit: PageUnit, r: { from: number; to: number }) => (r.from === r.to ? `${unit} ${r.from}` : `${unit}s ${r.from}–${r.to}`);

/** One source as written after its name: ", pages 1–12" (whole files and notes: nothing). */
export const sourceRangeText = (s: Pick<PodcastSource, "unit" | "range">) => (s.range ? `, ${rangeText(s.unit, s.range)}` : "");

/** "Lecture 3.pdf, page 12" / "Cell structure (note)": a citation's label and accessible name. */
export function citeLabel(c: Pick<PodcastCite, "noteId" | "title" | "page" | "unit">): string {
  if (c.noteId) return `${c.title} (note)`;
  return c.page ? `${c.title}, ${c.unit} ${c.page}` : c.title;
}

/** Sources for an accessible name: "Lecture 3.pdf, pages 1–12 and Cell structure". */
export function sourcesSpoken(sources: Pick<PodcastSource, "title" | "unit" | "range">[]): string {
  const parts = sources.map((s) => `${s.title}${sourceRangeText(s)}`);
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The title the model gave, made safe (plain, ≤ 60 characters, no quotes or emoji), or the fallback. */
export function cleanTitle(raw: unknown, fallback: string): string {
  const t = typeof raw === "string" || typeof raw === "number" ? stripUnsafe(String(raw)) : "";
  const plain = t.replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u200d\ufe0f]/gu, "").replace(/["“”„«»'‘’`*_#]/g, "").replace(/\s+/g, " ").trim().replace(/[.:;,!-]+$/, "").trim();
  const clipped = clipWords(plain, TITLE_MAX);
  return /[\p{L}\p{N}]/u.test(clipped) ? clipped : clipWords(fallback, TITLE_MAX) || "Your podcast";
}

// Control, zero-width and bidi characters, and half an emoji.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export const stripUnsafe = (s: string) => s.replace(UNSAFE, " ");

/** Cut to `max` characters at a word when possible, never through an emoji. */
export function clipWords(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  let cut = t.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trim();
}

/** How long a sentence may take before the player calls it stalled: words ÷ 1.5 a second ÷ speed + 5 s. */
export const stallMs = (text: string, rate = 1) => Math.round(((wordCount(text) / 1.5) / rate + 5) * 1000);

/** A spoken piece of a line: one sentence, tagged with its line number (`part`) and speaker. */
export type LineSegment = { text: string; start: number; end: number; part: string; speaker: Speaker; gapBefore?: number };

/**
 * Each line split into sentences for the shared speech controller (podcast.md 4.3). The first
 * sentence of a line gets a 350 ms gap when the speaker changes; none within a line.
 */
export function lineSegments(lines: Pick<PodcastLine, "n" | "speaker" | "text">[], lang = "en"): LineSegment[] {
  const out: LineSegment[] = [];
  let prev: Speaker | null = null;
  for (const l of lines) {
    const parts = splitSentences(l.text, lang);
    const list = parts.length ? parts : [{ text: l.text, start: 0, end: l.text.length }];
    list.forEach((s, i) => out.push({ ...s, part: String(l.n), speaker: l.speaker, ...(i === 0 && prev !== null && prev !== l.speaker ? { gapBefore: TURN_GAP_MS } : {}) }));
    prev = l.speaker;
  }
  return out;
}

/** Index of the first segment of line `n` (1-based); 0 when there is none. */
export function firstSegmentOf(segments: { part?: string }[], n: number): number {
  const i = segments.findIndex((s) => s.part === String(n));
  return i < 0 ? 0 : i;
}
