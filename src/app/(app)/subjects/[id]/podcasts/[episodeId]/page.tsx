import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PodcastPlayer } from "@/components/podcast/podcast-player";
import { id as idSchema } from "@/lib/validation";
import { playerView } from "@/server/podcast";
import { getRepo } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/subjects/[id]/podcasts/[episodeId]">): Promise<Metadata> {
  const { episodeId } = await params;
  if (!idSchema.safeParse(episodeId).success) return {};
  const e = await (await getRepo()).getPodcast(episodeId);
  return { title: e && !e.deletedAt ? e.title : "Podcast" };
}

/** The podcast player and transcript (docs/design/screens/podcast.md 4). `?play=1` starts at line 1 ("Listen now"). */
export default async function PodcastPage({ params, searchParams }: PageProps<"/subjects/[id]/podcasts/[episodeId]">) {
  const { id, episodeId } = await params;
  const sp = await searchParams;
  if (!idSchema.safeParse(id).success) notFound();
  const repo = await getRepo();
  const subject = await repo.getSubject(id);
  if (!subject) notFound();
  const episode = idSchema.safeParse(episodeId).success ? await repo.getPodcast(episodeId) : null;
  if (!episode || episode.deletedAt || episode.subjectId !== subject.id) {
    return (
      <div className="sticker relative mx-auto mt-10 flex max-w-md flex-col items-center gap-3 p-8 text-center" data-testid="podcast-not-found">
        <span className="tape" aria-hidden="true" />
        <h1 className="font-display text-2xl">We couldn&apos;t find that episode. It may have been deleted.</h1>
        <Link href={`/subjects/${subject.id}/podcasts`} className="btn btn-primary">Back to Podcasts</Link>
      </div>
    );
  }
  return (
    <PodcastPlayer
      key={episode.id}
      subject={{ id: subject.id, name: subject.name, colour: subject.colour, emoji: subject.emoji }}
      episode={await playerView(repo, episode)} autoplay={sp.play === "1"}
    />
  );
}
