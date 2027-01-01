// Notes from a recording (docs/design/screens/recording-notes.md section 4): the summary and key
// points of a transcript. Same approach as study notes: the transcript goes in as defused data,
// the reply is shape-checked with zod, every passage ref is mapped through the server's own list,
// and every sentence must be grounded in the passage it cites. Sentences that fail are dropped,
// never replaced.
import { z } from "zod";
import { contradictsPassage } from "./contradict";
import { DATA_RULES, passagesBlock } from "./prompts";
import { isGrounded, resolvePassage } from "./schemas";
import { clip, normaliseFront, overlap, sentences } from "./text";
import type { ChatMessage, Passage } from "./types";

export const SUMMARY_SENTENCE_MAX = 400;
export const SUMMARY_MAX_OVERVIEW = 4;
export const SUMMARY_MAX_POINTS = 8;

export const SUMMARY_RULES = [
  "The passages are a transcript of speech (a lecture, a talk or a student's voice note), written out by a speech-recognition model. It may contain filler words, repeats and misheard words.",
  "\"overview\": 2 to 4 sentences that sum up what the speaker explains, in the order they explain it. \"points\": 3 to 8 key points a student should remember (definitions, steps, causes and effects, examples, numbers, formulas, rules).",
  "Each sentence is complete, under 35 words, stands on its own and cites the one passage it comes from by its id in \"passage\". Reuse the speaker's own words for names, numbers, units and technical terms. Use only what the passages say: no outside knowledge, no guessing at misheard words.",
  "Leave out filler, greetings, course admin (\"see you next week\", \"the exam is on…\") and anything that isn't study content. Plain text only: no Markdown, LaTeX or HTML.",
  "If the passages hold no study content, reply {\"overview\":[],\"points\":[]}.",
].join("\n");

export function summaryMessages(passages: Passage[]): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You sum up a transcript of a university student's recording so they can revise from it.",
        DATA_RULES,
        'JSON shape: {"overview":[{"text":"one sentence","passage":"p1"}],"points":[{"text":"one sentence","passage":"p2"}]}',
        SUMMARY_RULES,
      ].join("\n\n"),
    },
    { role: "user", content: `${passagesBlock(passages)}\n\nSum up the transcript above.` },
  ];
}

const ref = z.union([z.string(), z.number()]).transform(String);
const text = z.union([z.string(), z.number()]).transform(String);
const item = z.union([text, z.object({ text, passage: ref.nullish() }).loose()]);
export const rawSummary = z.object({ overview: z.array(item).max(20).nullish(), points: z.array(item).max(40).nullish() });

export type Summary = { overview: string[]; points: string[]; dropped: number };

function passageFor(raw: string | null | undefined, about: string, passages: Passage[]): Passage | null {
  if (raw) return resolvePassage(raw, passages);
  let best: Passage | null = null;
  let score = 0;
  for (const p of passages) {
    const sc = overlap(about, p.text);
    if (sc > score) { score = sc; best = p; }
  }
  return best;
}

/** Validates and cleans the model's summary. Null when no overview sentence survives the checks. */
export function normaliseSummary(json: unknown, passages: Passage[]): Summary | null {
  const parsed = rawSummary.safeParse(json);
  if (!parsed.success) return null;
  let dropped = 0;
  const seen = new Set<string>();
  const keep = (list: z.infer<typeof item>[] | null | undefined, max: number): string[] => {
    const out: string[] = [];
    for (const raw of list ?? []) {
      const it = typeof raw === "string" ? { text: raw, passage: null } : raw;
      const s = clip(it.text, SUMMARY_SENTENCE_MAX);
      const key = normaliseFront(s);
      if (s.length < 12 || seen.has(key)) { dropped++; continue; }
      const p = passageFor(it.passage, s, passages);
      if (!p || !isGrounded(s, p.text) || contradictsPassage(s, p.text)) { dropped++; continue; }
      if (out.length >= max) break;
      seen.add(key);
      out.push(s);
    }
    return out;
  };
  const overview = keep(parsed.data.overview, SUMMARY_MAX_OVERVIEW);
  const points = keep(parsed.data.points, SUMMARY_MAX_POINTS);
  if (!overview.length) return null;
  return { overview, points, dropped };
}

/** Deterministic stand-in without an AI key: the first sentences as the overview, the next as points. */
export function fakeSummary(passages: Passage[]) {
  const all = passages.flatMap((p) => sentences(p.text).filter((s) => s.length >= 25 && s.length <= 300).map((s) => ({ text: s, passage: p.ref })));
  return { overview: all.slice(0, 2), points: all.slice(2, 7) };
}
