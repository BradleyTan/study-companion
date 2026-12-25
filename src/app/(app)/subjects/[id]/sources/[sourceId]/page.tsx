import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ScanScreen } from "@/components/scan/scan-screen";
import { SourceText, type SourcePage } from "@/components/source-text";
import { subjectStyle } from "@/components/ui/subject-style";
import { SubjectChip } from "@/components/subject-chip";
import { findLoose } from "@/lib/text/find";
import { supabaseConfig } from "@/lib/env";
import { isScanSource } from "@/lib/scan/run";
import { id as idSchema } from "@/lib/validation";
import { quotaFor } from "@/server/ai";
import { passageTarget, type PassageTarget } from "@/server/passages";
import { pageViews, scanPagesOf } from "@/server/scan";
import { getRepo, requireUser } from "@/server/session";
import type { Repo, Source, Subject } from "@/server/repo/types";

/**
 * Server Actions take the page's limit (readScanPage runs here). One page read can take up to
 * ~200 s in the worst case (a 20 s Groq wait, two 60 s Groq timeouts, a 60 s Cloudflare timeout),
 * so the limit is set explicitly to Vercel Hobby's maximum with Fluid compute (300 s): the quota
 * settle in `finally` always runs before the platform stops the function (security review SR-4).
 */
export const maxDuration = 300;

export async function generateMetadata({ params }: PageProps<"/subjects/[id]/sources/[sourceId]">): Promise<Metadata> {
  const { sourceId } = await params;
  if (!idSchema.safeParse(sourceId).success) return {};
  const s = await (await getRepo()).getSource(sourceId);
  return { title: s?.fileName ?? "Lecture file" };
}

/** Read-only text of a lecture file, page by page, with the cited passage marked (flashcards.md "Source links"). */
export default async function SourcePageView({ params, searchParams }: PageProps<"/subjects/[id]/sources/[sourceId]">) {
  const { id, sourceId } = await params;
  if (!idSchema.safeParse(id).success || !idSchema.safeParse(sourceId).success) notFound();
  const repo = await getRepo();
  const [subject, source] = await Promise.all([repo.getSubject(id), repo.getSource(sourceId)]);
  if (!subject || !source || source.subjectId !== subject.id) notFound();
  const query = await searchParams;
  if (isScanSource(source)) return <ScanView repo={repo} subject={subject} source={source} query={query} />;
  const [chunks, target] = await Promise.all([repo.listChunks({ sourceId }), passageTarget(repo, { sourceId }, query)]);

  // Find the passage to mark: the card's quote first, then the whole passage.
  let marked: { ordinal: number; start: number; end: number } | null = null;
  if (target) {
    for (const needle of [target.quote, target.text]) {
      if (!needle || marked) continue;
      for (const c of chunks) {
        const hit = findLoose(c.text, needle);
        if (hit) { marked = { ordinal: c.ordinal, ...hit }; break; }
      }
    }
  }

  const pages = new Map<number, SourcePage>();
  for (const c of [...chunks].sort((a, b) => a.ordinal - b.ordinal)) {
    const n = c.page ?? 1;
    const page = pages.get(n) ?? { page: n, blocks: [] };
    const m = marked?.ordinal === c.ordinal ? marked : null;
    page.blocks.push(m
      ? { before: c.text.slice(0, m.start), mark: c.text.slice(m.start, m.end), after: c.text.slice(m.end) }
      : { before: c.text, mark: null, after: "" });
    pages.set(n, page);
  }

  return (
    <div className="flex flex-col gap-4" style={subjectStyle(subject.colour)}>
      <div className="flex flex-wrap items-center gap-3">
        <Link href={`/subjects/${subject.id}`} className="inline-flex min-h-11 items-center font-bold underline-offset-4 hover:underline [overflow-wrap:anywhere]">← {subject.name}</Link>
        <SubjectChip name={subject.name} emoji={subject.emoji} colour={subject.colour} />
      </div>
      <SourceText
        sourceId={source.id}
        fileName={source.fileName}
        kind={source.kind === "pptx" ? "pptx" : "pdf"}
        pageCount={source.pageCount}
        pages={[...pages.values()].sort((a, b) => a.page - b.page)}
        missing={!!target && !marked}
        quote={target?.quote ?? null}
        markedPage={target?.page ?? null}
        canOpen={source.extractStatus !== "pending" && source.extractStatus !== "reading"}
      />
    </div>
  );
}

const backRow = (subject: Subject) => (
  <div className="flex flex-wrap items-center gap-3">
    <Link href={`/subjects/${subject.id}`} className="inline-flex min-h-11 items-center font-bold underline-offset-4 hover:underline [overflow-wrap:anywhere]">← {subject.name}</Link>
    <SubjectChip name={subject.name} emoji={subject.emoji} colour={subject.colour} />
  </div>
);

/** Where the cited passage sits in a page's text (the card's quote first, then the passage). */
function markOf(target: PassageTarget | null, pages: { page: number; text: string; status: string }[]) {
  if (!target) return null;
  const order = [...pages].sort((a, b) => (a.page === target.page ? -1 : b.page === target.page ? 1 : a.page - b.page));
  for (const needle of [target.quote, target.text]) {
    if (!needle) continue;
    for (const p of order) {
      if (p.status !== "read") continue;
      const hit = findLoose(p.text, needle);
      if (hit) return { page: p.page, ...hit };
    }
  }
  return null;
}

/** Scanned PDFs and photo sets: the scan page (scan-reading.md 4). */
async function ScanView({ repo, subject, source, query }: { repo: Repo; subject: Subject; source: Source; query: Record<string, string | string[] | undefined> }) {
  const user = await requireUser();
  let data;
  try {
    const [pages, quota, target] = await Promise.all([scanPagesOf(repo, source), quotaFor(repo, "scan"), passageTarget(repo, { sourceId: source.id }, query)]);
    const views = await pageViews(user, source.id, pages ?? []);
    data = { views, quota, target, mark: markOf(target, views) };
  } catch {
    data = null;
  }
  return (
    <div className="flex flex-col gap-4" style={subjectStyle(subject.colour)}>
      {backRow(subject)}
      {data ? (
        <ScanScreen
          subject={{ id: subject.id, name: subject.name }}
          source={{ id: source.id, fileName: source.fileName, kind: source.kind === "photos" ? "photos" : "pdf", scanRunId: source.scanRunId, scanRunAt: source.scanRunAt }}
          initialPages={data.views}
          initialQuota={data.quota}
          mark={data.mark}
          missing={data.target && !data.mark ? { quote: data.target.quote } : null}
          supabase={supabaseConfig()}
          canOpen={source.kind === "pdf"}
          autoStart={query.start === "1"}
        />
      ) : (
        <div className="sticker flex flex-col items-start gap-3 p-5" role="alert">
          <p className="font-bold">We couldn&apos;t load these pages.</p>
          <Link href={`/subjects/${subject.id}/sources/${source.id}`} className="btn btn-sm">Try again</Link>
        </div>
      )}
    </div>
  );
}
