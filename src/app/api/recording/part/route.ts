import { NextResponse } from "next/server";
import { runRecordingPart } from "@/server/recording-job";
import { getCurrentUser } from "@/server/session";

// Long recordings (recording-notes.md 6.5): the tab that drives a job asks for one part at a time.
// A route handler rather than a server action, like /api/recording, so a closed tab's abort reaches
// the speech and summary requests as `request.signal`. Same locks: same origin, JSON only, signed
// in before the body is read, a small body (two ids).
export const maxDuration = 300;

const MAX_BODY = 500;

/** Only this site's own pages may ask (cookies are SameSite, this is a second lock). */
function sameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return site === "same-origin";
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!sameOrigin(req)) return NextResponse.json({ ok: false, error: "Not allowed." }, { status: 403, headers });
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return NextResponse.json({ ok: false, error: "Send JSON." }, { status: 415, headers });
  if (!(await getCurrentUser())) return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401, headers });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return NextResponse.json({ ok: false, error: "That request is too big." }, { status: 413, headers });
  const text = await req.text();
  if (text.length > MAX_BODY) return NextResponse.json({ ok: false, error: "That request is too big." }, { status: 413, headers });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ ok: false, error: "Send JSON." }, { status: 400, headers }); }
  const res = await runRecordingPart(body, req.signal);
  return NextResponse.json(res, { headers });
}
