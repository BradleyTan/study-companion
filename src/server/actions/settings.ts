"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { settingsUpdate } from "@/lib/validation";
import { createSupabaseAdminClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { demoDeleteUser } from "../repo/demo";
import { removeFiles, removeSourceFolder, removeAllRecordings } from "../files";
import { DEMO_COOKIE, getRepo, requireUser } from "../session";
import { firstIssue, type ActionResult } from "./result";

export async function updateSettings(raw: unknown): Promise<ActionResult> {
  const parsed = settingsUpdate.safeParse(raw);
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) };
  await (await getRepo()).updateProfile(parsed.data);
  return { ok: true };
}

export async function deleteAccount(confirmText: string): Promise<ActionResult> {
  if (confirmText !== "DELETE") return { ok: false, error: "Type DELETE in capitals to confirm." };
  const user = await requireUser();
  if (user.demo) {
    demoDeleteUser(user.id);
    (await cookies()).delete(DEMO_COOKIE);
    redirect("/?deleted=1");
  }
  // Deleting everything needs a recent sign-in, so an unattended laptop isn't enough.
  const signedIn = user.lastSignInAt ? Date.parse(user.lastSignInAt) : 0;
  if (Date.now() - signedIn > 10 * 60 * 1000) {
    return { ok: false, error: "For safety, sign out and sign in again, then delete your account within 10 minutes." };
  }
  const repo = await getRepo();
  // The calendar link stops working at once, before anything else (the cascade would remove it too).
  await repo.deleteCalendarLink();
  // Files aren't covered by the database cascade, so remove them first.
  const paths: string[] = [];
  const sourceIds: string[] = [];
  for (const s of await repo.listSubjects()) {
    for (const x of await repo.listSources(s.id)) { paths.push(x.storagePath); sourceIds.push(x.id); }
  }
  await removeFiles(user, paths);
  for (const id of sourceIds) await removeSourceFolder(user, id);
  // Recording audio waiting to be written out, and placeholders (security review LR-S4).
  await removeAllRecordings(user);
  const admin = createSupabaseAdminClient();
  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) return { ok: false, error: "We couldn't delete your account. Please try again." };
  await (await createSupabaseServerClient()).auth.signOut();
  redirect("/?deleted=1");
}
