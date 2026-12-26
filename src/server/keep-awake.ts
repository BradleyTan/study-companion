import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Daily keep-awake ping (Vercel cron → /api/keep-awake). Supabase pauses Free projects that get
// too few database requests in a week ("a few user requests to the database each day" keeps one
// awake), so this makes a few tiny real queries through the Data API once a day. It reads only
// row counts (head requests, no rows come back) and writes nothing. Free: one Vercel Hobby cron.

/** True only when CRON_SECRET is set (16+ chars) and the request carries `Bearer <CRON_SECRET>`. */
export function isAuthorizedCron(authHeader: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !authHeader) return false;
  // Compare fixed-length hashes so the check takes the same time whatever was sent.
  const a = createHash("sha256").update(authHeader).digest();
  const b = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b);
}

// Table and a column it has (profiles is keyed by user_id, not id).
const PINGS = [
  ["profiles", "user_id"],
  ["subjects", "id"],
  ["notes", "id"],
] as const;

/** Runs the pings. Returns how many succeeded; throws if none did. */
export async function pingDatabase(db: SupabaseClient): Promise<number> {
  let ok = 0;
  const errors: string[] = [];
  for (const [table, column] of PINGS) {
    const { error } = await db.from(table).select(column, { count: "exact", head: true });
    if (error) errors.push(`${table}: ${error.message}`);
    else ok += 1;
  }
  if (ok === 0) throw new Error(`keep-awake failed (${errors.join("; ")})`);
  return ok;
}
