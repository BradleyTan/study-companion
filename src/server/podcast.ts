import "server-only";
import { citeLabel, type PodcastCite, type PodcastLine, type PodcastSource } from "@/lib/podcast/script";
import { isScanSource } from "@/lib/scan/run";
import { passageHref } from "./cards";
import type { PodcastEpisode, PodcastSummary, Repo } from "./repo/types";

// What the podcast shelf and player show (podcast.md 3 and 4): the stored script with live source
// links. A source deleted since the episode was made keeps its saved name and quote, with no link.

export type SourceView = PodcastSource & { deleted: boolean; href: string | null };
export type CiteView = PodcastCite & { label: string; href: string | null; deleted: boolean };
export type PlayerLine = Omit<PodcastLine, "cites"> & { cites: CiteView[] };

export type ShelfEpisode = Pick<PodcastSummary, "id" | "title" | "length" | "wordCount" | "lineCount" | "createdAt" | "sampled"> & { sources: SourceView[] };
export type PlayerView = Pick<PodcastEpisode, "id" | "subjectId" | "title" | "length" | "wordCount" | "createdAt" | "sampled"> & { sources: SourceView[]; lines: PlayerLine[] };

type Lookup = { notes: Set<string>; files: Set<string>; scanned: Set<string> };

async function lookupFor(repo: Repo, subjectId: string): Promise<Lookup> {
  const [notes, files] = await Promise.all([repo.listNotes(subjectId), repo.listSources(subjectId)]);
  return { notes: new Set(notes.map((n) => n.id)), files: new Set(files.map((f) => f.id)), scanned: new Set(files.filter(isScanSource).map((f) => f.id)) };
}

function sourceView(subjectId: string, s: PodcastSource, l: Lookup): SourceView {
  const deleted = s.kind === "note" ? !l.notes.has(s.id) : !l.files.has(s.id);
  const href = deleted ? null : passageHref(subjectId, s.kind === "note" ? { noteId: s.id, sourceId: null, chunkId: null } : { noteId: null, sourceId: s.id, chunkId: null });
  return { ...s, deleted, href };
}

function citeView(subjectId: string, c: PodcastCite, l: Lookup): CiteView {
  const deleted = c.noteId ? !l.notes.has(c.noteId) : c.sourceId ? !l.files.has(c.sourceId) : true;
  const scan = c.scan || (!!c.sourceId && l.scanned.has(c.sourceId));
  const href = deleted ? null : passageHref(subjectId, { noteId: c.noteId, sourceId: c.sourceId, chunkId: c.chunkId, page: c.page, scan });
  return { ...c, scan, chunkId: deleted ? null : c.chunkId, label: citeLabel(c), href, deleted };
}

/** The shelf: episodes newest first, with their sources marked when deleted. */
export async function shelfView(repo: Repo, subjectId: string): Promise<ShelfEpisode[]> {
  const [episodes, l] = await Promise.all([repo.listPodcasts(subjectId), lookupFor(repo, subjectId)]);
  return episodes.map((e) => ({
    id: e.id, title: e.title, length: e.length, wordCount: e.wordCount, lineCount: e.lineCount, createdAt: e.createdAt, sampled: e.sampled,
    sources: e.sources.map((s) => sourceView(subjectId, s, l)),
  }));
}

/** The player: the script with live citation links (passageHref) and "Source deleted" where gone. */
export async function playerView(repo: Repo, e: PodcastEpisode): Promise<PlayerView> {
  const l = await lookupFor(repo, e.subjectId);
  return {
    id: e.id, subjectId: e.subjectId, title: e.title, length: e.length, wordCount: e.wordCount, createdAt: e.createdAt, sampled: e.sampled,
    sources: e.sources.map((s) => sourceView(e.subjectId, s, l)),
    lines: e.lines.map((line) => ({ ...line, cites: line.cites.map((c) => citeView(e.subjectId, c, l)) })),
  };
}

/** Subject page: the Podcasts tile's episode count. */
export async function podcastCount(repo: Repo, subjectId: string): Promise<number> {
  return (await repo.listPodcasts(subjectId)).length;
}
