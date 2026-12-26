import { NextResponse } from "next/server";
import { makePodcast } from "@/server/podcast-make";
import { getCurrentUser } from "@/server/session";

// "Make a podcast" (podcast.md 5.2). A route handler rather than a server action so that the
// student's Cancel (the browser aborting the fetch) reaches the AI request as `request.signal`:
// aborted before the reply, nothing is saved and the go is given back.
export const maxDuration = 300;

const MAX_BODY = 4_000;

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
  // A declared size over the limit is refused before the body is read (security review PA-2).
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return NextResponse.json({ ok: false, error: "That request is too big." }, { status: 413, headers });
  const text = await req.text();
  if (text.length > MAX_BODY) return NextResponse.json({ ok: false, error: "That request is too big." }, { status: 413, headers });
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ ok: false, error: "Send JSON." }, { status: 400, headers }); }
  const res = await makePodcast(body, req.signal);
  return NextResponse.json(res, { headers });
}
