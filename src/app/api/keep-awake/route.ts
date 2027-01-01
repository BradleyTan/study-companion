import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { sweepStaleRecordings } from "@/server/files";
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
    const swept = await sweepStaleRecordings().catch((e) => { console.error("recording sweep", e instanceof Error ? e.message : e); return null; });
    return Response.json({ ok: true, pings, swept }, { headers: HEADERS });
  } catch (e) {
    console.error("keep-awake", e instanceof Error ? e.message : e);
    return Response.json({ ok: false }, { status: 503, headers: HEADERS });
  }
}
