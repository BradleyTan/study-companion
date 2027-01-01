import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { NoteEditor } from "@/components/note-editor";
import { RecordingNoteView } from "@/components/recording/job-strip";
import { id as idSchema } from "@/lib/validation";
import { passageTarget } from "@/server/passages";
import { currentJobView } from "@/server/recording-job";
import { getRepo, requireUser } from "@/server/session";

export async function generateMetadata({ params }: PageProps<"/subjects/[id]/notes/[noteId]">): Promise<Metadata> {
  const { noteId } = await params;
  if (!idSchema.safeParse(noteId).success) return {};
  const n = await (await getRepo()).getNote(noteId);
  return { title: n?.title || "Untitled note" };
}

export default async function NotePage({ params, searchParams }: PageProps<"/subjects/[id]/notes/[noteId]">) {
  const { id, noteId } = await params;
  if (!idSchema.safeParse(id).success || !idSchema.safeParse(noteId).success) notFound();
  const repo = await getRepo();
  const [subject, note] = await Promise.all([repo.getSubject(id), repo.getNote(noteId)]);
  if (!subject || !note || note.subjectId !== subject.id) notFound();
  // Being written out from a long recording: read-only until it's finished (recording-notes.md 6.6).
  const job = await currentJobView(repo, await requireUser());
  if (job && job.noteId === note.id) return <RecordingNoteView key={note.id} note={note} subjectId={subject.id} subjectName={subject.name} initialJob={job} />;
  const passage = await passageTarget(repo, { noteId: note.id }, await searchParams);
  return <NoteEditor key={note.id} note={note} subject={subject} passage={passage} />;
}
