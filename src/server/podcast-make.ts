import "server-only";
import { revalidatePath } from "next/cache";
import { inputHash } from "@/lib/ai/cache";
import { normalisePodcastWithStats, type NormalisedPodcast } from "@/lib/ai/podcast";
import { fitPassages } from "@/lib/ai/prompts";
import { AiCancelled, aiMode } from "@/lib/ai/providers";
import { runAiTask } from "@/lib/ai/run";
import { podcastTask, toPassages } from "@/lib/ai/tasks";
import { DAILY_ATTEMPTS, DAILY_LIMITS, MIN_SOURCE_CHARS, PODCAST_MAX_CHARS, type Quota } from "@/lib/limits/ai";
import {
  MAX_EPISODES_PER_SUBJECT, MIN_TEACH_LINES, TARGET_WORDS, totalWords, withFrames, type PodcastCite, type PodcastLength, type PodcastLine, type PodcastSource,
} from "@/lib/podcast/script";
import { isScanSource } from "@/lib/scan/run";
import { makePodcastInput } from "@/lib/validation";
import { firstIssue, type ActionResult } from "./actions/result";
import { appAllowanceLeft, appBudget, quotaFor, studentDay } from "./ai";
import type { ChunkRow } from "./repo/types";
import { getRepo } from "./session";
import { sourceChunks } from "./source-select";

// Making a podcast episode (podcast.md 2.4 and 5). Called by the /api/podcast route handler, so
// the student's Cancel can abort the AI request (`signal`). Validated with zod; every note, file
// and passage is looked up through the student's own repo, so another student's ids aren't found.

const MAX_CACHE_BYTES = 200_000;
/** Soft-deleted episodes are purged on the next make once their Undo is long gone (timetable pattern). */
const PURGE_AFTER_MS = 10 * 60_000;

export type MakePodcastResult =
  | { status: "made"; episodeId: string; title: string; lines: number; words: number; sampled: boolean; cached: boolean; underHalf: boolean; quota: Quota }
  | { status: "already"; episodeId: string; title: string; quota: Quota }
  | { status: "too_short" | "limit" | "allowance" | "busy" | "failed" | "not_configured" | "full" | "cancelled"; quota: Quota };

type ChunkMeta = { title: string; unit: "page" | "slide"; scan: boolean };

/**
 * Makes an episode from up to 5 notes and files (page ranges for long files). Quota: one go per
 * new episode, reserved first and settled on save; refunded on failure, cancel or "nothing to
 * talk about". The same text again is free: an episode still on the shelf is offered ("already"),
 * a deleted one is saved again from the cached script. `fresh` skips both and uses a go.
 */
