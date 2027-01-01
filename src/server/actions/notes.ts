"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { id as idSchema, noteUpdate } from "@/lib/validation";
import { removeFiles } from "../files";
import { syncNoteChunks } from "../passages";
import { endJob, noteBeingWritten } from "../recording-job";
import { getRepo, requireUser } from "../session";
import { firstIssue, type ActionResult } from "./result";

const MAX_NOTES_PER_SUBJECT = 500;

export async function createNote(subjectId: string): Promise<ActionResult> {
  if (!idSchema.safeParse(subjectId).success) return { ok: false, error: "Subject not found." };
  const repo = await getRepo();
  if (!(await repo.getSubject(subjectId))) return { ok: false, error: "Subject not found." };
  if ((await repo.listNotes(subjectId)).length >= MAX_NOTES_PER_SUBJECT) {
    return { ok: false, error: `A subject can hold up to ${MAX_NOTES_PER_SUBJECT} notes.` };
  }
  const { id } = await repo.createNote(subjectId);
  redirect(`/subjects/${subjectId}/notes/${id}`);
}

export async function saveNote(raw: unknown): Promise<ActionResult<{ updatedAt: string }>> {
  const parsed = noteUpdate.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  const repo = await getRepo();
  const note = await repo.getNote(parsed.data.id);
  if (!note) return { ok: false, error: "This note was deleted." };
  // A long recording being written out owns the note until it's finished (recording-notes.md 6.6).
  if (await noteBeingWritten(repo, note.id)) return { ok: false, error: "This note is still being written out. You can edit it once it's finished." };
  const { updatedAt } = await repo.updateNote(parsed.data.id, parsed.data);
  // Keep the passages in step with the note; unchanged passages keep their ids, so
  // flashcards and mindmap nodes made from them stay linked.
  await syncNoteChunks(repo, { id: note.id, subjectId: note.subjectId, title: parsed.data.title, contentText: parsed.data.contentText });
  revalidatePath(`/subjects/${note.subjectId}`);
  return { ok: true, updatedAt };
}

export async function deleteNote(id: string): Promise<ActionResult> {
  if (!idSchema.safeParse(id).success) return { ok: false, error: "Note not found." };
  const repo = await getRepo();
  const note = await repo.getNote(id);
  if (!note) return { ok: false, error: "Note not found." };
  // Deleting a note that's being written out stops the recording and deletes what's left of it.
  const job = await repo.getRecordingJob();
  if (job && job.noteId === id) {
    const user = await requireUser();
    await endJob(repo, (p) => removeFiles(user, p), user.id, job, "note_gone");
  }
  await repo.deleteNote(id);
  revalidatePath(`/subjects/${note.subjectId}`);
  redirect(`/subjects/${note.subjectId}`);
}
