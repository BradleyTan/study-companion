"use server";
import { revalidatePath } from "next/cache";
import { PODCAST_MAX_CHARS, type Quota } from "@/lib/limits/ai";
import { id as idSchema, renamePodcastInput } from "@/lib/validation";
import { quotaFor } from "../ai";
import { getRepo } from "../session";
import { sourceOptions, type SourceOptions } from "../source-select";
import { firstIssue, type ActionResult } from "./result";

// Podcasts (podcast.md). Every export here is a public endpoint: arguments are validated with zod
// and every row is looked up through the student's own repo (RLS + pinned user id), so another
// student's ids simply aren't found. Making an episode lives in /api/podcast (it can be cancelled).

export type PodcastOptions = SourceOptions & { quota: Quota };

/** Notes, files and quota for the Make a podcast dialog (the Make notes / Make a quiz shape). */
export async function loadPodcastOptions(subjectId: string): Promise<ActionResult<PodcastOptions>> {
  if (!idSchema.safeParse(subjectId).success) return { ok: false, error: "Subject not found." };
  const repo = await getRepo();
  if (!(await repo.getSubject(subjectId))) return { ok: false, error: "Subject not found." };
  const [opts, quota] = await Promise.all([sourceOptions(repo, subjectId, PODCAST_MAX_CHARS), quotaFor(repo, "podcast")]);
  return { ok: true, ...opts, quota };
}

export async function podcastQuota(): Promise<Quota> {
  return quotaFor(await getRepo(), "podcast");
}

/** Renames an episode (≤ 80 characters, plain text). */
export async function renamePodcast(raw: unknown): Promise<ActionResult<{ title: string }>> {
  const parsed = renamePodcastInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const repo = await getRepo();
  const episode = await repo.getPodcast(parsed.data.id);
  if (!episode || episode.deletedAt) return { ok: false, error: "Episode not found." };
  // Control, zero-width and bidi characters never reach the title.
  const title = parsed.data.title.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, error: "Give it a name." };
  await repo.renamePodcast(episode.id, title);
  revalidatePath(`/subjects/${episode.subjectId}/podcasts`);
  return { ok: true, title };
}

/** Soft delete (Undo for 6 s on the shelf; purged after 10 minutes on the next make). */
export async function deletePodcast(episodeId: string): Promise<ActionResult> {
  if (!idSchema.safeParse(episodeId).success) return { ok: false, error: "Episode not found." };
  const repo = await getRepo();
  const episode = await repo.getPodcast(episodeId);
  if (!episode) return { ok: false, error: "Episode not found." };
  await repo.setPodcastDeleted(episode.id, true);
  revalidatePath(`/subjects/${episode.subjectId}`);
  return { ok: true };
}

/** Undo for delete. */
export async function restorePodcast(episodeId: string): Promise<ActionResult> {
  if (!idSchema.safeParse(episodeId).success) return { ok: false, error: "Episode not found." };
  const repo = await getRepo();
  const episode = await repo.getPodcast(episodeId);
  if (!episode) return { ok: false, error: "That episode is gone for good." };
  await repo.setPodcastDeleted(episode.id, false);
  revalidatePath(`/subjects/${episode.subjectId}`);
  return { ok: true };
}
