import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PodcastShelf } from "@/components/podcast/podcast-shelf";
import { id as idSchema } from "@/lib/validation";
import { quotaFor } from "@/server/ai";
import { shelfView } from "@/server/podcast";
import { getRepo } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/subjects/[id]/podcasts">): Promise<Metadata> {
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return {};
  const s = await (await getRepo()).getSubject(id);
  return { title: s ? `${s.name} podcasts` : "Podcasts" };
}

/** The podcast shelf (docs/design/screens/podcast.md 3). */
export default async function PodcastsPage({ params, searchParams }: PageProps<"/subjects/[id]/podcasts">) {
  const { id } = await params;
  const { make } = await searchParams;
  if (!idSchema.safeParse(id).success) notFound();
  const repo = await getRepo();
  const subject = await repo.getSubject(id);
  if (!subject) notFound();
  const [episodes, quota, notes, files] = await Promise.all([shelfView(repo, id), quotaFor(repo, "podcast"), repo.listNotes(id), repo.listSources(id)]);
  const hasSources = notes.some((n) => n.chars > 0) || files.some((f) => f.extractStatus === "ready");
  return (
    <PodcastShelf
      subject={{ id: subject.id, name: subject.name, colour: subject.colour, emoji: subject.emoji }}
      episodes={episodes} quota={quota} hasSources={hasSources} openMake={make === "1" && hasSources}
    />
  );
}
