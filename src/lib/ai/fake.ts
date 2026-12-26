// Deterministic local stand-in for the AI, used when no AI key is configured (demo mode,
// CI, local development). Same input, same output, no network. It returns the same JSON
// shape the real model is asked for, so it goes through the same validation.
import { keyTerms, keywordScore } from "../chat/retrieve";
import { clip, sentences, words } from "./text";
import type { Passage } from "./types";

const DEFINITION = /^(.{3,80}?)\s+(is|are|was|were|means|refers to|consists of|contains)\s+(.{3,})$/i;

function cardFrom(sentence: string): { front: string; back: string } | null {
  const s = sentence.replace(/[.!?]+$/, "");
  const def = DEFINITION.exec(s);
  if (def) {
    const subject = def[1].replace(/^(the|a|an)\s+/i, "");
    const verb = def[2].toLowerCase();
    const q = verb === "means" || verb === "refers to" ? `What does ${subject} ${verb === "means" ? "mean" : "refer to"}?` : `What ${verb} ${subject}?`;
    return { front: clip(q, 200), back: clip(def[3].charAt(0).toUpperCase() + def[3].slice(1) + ".", 400) };
  }
  // Fill-in-the-blank on the longest content word.
  const key = words(s).filter((w) => /^\p{L}+$/u.test(w)).sort((a, b) => b.length - a.length || a.localeCompare(b))[0];
  if (!key || key.length < 5) return null;
  const blanked = s.replace(new RegExp(`\\b${key}\\b`, "i"), "_____");
  if (blanked === s) return null;
  return { front: clip(`Fill in the blank: ${blanked}`, 200), back: key };
}

export function fakeFlashcards(passages: Passage[], count: number) {
  const cards: { front: string; back: string; passage: string; quote: string }[] = [];
  for (const p of passages) {
    for (const sen of sentences(p.text)) {
      if (sen.length < 25 || sen.length > 400) continue;
      const c = cardFrom(sen);
      if (c) cards.push({ ...c, passage: p.ref, quote: clip(sen, 200) });
      if (cards.length >= count) return { cards };
    }
  }
  return { cards };
}

function label(s: string): string {
  return clip(s.replace(/[.!?:;,]+$/, "").split(/\s+/).slice(0, 6).join(" "), 60);
}

export function fakeMindmap(passages: Passage[], subjectName: string) {
  const nodes: { id: string; label: string; parent: string | null; passage: string | null; detail: string | null }[] = [
    { id: "n0", label: subjectName, parent: null, passage: null, detail: null },
  ];
  // Each sentence is its own node's detail, so the stand-in shows details the way the real map does.
  for (const p of passages.slice(0, 8)) {
    const list = sentences(p.text);
    if (!list.length) continue;
    const topic = `n${nodes.length}`;
    nodes.push({ id: topic, label: label(list[0]), parent: "n0", passage: p.ref, detail: clip(list[0], 200) });
    for (const s of list.slice(1, 4)) {
      if (nodes.length >= 40) break;
      nodes.push({ id: `n${nodes.length}`, label: label(s), parent: topic, passage: p.ref, detail: clip(s, 200) });
    }
  }
  return { nodes };
}

// ---- quiz ---------------------------------------------------------------------

/** The longest letter-only word (5+ letters) that appears once in the sentence. */
function keyWord(s: string): string | null {
  const list = words(s).filter((w) => /^\p{L}+$/u.test(w) && w.length >= 5);
  const once = list.filter((w) => list.indexOf(w) === list.lastIndexOf(w));
  return once.sort((a, b) => b.length - a.length || a.localeCompare(b))[0] ?? null;
}

/** "The mitochondria is …" → "Mitochondria"; otherwise the sentence's two longest words. */
function fakeTopic(s: string): string {
  const def = DEFINITION.exec(s.replace(/[.!?]+$/, ""));
  const raw = def
    ? def[1].replace(/^(the|a|an)\s+/i, "").split(/\s+/).slice(0, 3).join(" ")
    : [...new Set(words(s).filter((w) => /^\p{L}+$/u.test(w)).map((w) => w.toLowerCase()))].sort((a, b) => b.length - a.length || a.localeCompare(b)).slice(0, 2).join(" ");
  return clip(raw.charAt(0).toUpperCase() + raw.slice(1), 40);
}

/**
 * Deterministic quiz from the passages: each usable sentence becomes a fill-in (its key word
 * blanked) or a multiple-choice question (which word fills the gap, with key words of other
 * sentences as the wrong options). Mixed alternates, starting with multiple choice.
 */
export function fakeQuiz(passages: Passage[], count: number, kind: "mcq" | "fill" | "mixed") {
  const all: { s: string; p: Passage; key: string }[] = [];
  for (const p of passages) {
    for (const s of sentences(p.text)) {
      if (s.length < 30 || s.length > 300) continue;
      const key = keyWord(s);
      if (key) all.push({ s, p, key });
    }
  }
  const questions: Record<string, unknown>[] = [];
  for (const { s, p, key } of all) {
    if (questions.length >= count) break;
    const blanked = s.replace(new RegExp(`\\b${key}\\b`, "i"), "____");
    if (blanked === s) continue;
    const wantMcq = kind === "mcq" || (kind === "mixed" && questions.length % 2 === 0);
    const base = { passage: p.ref, quote: clip(s, 200), topic: fakeTopic(s), explanation: clip(s, 400) };
    if (wantMcq) {
      const inSentence = new Set(words(s));
      const others = [...new Set(all.map((x) => x.key))]
        .filter((w) => w !== key && !inSentence.has(w))
        .sort((a, b) => Math.abs(a.length - key.length) - Math.abs(b.length - key.length) || a.localeCompare(b))
        .slice(0, 3);
      if (others.length === 3) {
        // The right option sits at a different place each time (the server shuffles again anyway).
        const options = [...others];
        options.splice(questions.length % 4, 0, key);
        questions.push({ type: "mcq", prompt: clip(`Which word fills the gap? “${blanked}”`, 300), options, answer: key, ...base });
        continue;
      }
      if (kind === "mcq") continue;
    }
    questions.push({ type: "fill", prompt: clip(blanked, 300), answer: key, accepted: [], ...base });
  }
  return { questions };
}