export async function makePodcast(raw: unknown, signal?: AbortSignal): Promise<ActionResult<{ result: MakePodcastResult }>> {
  const parsed = makePodcastInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const { subjectId, sources, length, fresh = false } = parsed.data;
  const repo = await getRepo();
  const subject = await repo.getSubject(subjectId);
  if (!subject) return { ok: false, error: "Subject not found." };
  const quota = () => quotaFor(repo, "podcast");
  const result = async (r: { status: "too_short" | "limit" | "allowance" | "busy" | "failed" | "not_configured" | "full" | "cancelled" }) => ({ ok: true as const, result: { ...r, quota: await quota() } });

  // 1. The passages of every ticked source, in the order ticked.
  const files = new Map((await repo.listSources(subjectId)).map((f) => [f.id, f]));
  const all: ChunkRow[] = [];
  const meta = new Map<string, ChunkMeta>();
  const made: PodcastSource[] = [];
  for (const s of sources) {
    const found = await sourceChunks(repo, subjectId, s, PODCAST_MAX_CHARS);
    if (!found) return { ok: false, error: "That note or file isn't available any more." };
    if ("error" in found) return { ok: false, error: found.error };
    const file = s.type === "file" ? files.get(s.id) : undefined;
    const scan = !!file && isScanSource(file);
    const ranged = s.type === "file" && s.fromPage !== undefined && found.series;
    made.push({ kind: s.type, id: s.id, title: found.name, unit: found.unit, range: ranged && found.series ? found.series.range : null, scan });
    for (const c of found.chunks) { all.push(c); meta.set(c.id, { title: found.name, unit: found.unit, scan }); }
  }
  if (all.reduce((n, c) => n + c.text.length, 0) < MIN_SOURCE_CHARS) return result({ status: "too_short" });

  // 2. More than one request reads: an even sample across all of it.
  const picked = fitPassages(all, PODCAST_MAX_CHARS);
  const sampled = picked.length < all.length;
  const passages = toPassages(picked);
  const hash = inputHash("podcast", picked.map((c) => c.contentHash), { length });
  const fallbackTitle = `${made[0].title} podcast`;

  if (!fresh) {
    const shelfCopy = await repo.findPodcastByHash(subjectId, hash);
    if (shelfCopy) return { ok: true, result: { status: "already", episodeId: shelfCopy.id, title: shelfCopy.title, quota: await quota() } };
  }
  await repo.purgeDeletedPodcasts(subjectId, new Date(Date.now() - PURGE_AFTER_MS).toISOString());
  if ((await repo.countPodcasts(subjectId)) >= MAX_EPISODES_PER_SUBJECT) return result({ status: "full" });

  const byId = new Map(picked.map((c) => [c.id, c]));
  const save = async (norm: NormalisedPodcast, cached: boolean) => {
    const body: Omit<PodcastLine, "n">[] = norm.lines.map((l) => ({
      speaker: l.speaker, kind: l.kind, text: l.text,
      cites: l.cites.flatMap((c): PodcastCite[] => {
        const chunk = byId.get(c.chunkId);
        const m = meta.get(c.chunkId);
        return chunk && m ? [{ chunkId: chunk.id, noteId: chunk.noteId, sourceId: chunk.sourceId, title: m.title, page: chunk.page, unit: m.unit, scan: m.scan, quote: c.quote }] : [];
      }),
    }));
    const lines = withFrames(body, norm.title, subject.name);
    let episode;
    try {
      episode = await repo.createPodcast({ subjectId, title: norm.title, length, lines, wordCount: totalWords(lines), sources: made, sampled, inputHash: hash });
    } catch (e) {
      if (e instanceof Error && e.message.includes("podcast limit reached")) return null;
      throw e;
    }
    revalidatePath(`/subjects/${subjectId}`);
    revalidatePath(`/subjects/${subjectId}/podcasts`);
    const status = "made" as const;
    return { status, episodeId: episode.id, title: episode.title, lines: lines.length, words: episode.wordCount, sampled, cached, underHalf: norm.words < TARGET_WORDS[length] / 2 };
  };
  const tooFew = (n: NormalisedPodcast | null) => !n || n.teach < MIN_TEACH_LINES;

  // 3. Same passages and length made before: free (never the local generator's script once real AI is set up).
  const mode = aiMode();
  if (!fresh) {
    const cached = await repo.getAiCache("podcast", hash);
    if (cached && (cached.model !== "local" || mode === "local")) {
      const norm = normalisePodcastWithStats(cached.output, passages, { length, fallbackTitle });
      if (norm && tooFew(norm)) return result({ status: "too_short" });
      const saved = norm ? await save(norm, true) : null;
      if (norm && !saved) return result({ status: "full" });
      if (saved) return { ok: true, result: { ...saved, quota: await quota() } };
    }
  }

  // 4. A new script: reserve a go, ask the AI, settle (refunded on any failure or cancel).
  if (mode === "off") return result({ status: "not_configured" });
  const day = await studentDay(repo);
  if (!(await repo.reserveAi(day, "podcast", DAILY_LIMITS.podcast, DAILY_ATTEMPTS.podcast))) return result({ status: "limit" });
  let settled = false;
  let tokens = { input: 0, output: 0 };
  const settle = async (good: boolean) => {
    if (settled) return;
    settled = true;
    await repo.settleAi(day, "podcast", good, tokens.input, tokens.output);
  };
  // Refunded before the quota is read, so the chip shows the go given back.
  const refunded = async (status: "too_short" | "allowance" | "busy" | "failed" | "not_configured" | "full" | "cancelled") => { await settle(false); return result({ status }); };
  try {
    let out;
    try {
      out = await runAiTask(podcastTask(passages, { subjectName: subject.name, length, fallbackTitle }), appBudget(repo), { signal });
    } catch (e) {
      if (e instanceof AiCancelled) return await refunded("cancelled");
      throw e;
    }
    // Every provider said 429 while the app's own daily budget still has room: a per-minute limit
    // (gpt-oss-120b allows ~8,000 tokens a minute, about one episode), so "busy, try in a minute",
    // not "come back tomorrow" (podcast.md 6.2 "AI busy").
    if (!out.ok) return await refunded(out.reason === "allowance" && (await appAllowanceLeft(repo, "podcast")) ? "busy" : out.reason);
    tokens = { input: out.inputTokens, output: out.outputTokens };
    if (JSON.stringify(out.raw).length <= MAX_CACHE_BYTES) await repo.putAiCache("podcast", hash, out.model, out.raw);
    // Lines that failed the checks were dropped, never replaced: under 6 teaching lines is "nothing to talk about".
    if (tooFew(out.value)) return await refunded("too_short");
    const saved = await save(out.value, false);
    if (!saved) return await refunded("full");
    await settle(true);
    return { ok: true, result: { ...saved, quota: await quota() } };
  } finally {
    await settle(false);
  }
}

export type { PodcastLength };
