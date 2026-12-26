// Podcast scripts (docs/design/screens/podcast.md 2.4): prompt and validation. Same approach as
// cards, quizzes, chat and study notes: the student's text goes in as defused data, the reply is
// shape-checked with zod, every passage ref is mapped through the server's own list (never an id
// from the model), and every teaching line must be grounded in the passages it cites. Lines that
// fail are dropped, never replaced.
import { z } from "zod";
import {
  ASK_MAX, cleanTitle, LINE_MAX, MAX_LINES, QUOTE_MAX, stripUnsafe, TARGET_WORDS, wordCount, type PodcastLength, type Speaker,
} from "../podcast/script";
import { contradictsPassage } from "./contradict";
import { DATA_RULES, defuse, passagesBlock } from "./prompts";
import { bestSentence, isGrounded, resolvePassage } from "./schemas";
import { clip, collapse, normaliseFront, overlap, words } from "./text";
import type { ChatMessage, Passage } from "./types";

/** How the conversation is written (podcast.md 2.4 "Prompt"). */
export const PODCAST_RULES = [
  "Write a natural back-and-forth between two hosts who are students on the same course, in the order the passages teach the material. \"sam\" explains. \"jo\" asks the short questions a confused student would ask (\"Wait, why does that matter?\"), and sometimes sums up (\"So it's like…?\"), which Sam then confirms or corrects.",
  "Sam speaks in plain, spoken sentences, one idea per line. No lists, headings, Markdown, emoji or stage directions. Keep numbers, units, names, formulas and technical terms exactly as the passages write them (H₂O, Ca²⁺, 10⁸, α-helix, −70 mV).",
  "Every line Sam says, and every line Jo says that isn't a question, comes from the passages: list the ids of the one or two passages it uses in \"passages\". A question from Jo may have an empty \"passages\" list. Every question is answered by Sam in the next line.",
  "Use only what the passages say: no made-up examples, analogies, history or facts beyond them. Don't talk about the lecture itself (slide or page numbers, the lecturer, course admin). Don't greet the listener or say goodbye: the app adds the intro and the outro.",
  "\"title\" names the topic in a few words (under 60 characters), such as \"Cell respiration\". Plain text, no quotes.",
].join("\n");

export function podcastMessages(passages: Passage[], subjectName: string, length: PodcastLength): ChatMessage[] {
  const target = TARGET_WORDS[length];
  return [
    {
      role: "system",
      content: [
        "You write short, friendly two-host study podcasts that teach a university student their own notes.",
        DATA_RULES,
        'JSON shape: {"title":"short title","lines":[{"speaker":"jo","text":"a short question?","passages":[]},{"speaker":"sam","text":"one spoken sentence or two","passages":["p1"]}]}',
        `"speaker" is "sam" or "jo", nothing else. Each line is under 400 characters. Aim for about ${target} words in all; fewer if the passages are short. Never pad.`,
        PODCAST_RULES,
      ].join("\n\n"),
    },
    {
      role: "user",
      // The subject name is the student's own text, so it goes in as quoted, defused data.
      content: `Subject (data): ${JSON.stringify(defuse(subjectName.slice(0, 60)))}\nLength (data): ${JSON.stringify(length)}\n\n${passagesBlock(passages)}\n\nWrite the podcast script for the passages above.`,
    },
  ];
}

const text = z.union([z.string(), z.number()]).transform(String);
const refs = z.union([z.array(z.union([z.string(), z.number()]).transform(String)).max(10), z.string(), z.number().transform(String), z.null()]).optional();

export const rawPodcast = z.object({
  title: text.nullish(),
  lines: z.array(z.object({ speaker: text, text, passages: refs }).loose()).max(300),
});

export type NormCite = { chunkId: string; quote: string };
export type NormLine = { speaker: Speaker; kind: "teach" | "ask"; text: string; cites: NormCite[]; /** Passage refs, for merging. */ refs: string[] };
export type NormalisedPodcast = {
  title: string;
  lines: NormLine[];
  /** Teaching lines kept (fewer than MIN_TEACH_LINES = "nothing to talk about"). */
  teach: number;
  words: number;
  /** Lines dropped by the checks (bad speaker, ungrounded, duplicate, unanswered, over the length). */
  dropped: number;
};

