import "server-only";
import { planChunkSync, type Chunk } from "@/lib/extract/chunk";
import { newSrs } from "@/lib/srs/scheduler";
import type { SettingsUpdate } from "@/lib/validation";
import { topicKey } from "@/lib/quiz/weak";
import { rankByKeywords } from "@/lib/chat/retrieve";
import { cleanSkips, MAX_SLOTS, type SlotCore } from "@/lib/timetable/slots";
import { tokenHash } from "@/lib/timetable/token";
import type {
  CalendarFeedData, CalendarLink, CardReview, ChatRow, ChunkRow, ExportBundle, Flashcard, ImportPrev, Mindmap, Note, Profile, Question, Quiz, QuizAnswer, QuizAttempt, Repo,
  PodcastEpisode, PodcastSummary, RecordingJob, ScanPage, Source, StudySession, Subject, TimetableSlot, WeakTopic,
} from "./types";

// In-memory store for demo mode (no Supabase configured). Kept on globalThis so it
// survives hot reloads in dev. Each demo visitor gets their own random user id.
type Owned<T> = T & { userId: string };
type Store = {
  subjects: Map<string, Owned<Omit<Subject, "noteCount" | "sourceCount">>>;
  notes: Map<string, Owned<Note>>;
  sources: Map<string, Owned<Source>>;
  /** Passages by note or source id. */
  chunks: Map<string, Owned<ChunkRow>[]>;
  files: Map<string, Uint8Array>;
  profiles: Map<string, Profile>;
  uploadLog: { userId: string; at: string; kind?: "source" | "recording" }[];
  flashcards: Map<string, Owned<Flashcard>>;
  reviews: Map<string, Owned<CardReview & { clientKey: string | null }>>;
  mindmaps: Map<string, Owned<Mindmap>>; // by subject id
  aiUsage: Map<string, { count: number; attempts?: number; inputTokens: number; outputTokens: number }>; // user|day|kind
  appUsage: Map<string, { requests: number; tokens: number }>; // day|model
  aiCache: Map<string, { model: string; output: unknown }>; // user|kind|hash
  quizzes: Map<string, Owned<Quiz>>;
  questions: Map<string, Owned<Question>>;
  attempts: Map<string, Owned<QuizAttempt>>;
  answers: Map<string, Owned<QuizAnswer>>;
  weakTopics: Map<string, Owned<WeakTopic>>;
  chat: Map<string, Owned<ChatRow>>;
  studySessions: Map<string, Owned<StudySession>>;
  slots: Map<string, Owned<DemoSlot>>;
  /** By user id. */
  calendarLinks: Map<string, CalendarLink & { hash: string }>;
  /** Phase 2: scanned pages by source id. */
  scanPages: Map<string, Owned<ScanPage>[]>;
  /** Phase 2: podcast episodes. */
  podcasts: Map<string, Owned<PodcastEpisode>>;
  /** Phase 2: long recordings in progress, by user id (one each). */
  recordingJobs: Map<string, Owned<RecordingJob>>;
  /** Phase 2: listening seconds per user|day. */
  audioSeconds: Map<string, number>;
};
type DemoSlot = TimetableSlot & { deletedAt: string | null; importPrev: ImportPrev | null };
const g = globalThis as unknown as { __demoStore?: Store };
export const store: Store = (g.__demoStore ??= {
  subjects: new Map(), notes: new Map(), sources: new Map(), chunks: new Map(), files: new Map(), profiles: new Map(), uploadLog: [],
  flashcards: new Map(), reviews: new Map(), mindmaps: new Map(), aiUsage: new Map(), appUsage: new Map(), aiCache: new Map(),
  quizzes: new Map(), questions: new Map(), attempts: new Map(), answers: new Map(), weakTopics: new Map(), chat: new Map(), studySessions: new Map(),
  slots: new Map(), calendarLinks: new Map(), scanPages: new Map(), podcasts: new Map(), recordingJobs: new Map(), audioSeconds: new Map(),
});
// A store created by an older build (hot reload) may miss the Step 2 and Step 3 maps.
for (const k of ["flashcards", "reviews", "mindmaps", "aiUsage", "appUsage", "aiCache", "quizzes", "questions", "attempts", "answers", "weakTopics", "chat", "studySessions", "slots", "calendarLinks", "scanPages", "podcasts", "recordingJobs", "audioSeconds"] as const) store[k] ??= new Map() as never;

const now = () => new Date().toISOString();
/** Same cap as the database (1000 chat messages per subject). */
const CHAT_CAP = 1000;
/** Same cap as the database (10,000 study sessions per student). */
const STUDY_SESSION_CAP = 10_000;
const DEFAULT_PROFILE: Profile = {
  soundOn: true, volume: 0.35, theme: "system", timezone: "UTC",
  timerFocusMin: 25, timerShortMin: 5, timerLongMin: 15, timerLongEvery: 4, timerAutoStart: false, focusQuiet: true, weekStart: "mon",
};
/** Same backstop as the database: episodes per subject, deleted ones included. */
const PODCAST_CAP = 50;
/** Same backstop as the database: live plus soft-deleted slots. */
const SLOT_ROWS_CAP = 600;
const SLOT_FIELDS = ["subjectId", "kind", "title", "location", "tz", "startDate", "startMin", "endMin", "recurrence", "repeatUntil", "skipDates"] as const;
const coreOf = (s: SlotCore): SlotCore => Object.fromEntries(SLOT_FIELDS.map((k) => [k, structuredClone(s[k])])) as SlotCore;
/** The checks the database makes on a slot row (shape only; the server validates first). */
function checkSlotRow(s: SlotCore & { source: string; importUid: string | null; importBatch: string | null }) {
  const ok = s.endMin > s.startMin && s.endMin - s.startMin <= 720 && s.startMin >= 0 && s.endMin <= 1440
    && (s.recurrence === "weekly" || (s.repeatUntil === null && s.skipDates.length === 0))
    && (!s.repeatUntil || s.repeatUntil >= s.startDate) && s.skipDates.length <= 60
    && (s.source === "import") === (s.importUid !== null && s.importBatch !== null);
  if (!ok) throw new Error("timetable slot check failed");
}
const clone = <T>(v: T): T => structuredClone(v);

/** What deleting a note or file does to cards and passages (mirrors the SQL foreign keys). */
function dropChunks(ownerId: string, link: "noteId" | "sourceId") {
  const gone = new Set((store.chunks.get(ownerId) ?? []).map((c) => c.id));
  store.chunks.delete(ownerId);
  for (const f of [...store.flashcards.values(), ...store.questions.values()]) {
    if (f.chunkId && gone.has(f.chunkId)) f.chunkId = null;
    if (f[link] === ownerId) f[link] = null;
  }
}

