import { NextResponse } from "next/server";
import { makeRecordingNote } from "@/server/recording";
import { getCurrentUser } from "@/server/session";

// "Notes from a recording" (recording-notes.md 3.4). A route handler rather than a server action,
// like /api/podcast, so the student's Cancel (the browser aborting the fetch) reaches the speech
// and summary requests as `request.signal`. The body is only ids and a name: the audio itself
// went to Storage first.
export const maxDuration = 300;

const MAX_BODY = 2_000;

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
  const res = await makeRecordingNote(body, req.signal);
  return NextResponse.json(res, { headers });
}