// ---- chat ---------------------------------------------------------------------

/**
 * Deterministic chat reply: the (up to 2) sentences of the passages that share the most key
 * words with the question, each cited, in reading order; "not covered" when none share any.
 * "Quiz me" blanks the key word of the first usable sentence and hides it as the answer.
 */
export function fakeChat(passages: Passage[], question: string, quiz: boolean) {
  if (quiz) {
    for (const p of passages) {
      for (const s of sentences(p.text)) {
        if (s.length < 30 || s.length > 300) continue;
        const key = keyWord(s);
        if (!key) continue;
        const blanked = s.replace(new RegExp(`\\b${key}\\b`, "i"), "____").replace(/[.!?]+$/, "");
        if (!blanked.includes("____")) continue;
        return { covered: true, answer: `Fill the gap: ${blanked} [${p.ref}].`, reveal: `${key.charAt(0).toUpperCase()}${key.slice(1)} [${p.ref}].` };
      }
    }
    return { covered: false, answer: "", reveal: null };
  }
  const terms = keyTerms(question);
  const scored: { s: string; ref: string; at: number; score: number }[] = [];
  let at = 0;
  for (const p of passages) {
    for (const s of sentences(p.text)) {
      const { coverage, hits } = keywordScore(terms, s);
      if (coverage > 0) scored.push({ s, ref: p.ref, at, score: coverage * 10 + hits });
      at++;
    }
  }
  const best = scored.sort((a, b) => b.score - a.score || a.at - b.at).slice(0, 2).sort((a, b) => a.at - b.at);
  if (!best.length) return { covered: false, answer: "", reveal: null };
  return { covered: true, answer: best.map((b) => `${b.s.replace(/[.!?]+$/, "")} [${b.ref}].`).join(" "), reveal: null };
}

// ---- study notes --------------------------------------------------------------

/**
 * Deterministic study notes: one section per passage (up to 8), headed by its first sentence's
 * opening words, with its sentences as points; "X is Y" sentences also become key terms.
 */
export function fakeNotes(passages: Passage[], title: string) {
  const sections: { heading: string; points: { text: string; passage: string }[] }[] = [];
  const terms: { term: string; definition: string; passage: string }[] = [];
  for (const p of passages.slice(0, 8)) {
    const list = sentences(p.text).filter((s) => s.length >= 25 && s.length <= 300);
    if (!list.length) continue;
    sections.push({ heading: label(list[0]), points: list.slice(0, 6).map((s) => ({ text: s, passage: p.ref })) });
    for (const s of list) {
      const def = DEFINITION.exec(s.replace(/[.!?]+$/, ""));
      if (def && terms.length < 10) terms.push({ term: clip(def[1].replace(/^(the|a|an)\s+/i, ""), 60), definition: clip(s, 300), passage: p.ref });
    }
  }
  return { title, sections, terms };
}

// ---- podcast ------------------------------------------------------------------

/**
 * Deterministic podcast script (podcast.md section 12): for each passage, up to 4 of its
 * sentences of 25–300 characters, until there are 6 (Quick) or 12 (Standard) teaching lines.
 * Jo asks "What should we know about …?" and Sam answers with the sentence word for word.
 */
export function fakePodcast(passages: Passage[], length: "quick" | "standard") {
  const want = length === "quick" ? 6 : 12;
  // A note's passages start with its title on its own line: never part of the first sentence.
  const said = (text: string) => text.split(/\n\s*\n/).flatMap((para) => sentences(para));
  const first = passages.length ? said(passages[0].text).find((s) => s.length >= 25) ?? said(passages[0].text)[0] ?? "" : "";
  const fits = (s: string) => s.length >= 25 && s.length <= 300;
  // Up to 4 sentences from each passage first (podcast.md 12), so a long note is spread out; if
  // that isn't enough (a short note is one passage), the rest are taken in order. So a note with
  // 6 or more qualifying sentences always makes an episode, as the spec's e2e cases expect.
  const picked: { p: Passage; s: string }[] = [];
  const used = new Set<string>();
  for (const pass of [4, Infinity]) {
    for (const p of passages) {
      let taken = picked.filter((x) => x.p === p).length;
      for (const s of said(p.text)) {
        if (picked.length >= want || taken >= pass) break;
        const key = `${p.ref}\u0000${s}`;
        if (!fits(s) || used.has(key)) continue;
        used.add(key);
        picked.push({ p, s });
        taken++;
      }
    }
  }
  const order = new Map(passages.map((p, i) => [p.ref, i]));
  picked.sort((a, b) => order.get(a.p.ref)! - order.get(b.p.ref)! || a.p.text.indexOf(a.s) - b.p.text.indexOf(b.s));
  const lines = picked.flatMap(({ p, s }) => [
    { speaker: "jo" as const, text: `What should we know about ${label(s)}?`, passages: [] as string[] },
    { speaker: "sam" as const, text: s, passages: [p.ref] },
  ]);
  return { title: `Talking through ${label(first)}`, lines };
}