/** Deleting a source removes its page rows and their pictures (cascade; files by the caller in Supabase). */
function dropScanPages(sourceId: string) {
  for (const p of store.scanPages.get(sourceId) ?? []) if (p.imagePath) store.files.delete(p.imagePath);
  store.scanPages.delete(sourceId);
}

/** Deletes a quiz and everything under it (mirrors the SQL cascades). */
function dropQuiz(quizId: string) {
  store.quizzes.delete(quizId);
  for (const [k, q] of store.questions) if (q.quizId === quizId) store.questions.delete(k);
  for (const [k, a] of store.attempts) if (a.quizId === quizId) dropAttempt(k);
}
function dropAttempt(attemptId: string) {
  store.attempts.delete(attemptId);
  for (const [k, a] of store.answers) if (a.attemptId === attemptId) store.answers.delete(k);
}

export function demoRepo(userId: string): Repo {
  const own = <T extends { userId: string }>(row: T | undefined) => (row && row.userId === userId ? row : undefined);
  const counts = (subjectId: string) => ({
    noteCount: [...store.notes.values()].filter((n) => n.subjectId === subjectId).length,
    sourceCount: [...store.sources.values()].filter((s) => s.subjectId === subjectId).length,
  });
  const strip = <T extends { userId: string }>(row: T): Omit<T, "userId"> => {
    const { userId: owner, ...rest } = row;
    void owner;
    return clone(rest);
  };
  const myChunks = () => [...store.chunks.values()].flat().filter((c) => c.userId === userId);
  const mySlots = () => [...store.slots.values()].filter((x) => x.userId === userId);
  const stripReview = (r: Owned<CardReview & { clientKey: string | null }>): CardReview => {
    const { userId: u, ...rest } = r;
    void u;
    return clone(rest);
  };
  const toChunkRows = (subjectId: string, link: { noteId?: string; sourceId?: string }, chunks: Chunk[]): Owned<ChunkRow>[] =>
    chunks.map((c) => ({ id: crypto.randomUUID(), userId, subjectId, noteId: link.noteId ?? null, sourceId: link.sourceId ?? null, ordinal: c.ordinal, page: c.page, text: c.text, contentHash: c.contentHash }));

  const repo: Repo = {
    userId,
    async listSubjects() {
      return [...store.subjects.values()]
        .filter((s) => s.userId === userId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((s) => ({ ...strip(s), examDate: s.examDate ?? null, ...counts(s.id) }));
    },
    async getSubject(id) {
      const s = own(store.subjects.get(id));
      return s ? { ...strip(s), examDate: s.examDate ?? null, ...counts(s.id) } : null;
    },
    async createSubject(input) {
      const s = { id: crypto.randomUUID(), userId, createdAt: now(), name: input.name, colour: input.colour, emoji: input.emoji, examDate: input.examDate ?? null };
      store.subjects.set(s.id, s);
      return { ...strip(s), noteCount: 0, sourceCount: 0 };
    },
    async updateSubject(id, input) {
      const s = own(store.subjects.get(id));
      if (!s) return;
      Object.assign(s, { name: input.name, colour: input.colour, emoji: input.emoji });
      if (input.examDate !== undefined) s.examDate = input.examDate;
    },
    async deleteSubject(id) {
      if (!own(store.subjects.get(id))) return;
      store.subjects.delete(id);
      for (const [k, n] of store.notes) if (n.subjectId === id) { store.notes.delete(k); store.chunks.delete(k); }
      for (const [k, s] of store.sources) if (s.subjectId === id) { store.sources.delete(k); store.chunks.delete(k); store.files.delete(s.storagePath); dropScanPages(k); }
      for (const [k, f] of store.flashcards) if (f.subjectId === id) store.flashcards.delete(k);
      for (const [k, r] of store.reviews) if (r.subjectId === id) store.reviews.delete(k);
      store.mindmaps.delete(id);
      for (const [k, q] of store.quizzes) if (q.subjectId === id) dropQuiz(k);
      for (const [k, w] of store.weakTopics) if (w.subjectId === id) store.weakTopics.delete(k);
      for (const [k, m] of store.chat) if (m.subjectId === id) store.chat.delete(k);
      for (const [k, e] of store.podcasts) if (e.subjectId === id) store.podcasts.delete(k);
      for (const [k, j] of store.recordingJobs) if (j.subjectId === id) store.recordingJobs.delete(k);
      // Study time stays, as "No subject" (on delete set null in the database).
      for (const ss of store.studySessions.values()) if (ss.userId === userId && ss.subjectId === id) ss.subjectId = null;
      // Timetable slots stay too, as "No subject".
      for (const sl of store.slots.values()) if (sl.userId === userId && sl.subjectId === id) sl.subjectId = null;
    },
    async listNotes(subjectId) {
      return [...store.notes.values()]
        .filter((n) => n.userId === userId && n.subjectId === subjectId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(({ id, subjectId, title, preview, updatedAt, contentText }) => ({ id, subjectId, title, preview, updatedAt, chars: title.length + contentText.length }));
    },
    async hasWrittenNote(subjectId) {
      return [...store.notes.values()].some((n) => n.userId === userId && n.subjectId === subjectId && (n.title.length > 0 || n.contentText.length > 0));
    },
    async getNote(id) {
      const n = own(store.notes.get(id));
      return n ? strip(n) : null;
    },
    async createNote(subjectId) {
      if (!own(store.subjects.get(subjectId))) throw new Error("Subject not found");
      const n = { id: crypto.randomUUID(), userId, subjectId, title: "", preview: "", updatedAt: now(), contentJson: { type: "doc", content: [] }, contentText: "", chars: 0 };
      store.notes.set(n.id, n);
      return { id: n.id };
    },
    async updateNote(id, input) {
      const n = own(store.notes.get(id));
      if (!n) throw new Error("Note not found");
      Object.assign(n, input, { preview: input.contentText.slice(0, 140), updatedAt: now(), chars: input.title.length + input.contentText.length });
      return { updatedAt: n.updatedAt };
    },
    async deleteNote(id) {
      if (own(store.notes.get(id))) { store.notes.delete(id); dropChunks(id, "noteId"); }
    },
    async replaceNoteChunks(noteId, subjectId, chunks) {
      if (!own(store.notes.get(noteId))) return;
      const existing = store.chunks.get(noteId) ?? [];
      const plan = planChunkSync(existing, chunks);
      const removed = new Set(plan.remove);
      const ordinal = new Map(plan.keep.map((k) => [k.id, k.ordinal]));
      const kept = existing.filter((c) => !removed.has(c.id)).map((c) => ({ ...c, ordinal: ordinal.get(c.id) ?? c.ordinal }));
      store.chunks.set(noteId, [...kept, ...toChunkRows(subjectId, { noteId }, plan.insert)].sort((a, b) => a.ordinal - b.ordinal));
      for (const f of [...store.flashcards.values(), ...store.questions.values()]) if (f.chunkId && removed.has(f.chunkId)) f.chunkId = null;
    },
    async listSources(subjectId) {
      return [...store.sources.values()]
        .filter((s) => s.userId === userId && s.subjectId === subjectId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(strip);
    },
    async getSource(id) {
      const s = own(store.sources.get(id));
      return s ? strip(s) : null;
    },
    async createSource(input) {
      if (!own(store.subjects.get(input.subjectId))) throw new Error("Subject not found");
      const s: Owned<Source> = { ...input, userId, pageCount: null, extractStatus: "pending", extractError: null, origin: "upload", scanRunId: null, scanRunAt: null, createdAt: now() };
      store.sources.set(s.id, s);
      return strip(s);
    },
    async updateSource(id, patch) {
      const s = own(store.sources.get(id));
      if (s) Object.assign(s, patch);
    },
    async deleteSource(id) {
      const s = own(store.sources.get(id));
      if (!s) return null;
      store.sources.delete(id);
      dropChunks(id, "sourceId");
      dropScanPages(id);
      store.files.delete(s.storagePath);
      return { storagePath: s.storagePath };
    },
    async replaceSourceChunks(sourceId, subjectId, chunks) {
      if (!own(store.sources.get(sourceId))) return;
      dropChunks(sourceId, "sourceId");
      store.chunks.set(sourceId, toChunkRows(subjectId, { sourceId }, chunks));
    },
    async uploadStats(sinceIso) {
      const mine = [...store.sources.values()].filter((s) => s.userId === userId);
      const countSince = store.uploadLog.filter((l) => l.userId === userId && l.at >= sinceIso && l.kind !== "recording").length;
      // Page pictures of scanned PDFs count too (a photo set's pictures are its size already).
      const pictures = mine.filter((s) => s.kind !== "photos").flatMap((s) => store.scanPages.get(s.id) ?? []).reduce((n, p) => n + p.imageBytes, 0);
      // Files really stored under the student's folder count too (security review SR-1).
      const stored = [...store.files].reduce((n, [path, bytes]) => (path.startsWith(`${userId}/`) ? n + bytes.byteLength : n), 0);
      const rowBytes = mine.reduce((n, s) => n + s.sizeBytes, 0) + pictures;
      return { countSince, totalBytes: Math.max(rowBytes, stored), rowBytes, storedBytes: stored };
    },
    async recordUpload() {
      store.uploadLog.push({ userId, at: now() });
    },
    async logRecordingTarget(sinceIso) {
      store.uploadLog.push({ userId, at: now(), kind: "recording" });
      return store.uploadLog.filter((l) => l.userId === userId && l.kind === "recording" && l.at >= sinceIso).length;
    },

    async listChunks(filter) {
      const list = "noteId" in filter ? store.chunks.get(filter.noteId) ?? []
        : "sourceId" in filter ? store.chunks.get(filter.sourceId) ?? []
        : myChunks().filter((c) => c.subjectId === filter.subjectId);
      return list.filter((c) => c.userId === userId).sort((a, b) => a.ordinal - b.ordinal).map(strip);
    },
    async listPageChars(subjectId) {
      const sums = new Map<string, { sourceId: string; page: number | null; chars: number }>();
      for (const c of myChunks()) {
        if (c.subjectId !== subjectId || !c.sourceId) continue;
        const key = `${c.sourceId}|${c.page}`;
        const row = sums.get(key) ?? { sourceId: c.sourceId, page: c.page, chars: 0 };
        row.chars += c.text.length;
        sums.set(key, row);
      }
      return [...sums.values()];
    },
    async getChunks(ids) {
      const want = new Set(ids);
      return myChunks().filter((c) => want.has(c.id)).map(strip);
    },

    async listFlashcards(filter = {}) {
      return [...store.flashcards.values()]
        .filter((f) => f.userId === userId && !f.deletedAt && (!filter.subjectId || f.subjectId === filter.subjectId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map(strip);
    },
    async getFlashcard(id) {
      const f = own(store.flashcards.get(id));
      return f ? strip(f) : null;
    },
    async findFlashcardsByHash(inputHash) {
      return (await repo.listFlashcards()).filter((f) => f.inputHash === inputHash);
    },
    async createFlashcards(cards) {
      const t = now();
      const mineChunks = new Set(myChunks().map((c) => c.id));
      return cards.map((c, i) => {
        if (!own(store.subjects.get(c.subjectId))) throw new Error("Subject not found");
        if (c.chunkId && !mineChunks.has(c.chunkId)) throw new Error("Passage not found");
        // Keep creation order stable within a batch (newest first lists the first card first).
        const createdAt = new Date(Date.parse(t) - i).toISOString();
        const f: Owned<Flashcard> = {
          id: crypto.randomUUID(), userId, subjectId: c.subjectId, front: c.front, back: c.back, origin: c.origin,
          sourceQuote: c.sourceQuote ?? null, chunkId: c.chunkId ?? null, noteId: c.noteId ?? null, sourceId: c.sourceId ?? null,
          page: c.page ?? null, inputHash: c.inputHash ?? null, edited: false, deletedAt: null, createdAt, srs: newSrs(new Date(createdAt)),
        };
        store.flashcards.set(f.id, f);
        return strip(f);
      });
    },
    async updateFlashcardText(id, input) {
      const f = own(store.flashcards.get(id));
      if (f) Object.assign(f, input, { edited: true });
    },
    async setFlashcardDeleted(id, deleted) {
      const f = own(store.flashcards.get(id));
      if (f) f.deletedAt = deleted ? now() : null;
    },
    async setFlashcardSrs(id, srs) {
      const f = own(store.flashcards.get(id));
      if (f) f.srs = clone(srs);
    },

    async addCardReview(input) {
      if (input.clientKey) {
        const dup = [...store.reviews.values()].find((r) => r.userId === userId && r.clientKey === input.clientKey);
        if (dup) return stripReview(dup);
      }
      if (!own(store.flashcards.get(input.flashcardId))) throw new Error("Card not found");
      const r = { ...clone(input), id: crypto.randomUUID(), userId };
      store.reviews.set(r.id, r);
      return stripReview(r);
    },
    async latestReviews(flashcardId, limit) {
      return [...store.reviews.values()]
        .filter((r) => r.userId === userId && r.flashcardId === flashcardId)
        .sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt))
        .slice(0, limit)
        .map(stripReview);
    },
    async deleteCardReview(id) {
      if (own(store.reviews.get(id))) store.reviews.delete(id);
    },
    async countIntroducedSince(sinceIso) {
      return [...store.reviews.values()].filter((r) => r.userId === userId && r.prevState === 0 && r.reviewedAt >= sinceIso).length;
    },

    async countReviewsSince(sinceIso) {
      return [...store.reviews.values()].filter((r) => r.userId === userId && r.reviewedAt >= sinceIso).length;
    },
    async listReviewTimes(sinceIso) {
      return [...store.reviews.values()].filter((r) => r.userId === userId && r.reviewedAt >= sinceIso).map((r) => r.reviewedAt).sort();
    },

    async getMindmap(subjectId) {
      const m = own(store.mindmaps.get(subjectId));
      return m ? strip(m) : null;
    },
    async saveMindmap(subjectId, input) {
      if (!own(store.subjects.get(subjectId))) throw new Error("Subject not found");
      const prev = own(store.mindmaps.get(subjectId));
      const t = now();
      const m: Owned<Mindmap> = { id: prev?.id ?? crypto.randomUUID(), userId, subjectId, ...clone(input), createdAt: t, updatedAt: t };
      store.mindmaps.set(subjectId, m);
      return strip(m);
    },
    async updateMindmapGraph(subjectId, graph) {
      const m = own(store.mindmaps.get(subjectId));
      if (m) Object.assign(m, { graph: clone(graph), updatedAt: now() });
    },

    async aiUsageCount(day, kind) {
      return store.aiUsage.get(`${userId}|${day}|${kind}`)?.count ?? 0;
    },
    async reserveAi(day, kind, limit, maxAttempts) {
      const key = `${userId}|${day}|${kind}`;
      const row = store.aiUsage.get(key) ?? { count: 0, attempts: 0, inputTokens: 0, outputTokens: 0 };
      const attempts = row.attempts ?? 0;
      if (row.count >= limit || attempts >= maxAttempts) return false;
      store.aiUsage.set(key, { ...row, count: row.count + 1, attempts: attempts + 1 });
      return true;
    },
    async settleAi(day, kind, ok, inputTokens, outputTokens) {
      const row = store.aiUsage.get(`${userId}|${day}|${kind}`);
      if (!row) return;
      if (!ok) row.count = Math.max(0, row.count - 1);
      row.inputTokens += inputTokens;
      row.outputTokens += outputTokens;
    },
    async reserveAppBudget(day, model, maxRequests, maxTokens) {
      const key = `${day}|${model}`;
      const row = store.appUsage.get(key) ?? { requests: 0, tokens: 0 };
      if (row.requests >= maxRequests || row.tokens >= maxTokens) return false;
      store.appUsage.set(key, { ...row, requests: row.requests + 1 });
      return true;
    },
    async addAppTokens(day, model, tokens) {
      const row = store.appUsage.get(`${day}|${model}`);
      if (row) row.tokens += tokens;
    },
    async appBudgetLeft(day, model, maxRequests, maxTokens) {
      const row = store.appUsage.get(`${day}|${model}`);
      return !row || (row.requests < maxRequests && row.tokens < maxTokens);
    },
    async getAiCache(kind, inputHash) {
      const hit = store.aiCache.get(`${userId}|${kind}|${inputHash}`);
      return hit ? clone(hit) : null;
    },
    async putAiCache(kind, inputHash, model, output) {
      store.aiCache.set(`${userId}|${kind}|${inputHash}`, { model, output: clone(output) });
    },

    // ---- Step 3 ----
    async listQuizzes(subjectId) {
      return [...store.quizzes.values()]
        .filter((q) => q.userId === userId && q.subjectId === subjectId && !q.deletedAt)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map(strip);
    },
    async getQuiz(id) {
      const q = own(store.quizzes.get(id));
      return q ? strip(q) : null;
    },
    async findQuizByHash(subjectId, inputHash) {
      return (await repo.listQuizzes(subjectId)).find((q) => q.inputHash === inputHash) ?? null;
    },
    async countQuizzes(subjectId) {
      return [...store.quizzes.values()].filter((q) => q.userId === userId && q.subjectId === subjectId).length;
    },
    async createQuiz(input, questions) {
      if (!own(store.subjects.get(input.subjectId))) throw new Error("Subject not found");
      if (questions.length > 20) throw new Error("question limit reached");
      const mineChunks = new Set(myChunks().map((c) => c.id));
      for (const q of questions) if (q.chunkId && !mineChunks.has(q.chunkId)) throw new Error("Passage not found");
      const quiz: Owned<Quiz> = { ...clone(input), id: crypto.randomUUID(), userId, createdAt: now(), deletedAt: null };
      store.quizzes.set(quiz.id, quiz);
      const rows = questions.map((q): Owned<Question> => ({
        ...clone(q), id: crypto.randomUUID(), userId, quizId: quiz.id, subjectId: input.subjectId, edited: false, removedAt: null,
      }));
      for (const r of rows) store.questions.set(r.id, r);
      return { quiz: strip(quiz), questions: rows.map(strip) };
    },
    async setQuizDeleted(id, deleted) {
      const q = own(store.quizzes.get(id));
      if (q) q.deletedAt = deleted ? now() : null;
    },
    async purgeDeletedQuizzes(subjectId, beforeIso) {
      for (const [k, q] of store.quizzes) if (q.userId === userId && q.subjectId === subjectId && q.deletedAt && q.deletedAt < beforeIso) dropQuiz(k);
    },
    async listQuestions(filter) {
      const match = (q: Owned<Question>) =>
        "quizId" in filter ? q.quizId === filter.quizId
        : "quizIds" in filter ? filter.quizIds.includes(q.quizId)
        : q.subjectId === filter.subjectId && topicKey(q.topic) === filter.topicKey;
      return [...store.questions.values()]
        .filter((q) => q.userId === userId && match(q))
        .sort((a, b) => a.quizId.localeCompare(b.quizId) || a.ordinal - b.ordinal)
        .map(strip);
    },
    async getQuestion(id) {
      const q = own(store.questions.get(id));
      return q ? strip(q) : null;
    },
    async updateQuestion(id, patch) {
      const q = own(store.questions.get(id));
      if (q) Object.assign(q, clone(patch));
    },
    async listAttempts(filter) {
      return [...store.attempts.values()]
        .filter((a) => a.userId === userId && ("quizId" in filter ? a.quizId === filter.quizId : a.subjectId === filter.subjectId))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))
        .map(strip);
    },
    async getAttempt(id) {
      const a = own(store.attempts.get(id));
      return a ? strip(a) : null;
    },
    async createAttempt(input) {
      const quiz = own(store.quizzes.get(input.quizId));
      if (!quiz || quiz.subjectId !== input.subjectId) throw new Error("Quiz not found");
      if ([...store.attempts.values()].filter((a) => a.quizId === input.quizId).length >= 50) throw new Error("attempt limit reached");
      // Strictly increasing start times, so "newest first" is stable within one millisecond.
      const last = [...store.attempts.values()].filter((a) => a.userId === userId).reduce((m, a) => (a.startedAt > m ? a.startedAt : m), "");
      let t = now();
      if (t <= last) t = new Date(Date.parse(last) + 1).toISOString();
      const a: Owned<QuizAttempt> = { id: crypto.randomUUID(), userId, quizId: input.quizId, subjectId: input.subjectId, order: clone(input.order), startedAt: t, finishedAt: null, score: null, total: null };
      store.attempts.set(a.id, a);
      return strip(a);
    },
    async deleteAttempts(ids) {
      for (const id of ids) if (own(store.attempts.get(id))) dropAttempt(id);
    },
    async updateAttempt(id, patch) {
      const a = own(store.attempts.get(id));
      if (a) Object.assign(a, patch);
    },
    async listAnswers(filter) {
      const want = new Set("attemptIds" in filter ? filter.attemptIds : filter.questionIds);
      return [...store.answers.values()]
        .filter((a) => a.userId === userId && want.has("attemptIds" in filter ? a.attemptId : a.questionId))
        .sort((a, b) => a.answeredAt.localeCompare(b.answeredAt))
        .map(strip);
    },
    async addAnswer(input) {
      const mine = [...store.answers.values()].filter((a) => a.userId === userId);
      const dup = mine.find((a) => a.clientKey === input.clientKey || (a.attemptId === input.attemptId && a.questionId === input.questionId));
      if (dup) return { answer: strip(dup), created: false };
      const attempt = own(store.attempts.get(input.attemptId));
      const question = own(store.questions.get(input.questionId));
      if (!attempt || !question || attempt.subjectId !== input.subjectId || question.subjectId !== input.subjectId) throw new Error("Question not found");
      const a: Owned<QuizAnswer> = { ...clone(input), id: crypto.randomUUID(), userId, answeredAt: now() };
      store.answers.set(a.id, a);
      return { answer: strip(a), created: true };
    },
    async updateAnswer(id, patch) {
      const a = own(store.answers.get(id));
      if (a) Object.assign(a, patch);
    },
    async listWeakTopics(subjectId) {
      return [...store.weakTopics.values()].filter((w) => w.userId === userId && w.subjectId === subjectId).map(strip);
    },
    async getWeakTopic(id) {
      const w = own(store.weakTopics.get(id));
      return w ? strip(w) : null;
    },
    async findWeakTopic(subjectId, key) {
      const w = [...store.weakTopics.values()].find((x) => x.userId === userId && x.subjectId === subjectId && x.topicKey === key);
      return w ? strip(w) : null;
    },
    async saveWeakTopic(subjectId, state, id) {
      if (!own(store.subjects.get(subjectId))) throw new Error("Subject not found");
      const cur = id ? own(store.weakTopics.get(id)) : undefined;
      if (id && !cur) throw new Error("Topic not found");
      const key = topicKey(state.topic);
      if (!cur && [...store.weakTopics.values()].some((x) => x.userId === userId && x.subjectId === subjectId && x.topicKey === key)) throw new Error("duplicate topic");
      const row: Owned<WeakTopic> = { ...clone(state), id: cur?.id ?? crypto.randomUUID(), userId, subjectId, topicKey: key, createdAt: cur?.createdAt ?? now() };
      store.weakTopics.set(row.id, row);
      return strip(row);
    },
    async deleteWeakTopic(id) {
      if (own(store.weakTopics.get(id))) store.weakTopics.delete(id);
    },

    // ---- Step 3 part 2 ----
    async matchChunks() {
      return []; // demo mode has no embeddings: chat uses keyword search
    },
    async searchChunks(subjectId, query, limit, opts = {}) {
      void opts;
      const list = myChunks().filter((c) => c.subjectId === subjectId);
      return rankByKeywords(query, list).slice(0, limit).map((r) => strip(r.item));
    },
    async embeddingCounts(subjectId) {
      return { total: myChunks().filter((c) => c.subjectId === subjectId).length, embedded: 0 };
    },
    async listChat(subjectId, { limit, before }) {
      return [...store.chat.values()]
        .filter((m) => m.userId === userId && m.subjectId === subjectId && (!before || m.createdAt < before))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, limit)
        .map(strip);
    },
    async getChatMessage(id) {
      const m = own(store.chat.get(id));
      return m ? strip(m) : null;
    },
    async findChatExchange(clientKey) {
      const q = [...store.chat.values()].find((m) => m.userId === userId && m.clientKey === clientKey);
      if (!q) return null;
      const a = [...store.chat.values()].find((m) => m.userId === userId && m.replyTo === q.id);
      return { question: strip(q), answer: a ? strip(a) : null };
    },
    async addChatExchange(subjectId, { clientKey, question, answer, after }) {
      if (!own(store.subjects.get(subjectId))) throw new Error("Subject not found");
      if ([...store.chat.values()].filter((m) => m.userId === userId && m.subjectId === subjectId).length + 2 > CHAT_CAP) throw new Error("chat message limit reached");
      if ([...store.chat.values()].some((m) => m.userId === userId && m.clientKey === clientKey)) throw new Error("duplicate client key");
      const at = Math.max(Date.now(), after ? Date.parse(after) + 1 : 0);
      const q: Owned<ChatRow> = {
        id: crypto.randomUUID(), userId, subjectId, role: "user", kind: "question", content: question, citations: [], reveal: null, feedback: null,
        clientKey, replyTo: null, createdAt: new Date(at).toISOString(),
      };
      const a: Owned<ChatRow> = {
        id: crypto.randomUUID(), userId, subjectId, role: "assistant", kind: answer.kind, content: answer.content, citations: clone(answer.citations),
        reveal: answer.reveal, feedback: null, clientKey: null, replyTo: q.id, createdAt: new Date(at + 1).toISOString(),
      };
      store.chat.set(q.id, q);
      store.chat.set(a.id, a);
      return { question: strip(q), answer: strip(a) };
    },
    async setChatFeedback(id, feedback) {
      const m = own(store.chat.get(id));
      if (m && m.role === "assistant") m.feedback = feedback;
    },
    async clearChat(subjectId) {
      for (const [k, m] of store.chat) if (m.userId === userId && m.subjectId === subjectId) store.chat.delete(k);
    },
    async countChat(subjectId) {
      return [...store.chat.values()].filter((m) => m.userId === userId && m.subjectId === subjectId).length;
    },
    async deleteOldestChat(subjectId, questions) {
      const oldest = [...store.chat.values()]
        .filter((m) => m.userId === userId && m.subjectId === subjectId && m.role === "user")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, questions)
        .map((m) => m.id);
      const gone = new Set(oldest);
      for (const [k, m] of store.chat) if (gone.has(k) || (m.replyTo && gone.has(m.replyTo))) store.chat.delete(k);
    },

    async addStudySession(input) {
      const mine = [...store.studySessions.values()].filter((x) => x.userId === userId);
      const earlier = mine.find((x) => x.clientKey === input.clientKey);
      if (earlier) return { session: strip(earlier), created: false };
      if (mine.length >= STUDY_SESSION_CAP) throw new Error("study session limit reached");
      if (input.subjectId && !own(store.subjects.get(input.subjectId))) throw new Error("subject not found");
      const row: Owned<StudySession> = { ...input, id: crypto.randomUUID(), userId, createdAt: now() };
      store.studySessions.set(row.id, row);
      return { session: strip(row), created: true };
    },
    async listStudySessions({ endedSince }) {
      return [...store.studySessions.values()]
        .filter((x) => x.userId === userId && x.endedAt >= endedSince)
        .sort((a, b) => a.endedAt.localeCompare(b.endedAt))
        .map(strip);
    },
    async listFocusTimes(sinceIso) {
      return [...store.studySessions.values()].filter((x) => x.userId === userId && x.kind === "focus" && x.endedAt >= sinceIso).map((x) => x.endedAt).sort();
    },

    // ---- Step 4 part 2: timetable and calendar link ----
    async listSlots() {
      return mySlots().filter((x) => !x.deletedAt).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id)).map(stripSlot);
    },
    async getSlot(id, opts) {
      const x = own(store.slots.get(id));
      return x && (!x.deletedAt || opts?.deleted) ? stripSlot(x) : null;
    },
    async createSlots(rows) {
      const live = mySlots().filter((x) => !x.deletedAt).length;
      if (live + rows.length > MAX_SLOTS || mySlots().length + rows.length > SLOT_ROWS_CAP) throw new Error("timetable slot limit reached");
      const at = now();
      const made = rows.map((r) => {
        checkSlotRow(r);
        if (r.subjectId && !own(store.subjects.get(r.subjectId))) throw new Error("subject not found");
        if (r.importUid && mySlots().some((x) => !x.deletedAt && x.importUid === r.importUid)) throw new Error("duplicate import key");
        const row: Owned<DemoSlot> = { ...coreOf(r), source: r.source, importUid: r.importUid, importBatch: r.importBatch, id: crypto.randomUUID(), userId, createdAt: at, updatedAt: at, deletedAt: null, importPrev: r.importPrev ? structuredClone(r.importPrev) : null };
        return row;
      });
      for (const row of made) store.slots.set(row.id, row);
      return made.map(stripSlot);
    },
    async updateSlot(id, patch) {
      const x = own(store.slots.get(id));
      if (!x) return;
      const next = { ...x, ...structuredClone(patch), updatedAt: now() };
      if (patch.subjectId && !own(store.subjects.get(patch.subjectId))) throw new Error("subject not found");
      checkSlotRow(next);
      Object.assign(x, next);
    },
    async setSlotDeleted(id, deleted) {
      const x = own(store.slots.get(id));
      if (!x) return;
      if (!deleted && x.deletedAt && mySlots().filter((y) => !y.deletedAt).length >= MAX_SLOTS) throw new Error("timetable slot limit reached");
      x.deletedAt = deleted ? now() : null;
      x.updatedAt = now();
    },
    async purgeDeletedSlots(beforeIso) {
      for (const x of mySlots()) if (x.deletedAt && x.deletedAt < beforeIso) store.slots.delete(x.id);
    },
    async applyImport(batch, ops) {
      // A new import ends the previous one's Undo (removed rows waiting for the purge included).
      for (const x of mySlots()) if (x.importPrev) x.importPrev = null;
      const at = now();
      await repo.createSlots(ops.insert.map((r) => ({ ...r, importPrev: { batch, at, added: true } })));
      try {
        for (const u of ops.update) {
          const x = own(store.slots.get(u.id));
          if (!x || x.deletedAt) continue;
          const before = { ...coreOf(x), importBatch: x.importBatch };
          const next = { ...x, ...coreOf(u.next), importUid: u.next.importUid, importBatch: batch, importPrev: { batch, at, before }, updatedAt: now() };
          checkSlotRow(next);
          Object.assign(x, next);
        }
        for (const id of ops.remove) {
          const x = own(store.slots.get(id));
          if (x && !x.deletedAt) Object.assign(x, { deletedAt: now(), importPrev: { batch, at, removed: true } });
        }
      } catch (e) {
        await repo.undoImport(batch, at);
        throw e;
      }
    },
    async undoImport(batch, sinceIso) {
      let n = 0;
      for (const x of mySlots()) {
        const prev = x.importPrev;
        if (!prev || prev.batch !== batch || !(Date.parse(prev.at) >= Date.parse(sinceIso))) continue;
        if ("added" in prev) store.slots.delete(x.id);
        else if ("removed" in prev) Object.assign(x, { deletedAt: null, importPrev: null });
        else Object.assign(x, { ...coreOf(prev.before), importBatch: prev.before.importBatch, importPrev: null });
        n++;
      }
      return n;
    },

    async getCalendarLink() {
      const l = store.calendarLinks.get(userId);
      return l ? { token: l.token, createdAt: l.createdAt, lastFetchedAt: l.lastFetchedAt } : null;
    },
    async setCalendarLink(token) {
      const link = { token, hash: tokenHash(token), createdAt: now(), lastFetchedAt: null };
      store.calendarLinks.set(userId, link);
      return { token, createdAt: link.createdAt, lastFetchedAt: null };
    },
    async deleteCalendarLink() {
      store.calendarLinks.delete(userId);
    },

    // ---- Phase 2: reading scans ----
    async listScanPages(sourceId) {
      if (!own(store.sources.get(sourceId))) return [];
      return (store.scanPages.get(sourceId) ?? []).filter((p) => p.userId === userId).sort((a, b) => a.page - b.page).map(strip);
    },
    async ensureScanPages(sourceId, count, images = []) {
      if (!own(store.sources.get(sourceId))) throw new Error("Source not found");
      if (count < 1 || count > 500) throw new Error("source_pages page check failed");
      const list = store.scanPages.get(sourceId) ?? [];
      const have = new Set(list.map((p) => p.page));
      const pathOf = new Map(images.map((i) => [i.page, i.path]));
      for (let page = 1; page <= count; page++) {
        if (have.has(page)) continue;
        const path = pathOf.get(page) ?? null;
        if (path && !path.startsWith(`${userId}/${sourceId}/`)) throw new Error("source_pages image_path check failed");
        list.push({ userId, sourceId, page, status: "waiting", text: "", edited: false, imagePath: path, imageBytes: 0, imageHash: null, rotation: 0, readAt: null, updatedAt: now() });
      }
      store.scanPages.set(sourceId, list.sort((a, b) => a.page - b.page));
    },
    async updateScanPage(sourceId, page, patch) {
      if (!own(store.sources.get(sourceId))) return null;
      const row = (store.scanPages.get(sourceId) ?? []).find((p) => p.page === page && p.userId === userId);
      if (!row) return null;
      const next = { ...row, ...patch };
      // The database's checks.
      if (next.text.length > 8000 || (next.status !== "read" && next.text !== "")) throw new Error("source_pages text check failed");
      if (next.imagePath && !next.imagePath.startsWith(`${userId}/${sourceId}/`)) throw new Error("source_pages image_path check failed");
      if (next.imageBytes < 0 || next.imageBytes > 10 * 1024 * 1024) throw new Error("source_pages image_bytes check failed");
      Object.assign(row, patch, { updatedAt: now() });
      return strip(row);
    },
    async scanCounts(sourceIds) {
      return sourceIds.flatMap((id) => {
        const list = own(store.sources.get(id)) ? store.scanPages.get(id) ?? [] : [];
        if (!list.length) return [];
        return [{ sourceId: id, pageCount: list.length, read: list.filter((p) => p.status === "read").length, waiting: list.filter((p) => p.status === "waiting").length }];
      });
    },
    async claimScanRun(sourceId, runId, staleBeforeIso) {
      const s = own(store.sources.get(sourceId));
      if (!s) return false;
      if (s.scanRunId && s.scanRunId !== runId && s.scanRunAt && s.scanRunAt >= staleBeforeIso) return false;
      Object.assign(s, { scanRunId: runId, scanRunAt: now() });
      return true;
    },
    async releaseScanRun(sourceId, runId) {
      const s = own(store.sources.get(sourceId));
      if (s && s.scanRunId === runId) Object.assign(s, { scanRunId: null, scanRunAt: null });
    },
    async replaceSourcePageChunks(sourceId, subjectId, page, chunks) {
      if (!own(store.sources.get(sourceId))) return;
      const all = store.chunks.get(sourceId) ?? [];
      const existing = all.filter((c) => c.page === page);
      const plan = planChunkSync(existing, chunks);
      const removed = new Set(plan.remove);
      const ordinal = new Map(plan.keep.map((k) => [k.id, k.ordinal]));
      const others = all.filter((c) => c.page !== page);
      const kept = existing.filter((c) => !removed.has(c.id)).map((c) => ({ ...c, ordinal: ordinal.get(c.id) ?? c.ordinal }));
      store.chunks.set(sourceId, [...others, ...kept, ...toChunkRows(subjectId, { sourceId }, plan.insert)].sort((a, b) => a.ordinal - b.ordinal));
      for (const f of [...store.flashcards.values(), ...store.questions.values()]) if (f.chunkId && removed.has(f.chunkId)) f.chunkId = null;
    },

    // ---- Phase 2: podcast audio ----
    async listPodcasts(subjectId) {
      return [...store.podcasts.values()]
        .filter((e) => e.userId === userId && e.subjectId === subjectId && !e.deletedAt)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .map((e) => summaryOf(strip(e)));
    },
    async getPodcast(id) {
      const e = own(store.podcasts.get(id));
      return e ? strip(e) : null;
    },
    async findPodcastByHash(subjectId, inputHash) {
      return (await repo.listPodcasts(subjectId)).find((e) => e.inputHash === inputHash) ?? null;
    },
    async countPodcasts(subjectId) {
      return [...store.podcasts.values()].filter((e) => e.userId === userId && e.subjectId === subjectId).length;
    },
    async createPodcast(input) {
      if (!own(store.subjects.get(input.subjectId))) throw new Error("Subject not found");
      if ((await repo.countPodcasts(input.subjectId)) >= PODCAST_CAP) throw new Error("podcast limit reached");
      // The database's checks on the row (shape only; the server validates first).
      if (!input.title || input.title.length > 80 || input.lines.length < 1 || input.lines.length > 100 || input.sources.length > 5) throw new Error("podcast check failed");
      const t = now();
      const e: Owned<PodcastEpisode> = { ...clone(input), id: crypto.randomUUID(), userId, createdAt: t, updatedAt: t, deletedAt: null };
      store.podcasts.set(e.id, e);
      return strip(e);
    },
    async renamePodcast(id, title) {
      const e = own(store.podcasts.get(id));
      if (e) { e.title = title; e.updatedAt = now(); }
    },
    async setPodcastDeleted(id, deleted) {
      const e = own(store.podcasts.get(id));
      if (e) e.deletedAt = deleted ? now() : null;
    },
    async purgeDeletedPodcasts(subjectId, beforeIso) {
      for (const [k, e] of store.podcasts) if (e.userId === userId && e.subjectId === subjectId && e.deletedAt && e.deletedAt < beforeIso) store.podcasts.delete(k);
    },

    // ---- Phase 2: long recordings ----
    async getRecordingJob() {
      const j = own(store.recordingJobs.get(userId));
      return j ? strip(j) : null;
    },
    async createRecordingJob(input) {
      if (!own(store.subjects.get(input.subjectId))) throw new Error("Subject not found");
      if (store.recordingJobs.has(userId)) throw new Error("recording job exists");
      // The database's checks on the row (shape only; the server validates first).
      if (input.partSecs.length < 1 || input.partSecs.length > 16 || input.totalSec < 1 || input.totalSec > 7200 || input.name.length < 1 || input.name.length > 80) throw new Error("recording job check failed");
      const t = now();
      const job: Owned<RecordingJob> = {
        ...clone(input), userId, id: crypto.randomUUID(), noteId: null, partCount: input.partSecs.length, partsUploaded: 0, partsDone: 0, partTries: 0, heardSec: 0, spentSec: 0,
        status: "uploading", driver: null, drivenAt: null, partLockUntil: null, waitUntil: null, waitReason: null, windowText: "", summaries: [], touchedAt: t, createdAt: t,
      };
      store.recordingJobs.set(userId, job);
      return strip(job);
    },
    async updateRecordingJob(id, patch, expect) {
      const j = own(store.recordingJobs.get(userId));
      if (!j || j.id !== id) return false;
      if (expect && Object.entries(expect).some(([k, v]) => j[k as keyof RecordingJob] !== v)) return false;
      const next = { ...j, ...clone(patch) };
      if (next.partsDone > next.partCount || next.partsUploaded > next.partCount || next.heardSec > 8000 || next.spentSec < 0 || next.spentSec > 40000) throw new Error("recording job check failed");
      store.recordingJobs.set(userId, next);
      return true;
    },
    async claimRecordingJob(id, driver, staleBeforeIso, previous) {
      const j = own(store.recordingJobs.get(userId));
      if (!j || j.id !== id) return false;
      if (j.driver && j.driver !== driver && j.driver !== previous && j.drivenAt && j.drivenAt >= staleBeforeIso) return false;
      Object.assign(j, { driver, drivenAt: now() });
      return true;
    },
    async lockRecordingPart(id, partsDone, untilIso, nowIso) {
      const j = own(store.recordingJobs.get(userId));
      if (!j || j.id !== id || j.partsDone !== partsDone) return false;
      if (j.partLockUntil && j.partLockUntil >= nowIso) return false;
      j.partLockUntil = untilIso;
      return true;
    },
    async deleteRecordingJob(id) {
      const j = own(store.recordingJobs.get(userId));
      if (!j || j.id !== id) return false;
      store.recordingJobs.delete(userId);
      return true;
    },
    async reserveAudioSeconds(day, seconds, max) {
      const key = `${userId}|${day}`;
      const used = store.audioSeconds.get(key) ?? 0;
      if (seconds < 0 || used + seconds > max) return false;
      store.audioSeconds.set(key, used + seconds);
      return true;
    },
    async refundAudioSeconds(day, seconds) {
      const key = `${userId}|${day}`;
      store.audioSeconds.set(key, Math.max(0, (store.audioSeconds.get(key) ?? 0) - Math.max(0, seconds)));
    },
    async audioSecondsUsed(day) {
      return store.audioSeconds.get(`${userId}|${day}`) ?? 0;
    },

    async getProfile() {
      return { ...DEFAULT_PROFILE, ...store.profiles.get(userId) };
    },
    async updateProfile(patch: SettingsUpdate) {
      store.profiles.set(userId, { ...DEFAULT_PROFILE, ...store.profiles.get(userId), ...patch });
    },
    async exportAll(): Promise<ExportBundle> {
      const subjects = await repo.listSubjects();
      const notes = [...store.notes.values()].filter((n) => n.userId === userId).map(strip);
      const sources = [...store.sources.values()].filter((s) => s.userId === userId).map((s) => ({
        ...strip(s),
        extractedText: (store.chunks.get(s.id) ?? []).map((c) => c.text).join("\n\n"),
      }));
      return {
        exportedAt: now(), profile: await repo.getProfile(), subjects, notes, sources,
        scanPages: [...store.scanPages.values()].flat().filter((p) => p.userId === userId).map(({ sourceId, page, status, text, edited }) => ({ sourceId, page, status, text, edited })),
        flashcards: [...store.flashcards.values()].filter((f) => f.userId === userId).map(strip),
        cardReviews: [...store.reviews.values()].filter((r) => r.userId === userId).map(stripReview),
        mindmaps: [...store.mindmaps.values()].filter((m) => m.userId === userId).map(strip),
        quizzes: [...store.quizzes.values()].filter((q) => q.userId === userId).map(strip),
        questions: [...store.questions.values()].filter((q) => q.userId === userId).map(strip),
        quizAttempts: [...store.attempts.values()].filter((a) => a.userId === userId).map(strip),
        answers: [...store.answers.values()].filter((a) => a.userId === userId).map(strip),
        weakTopics: [...store.weakTopics.values()].filter((w) => w.userId === userId).map(strip),
        chatMessages: [...store.chat.values()].filter((m) => m.userId === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(strip),
        studySessions: [...store.studySessions.values()].filter((x) => x.userId === userId).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).map(strip),
        timetableSlots: await repo.listSlots(),
        podcasts: [...store.podcasts.values()].filter((e) => e.userId === userId && !e.deletedAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(strip),
      };
    },
  };
  return repo;
}

