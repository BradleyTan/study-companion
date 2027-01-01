// The generations (Step 2 flashcards and mindmaps, Step 3 quizzes, study notes), as tasks for runAiTask.
import { normaliseChatReply, type ChatReply } from "../chat/answer";
import { fakeChat, fakeFlashcards, fakeMindmap, fakeNotes, fakePodcast, fakeQuiz } from "./fake";
import { normaliseNotes, notesMessages, type StudyNotes } from "./notes";
import { fakeSummary, normaliseSummary, summaryMessages, type Summary } from "./summary";
import { normalisePodcastWithStats, podcastMessages, type NormalisedPodcast } from "./podcast";
import type { PodcastLength } from "../podcast/script";
import { chatMessages, flashcardMessages, mindmapMessages, quizMessages, type ChatTurn } from "./prompts";
import { GROQ_MODELS } from "./providers";
import type { AiTask } from "./run";
import { normaliseFlashcardsWithStats, normaliseMindmap, type NormalisedCards } from "./schemas";
import { normaliseQuizWithStats, type NormalisedQuiz } from "./quiz";
import type { MindmapGraph, Passage } from "./types";
import type { QuizKind } from "../quiz/order";

// Flashcard budgets live in limits/ai.ts so the dialog can use them too (page-range hints).
export { FLASHCARDS_MAX_CHARS, MIN_SOURCE_CHARS } from "../limits/ai";
/**
 * See FLASHCARDS_MAX_CHARS. A detailed map's reply is long (up to 45 nodes with a detail each,
 * ~3,500 tokens), so the passages stay around 3,000 tokens to fit gpt-oss-120b's 8,000 a minute.
 */
export const MINDMAP_MAX_CHARS = 12_000;
export const MIN_MINDMAP_CHARS = 200;
export const CARD_COUNTS = [10, 15, 20] as const;
export type CardCount = (typeof CARD_COUNTS)[number];

export function flashcardTask(passages: Passage[], count: CardCount): AiTask<NormalisedCards> {
  return {
    groqModel: GROQ_MODELS.flashcards,
    messages: flashcardMessages(passages, count),
    maxTokens: 3500,
    // Allow a few more than asked; nothing beyond 25.
    parse: (json) => {
      // Never padded: cards that fail the quality or grounding checks are dropped, not replaced.
      const out = normaliseFlashcardsWithStats(json, passages, Math.min(count + 5, 25));
      return out && out.cards.length ? out : null;
    },
    fake: () => fakeFlashcards(passages, count),
  };
}

export function mindmapTask(passages: Passage[], subjectName: string): AiTask<MindmapGraph> {
  return {
    groqModel: GROQ_MODELS.mindmap,
    messages: mindmapMessages(passages, subjectName),
    maxTokens: 4000,
    parse: (json) => normaliseMindmap(json, passages, subjectName),
    fake: () => fakeMindmap(passages, subjectName),
  };
}

/** Gives passages the short refs (p1, p2, …) the model uses. */
export function toPassages(chunks: { id: string; text: string; page: number | null }[]): Passage[] {
  return chunks.map((c, i) => ({ chunkId: c.id, text: c.text, page: c.page, ref: `p${i + 1}` }));
}

/**
 * Quiz generation (quiz-builder.md): Groq gpt-oss-120b. Never padded: questions that fail the
 * quality or grounding checks are dropped, and the server treats fewer than 3 as "too little text".
 */
export function quizTask(passages: Passage[], opts: { count: number; kind: QuizKind; topics: string[]; focus: string[] }): AiTask<NormalisedQuiz> {
  return {
    groqModel: GROQ_MODELS.quiz,
    messages: quizMessages(passages, opts),
    maxTokens: 4000,
    parse: (json) => {
      const out = normaliseQuizWithStats(json, passages, { kind: opts.kind, max: opts.count, topics: [...opts.topics, ...opts.focus] });
      return out && out.questions.length ? out : null;
    },
    fake: () => fakeQuiz(passages, opts.count, opts.kind),
  };
}

/**
 * One Ask-your-notes answer (chat.md): Groq gpt-oss-120b, no streaming. The reply is validated
 * as a whole (every sentence cited and grounded) before anything is shown.
 */
export function chatTask(passages: Passage[], question: string, history: ChatTurn[], opts: { quiz: boolean; subjectName: string }): AiTask<ChatReply> {
  return {
    groqModel: GROQ_MODELS.chat,
    messages: chatMessages(passages, question, history, opts),
    maxTokens: 1200,
    parse: (json) => normaliseChatReply(json, passages, { quiz: opts.quiz }),
    // The local stand-in has no memory of the conversation, so a follow-up is matched with the question before it.
    fake: () => fakeChat(passages, [history.filter((t) => t.role === "student").at(-1)?.text ?? "", question].join(" "), opts.quiz),
  };
}

/**
 * Make study notes (make-notes.md): Groq gpt-oss-120b. Never padded: points and key terms that
 * fail the grounding checks are dropped; fewer than MIN_NOTE_POINTS left counts as unusable.
 */
export function notesTask(passages: Passage[], fallbackTitle: string): AiTask<StudyNotes> {
  return {
    groqModel: GROQ_MODELS.notes,
    messages: notesMessages(passages),
    maxTokens: 4000,
    parse: (json) => normaliseNotes(json, passages, fallbackTitle),
    fake: () => fakeNotes(passages, fallbackTitle),
  };
}

/**
 * A podcast script (podcast.md): Groq gpt-oss-120b, one request per episode. Never padded: lines
 * that fail the checks are dropped; the server treats fewer than 6 teaching lines as "nothing to
 * talk about". A script is long (up to ~3,500 tokens with gpt-oss reasoning), so a per-minute 429
 * with a short Retry-After is waited out once before falling back.
 */
export function podcastTask(passages: Passage[], opts: { subjectName: string; length: PodcastLength; fallbackTitle: string }): AiTask<NormalisedPodcast> {
  return {
    groqModel: GROQ_MODELS.podcast,
    messages: podcastMessages(passages, opts.subjectName, opts.length),
    maxTokens: 3500,
    parse: (json) => normalisePodcastWithStats(json, passages, { length: opts.length, fallbackTitle: opts.fallbackTitle }),
    fake: () => fakePodcast(passages, opts.length),
    rateLimitWaitSec: 20,
  };
}

/**
 * The summary of a recording's transcript (recording-notes.md section 4): Groq gpt-oss-120b, one
 * request per recording. Never padded: sentences that fail the grounding checks are dropped.
 */
export function summaryTask(passages: Passage[]): AiTask<Summary> {
  return {
    groqModel: GROQ_MODELS.notes,
    messages: summaryMessages(passages),
    maxTokens: 1500,
    parse: (json) => normaliseSummary(json, passages),
    fake: () => fakeSummary(passages),
    rateLimitWaitSec: 20,
  };
}

/**
 * Long recordings (recording-notes.md 6): the summary of about 20 minutes of transcript, with
 * gpt-oss-20b (its own free allowance, beside gpt-oss-120b's). The final summary and key points are
 * then made by summaryTask (gpt-oss-120b) from these. Same grounding checks.
 */
export function windowSummaryTask(passages: Passage[]): AiTask<Summary> {
  return { ...summaryTask(passages), groqModel: GROQ_MODELS.flashcards, maxTokens: 1200 };
}
