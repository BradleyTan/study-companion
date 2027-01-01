import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { emptyRecordingFiles, sweepStaleRecordings } from "@/server/files";
import { sweepStaleRecordingJobs } from "@/server/recording-job";
import { supabaseRepo } from "@/server/repo/supabase";
import { isAuthorizedCron, pingDatabase } from "@/server/keep-awake";

// Called once a day by the Vercel cron (keep-awake ping + stale recording sweep) in vercel.json, which sends `Authorization: Bearer
// $CRON_SECRET`. Anyone else gets 401 and no database request is made.
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

export async function GET(request: Request) {
  if (!isAuthorizedCron(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return Response.json({ ok: false }, { status: 401, headers: HEADERS });
  }
  try {
    const pings = await pingDatabase(createSupabaseAdminClient());
    // Also: delete recordings nobody finished (recording-notes security review RN-3). A failure
    // here is logged but doesn't fail the keep-awake ping.
    // Long recordings nobody has touched for a day are stopped first (their parts go with them,
    // recording-notes.md 6.8), then any audio left behind is swept.
    const admin = createSupabaseAdminClient();
    const stoppedJobs = await sweepStaleRecordingJobs(
      async () => {
        const { data, error } = await admin.from("recording_jobs").select("user_id").lt("touched_at", new Date(Date.now() - 10 * 60_000).toISOString()).limit(500);
        if (error) throw new Error(error.message);
        return (data ?? []).map((r) => ({ userId: r.user_id as string }));
      },
      (userId) => supabaseRepo(admin, userId, () => admin),
      // Placeholders, not deletes: a stopped job's upload targets may still be live (security LR-S8).
      async (paths) => { if (paths.length) await emptyRecordingFiles(paths); },
    ).catch((e) => { console.error("recording job sweep", e instanceof Error ? e.message : e); return null; });
    const swept = await sweepStaleRecordings().catch((e) => { console.error("recording sweep", e instanceof Error ? e.message : e); return null; });
    return Response.json({ ok: true, pings, swept, stoppedJobs }, { headers: HEADERS });
  } catch (e) {
    console.error("keep-awake", e instanceof Error ? e.message : e);
    return Response.json({ ok: false }, { status: 503, headers: HEADERS });
  }
}