function summaryOf(e: PodcastEpisode): PodcastSummary {
  const { lines, ...rest } = e;
  return { ...rest, lineCount: lines.length };
}

function stripSlot(x: Owned<DemoSlot>): TimetableSlot {
  const { userId: u, deletedAt: d, importPrev: p, ...rest } = x;
  void u; void d; void p;
  return { ...structuredClone(rest), skipDates: cleanSkips(rest) };
}

/**
 * The public calendar feed (no signed-in student): the slots and subjects of whoever owns this
 * token hash, or null. Records when a calendar last checked, at most every 15 minutes.
 */
export function demoCalendarFeed(hash: string, nowMs = Date.now()): CalendarFeedData | null {
  let owner: string | null = null;
  for (const [uid, l] of store.calendarLinks) if (l.hash === hash) owner = uid;
  if (!owner) return null;
  const link = store.calendarLinks.get(owner)!;
  if (!link.lastFetchedAt || Date.parse(link.lastFetchedAt) < nowMs - 15 * 60_000) link.lastFetchedAt = new Date(nowMs).toISOString();
  const slots = [...store.slots.values()].filter((x) => x.userId === owner && !x.deletedAt).slice(0, MAX_SLOTS).map(stripSlot);
  const subjects = [...store.subjects.values()].filter((x) => x.userId === owner).map(({ id, name, emoji }) => ({ id, name, emoji }));
  return { slots, subjects };
}