/** Markdown markers and a leading "Sam:" removed; control, zero-width and bidi characters gone. */
export function cleanLine(raw: string): string {
  let t = collapse(stripUnsafe(raw));
  t = t.replace(/^\s*(?:\*\*|__)?\s*(?:sam|jo)\s*(?:\*\*|__)?\s*[:：-]\s*/i, "");
  t = t.replace(/\[([^\]]{1,200})\]\((?:[^)\s]{1,500})\)/g, "$1");
  t = t.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d{1,2}[.)]\s+|>\s+)/, "");
  t = t.replace(/\*\*|__|~~|`+/g, "").replace(/(^|\s)[*_](\S[^*_]{0,200}?)[*_](?=\s|[.,!?;:]|$)/g, "$1$2");
  return clip(t, LINE_MAX);
}

const refList = (v: string | string[] | null | undefined): string[] => (v == null ? [] : Array.isArray(v) ? v : String(v).split(/[,;\s]+/)).map((r) => r.trim()).filter(Boolean);

/** Two lines say the same thing: same words once normalised, or 80% of the same content words. */
function nearDuplicate(a: string, b: string): boolean {
  if (normaliseFront(a) === normaliseFront(b)) return true;
  const wa = new Set(words(a));
  const wb = new Set(words(b));
  if (wa.size < 4 || wb.size < 4) return false;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / (wa.size + wb.size - both) >= 0.8;
}

const isAsk = (speaker: Speaker, t: string) => speaker === "jo" && /[?？]\s*$/.test(t) && t.length <= ASK_MAX;

/** A teaching line's cited passages (1–2 that we sent), if it is grounded in them; else null. */
function groundedCites(t: string, rawRefs: string[], passages: Passage[]): { cites: NormCite[]; refs: string[] } | null {
  const cited: Passage[] = [];
  for (const r of rawRefs) {
    const p = resolvePassage(r, passages);
    if (!p) return null; // a ref we didn't send: never trusted
    if (!cited.includes(p)) cited.push(p);
  }
  if (cited.length < 1 || cited.length > 2) return null;
  const joined = cited.map((p) => p.text).join("\n");
  if (!isGrounded(t, joined) || contradictsPassage(t, joined)) return null;
  return { cites: cited.map((p) => ({ chunkId: p.chunkId, quote: clip(quoteFor(p, t), QUOTE_MAX) })), refs: cited.map((p) => p.ref) };
}

/** The cited sentence, read paragraph by paragraph so a note's title line never joins its first sentence. */
function quoteFor(p: Passage, about: string): string {
  const picks = p.text.split(/\n\s*\n/).filter((para) => para.trim()).map((para) => bestSentence({ ...p, text: para }, about));
  return picks.reduce((best, s) => (overlap(s, about) > overlap(best, about) ? s : best), picks[0] ?? bestSentence(p, about));
}

/**
 * Validates and cleans the model's script (podcast.md 2.4 "Normaliser"). Null when the reply
 * isn't usable at all (wrong shape, or no teaching line survives); the server treats fewer than
 * MIN_TEACH_LINES teaching lines as "nothing to talk about".
 */
export function normalisePodcastWithStats(json: unknown, passages: Passage[], opts: { length: PodcastLength; fallbackTitle: string }): NormalisedPodcast | null {
  const parsed = rawPodcast.safeParse(json);
  if (!parsed.success) return null;
  let dropped = 0;

  // 1. Each line on its own: speaker, clean text, kind, grounding.
  const first: NormLine[] = [];
  for (const raw of parsed.data.lines) {
    const speaker = raw.speaker.trim().toLowerCase();
    if (speaker !== "sam" && speaker !== "jo") { dropped++; continue; }
    const t = cleanLine(raw.text);
    if (!/[\p{L}\p{N}]/u.test(t)) { dropped++; continue; }
    if (isAsk(speaker, t)) { first.push({ speaker, kind: "ask", text: t, cites: [], refs: [] }); continue; }
    const g = groundedCites(t, refList(raw.passages), passages);
    if (!g) { dropped++; continue; }
    first.push({ speaker, kind: "teach", text: t, ...g });
  }

  // 2. Near-duplicates dropped (against every line kept so far).
  const unique: NormLine[] = [];
  for (const l of first) {
    if (unique.some((u) => nearDuplicate(u.text, l.text))) { dropped++; continue; }
    unique.push(l);
  }

  // 3. Two lines in a row by one speaker are merged when the result is still one valid line.
  const merged: NormLine[] = [];
  for (const l of unique) {
    const prev = merged.at(-1);
    if (prev && prev.speaker === l.speaker && prev.kind === l.kind) {
      const joined = `${prev.text} ${l.text}`;
      const refsBoth = [...new Set([...prev.refs, ...l.refs])];
      const cites = [...prev.cites, ...l.cites.filter((c) => !prev.cites.some((p) => p.chunkId === c.chunkId))];
      const fits = joined.length <= LINE_MAX && (l.kind === "ask" ? joined.length <= ASK_MAX : refsBoth.length <= 2);
      if (fits) { merged[merged.length - 1] = { ...prev, text: joined, refs: refsBoth, cites }; continue; }
    }
    merged.push(l);
  }

  // 4. No unanswered questions: an ask must be followed by a Sam teaching line.
  const answered: NormLine[] = [];
  for (let i = merged.length - 1; i >= 0; i--) {
    const l = merged[i];
    const next = answered[0];
    if (l.kind === "ask" && !(next && next.speaker === "sam" && next.kind === "teach")) { dropped++; continue; }
    answered.unshift(l);
  }

  // 5. Over the length: cut at the last Sam teaching line before 1.3 × the target words.
  const limit = Math.round(TARGET_WORDS[opts.length] * 1.3);
  let lines = answered;
  if (lines.reduce((n, l) => n + wordCount(l.text), 0) > limit) {
    let total = 0;
    let cut = 0;
    lines.forEach((l, i) => {
      total += wordCount(l.text);
      if (total <= limit && l.speaker === "sam" && l.kind === "teach") cut = i + 1;
    });
    dropped += lines.length - cut;
    lines = lines.slice(0, cut);
  }
  // The episode holds at most 100 lines with the four frame lines.
  if (lines.length > MAX_LINES - 4) {
    let cut = MAX_LINES - 4;
    while (cut > 0 && !(lines[cut - 1].speaker === "sam" && lines[cut - 1].kind === "teach")) cut--;
    dropped += lines.length - cut;
    lines = lines.slice(0, cut);
  }

  const teach = lines.filter((l) => l.kind === "teach").length;
  if (teach === 0) return null;
  return {
    title: cleanTitle(parsed.data.title, opts.fallbackTitle),
    lines,
    teach,
    words: lines.reduce((n, l) => n + wordCount(l.text), 0),
    dropped,
  };
}