export function demoDeleteUser(userId: string) {
  for (const [k, s] of store.subjects) if (s.userId === userId) store.subjects.delete(k);
  for (const [k, n] of store.notes) if (n.userId === userId) { store.notes.delete(k); store.chunks.delete(k); }
  for (const [k, s] of store.sources) if (s.userId === userId) { store.sources.delete(k); store.chunks.delete(k); store.files.delete(s.storagePath); dropScanPages(k); }
  for (const [k, f] of store.flashcards) if (f.userId === userId) store.flashcards.delete(k);
  for (const [k, r] of store.reviews) if (r.userId === userId) store.reviews.delete(k);
  for (const [k, m] of store.mindmaps) if (m.userId === userId) store.mindmaps.delete(k);
  for (const [k, q] of store.quizzes) if (q.userId === userId) dropQuiz(k);
  for (const [k, w] of store.weakTopics) if (w.userId === userId) store.weakTopics.delete(k);
  for (const [k, m] of store.chat) if (m.userId === userId) store.chat.delete(k);
  for (const [k, e] of store.podcasts) if (e.userId === userId) store.podcasts.delete(k);
  for (const [k, x] of store.studySessions) if (x.userId === userId) store.studySessions.delete(k);
  for (const [k, x] of store.slots) if (x.userId === userId) store.slots.delete(k);
  store.calendarLinks.delete(userId);
  for (const k of store.aiUsage.keys()) if (k.startsWith(`${userId}|`)) store.aiUsage.delete(k);
  for (const k of store.aiCache.keys()) if (k.startsWith(`${userId}|`)) store.aiCache.delete(k);
  store.profiles.delete(userId);
}
