import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { supabaseRepo } from "./supabase";

// QA (docs/qa/progress.md): the streak's timestamp reads stop after 50 pages of 1000. They must read
// newest first so a capped read drops the oldest rows, never this week's.
type Call = { table: string; orders: [string, boolean][]; range: [number, number] };

/** A fake PostgREST builder over `total` rows, newest = highest index; records how it was asked. */
function fakeDb(total: number, col: string, calls: Call[]) {
  const rows = Array.from({ length: total }, (_, i) => ({ [col]: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() }));
  const builder = (table: string) => {
    const call: Call = { table, orders: [], range: [0, 0] };
    const b = {
      select: () => b, gte: () => b, eq: () => b,
      order: (c: string, o?: { ascending?: boolean }) => { call.orders.push([c, o?.ascending ?? true]); return b; },
      range: (from: number, to: number) => {
        call.range = [from, to];
        calls.push(call);
        const asc = call.orders[0]?.[1] ?? true;
        const sorted = asc ? rows : [...rows].reverse();
        return Promise.resolve({ data: sorted.slice(from, to + 1), error: null });
      },
    };
    return b;
  };
  return { from: builder } as unknown as SupabaseClient;
}

describe("supabase timestamp reads (streak)", () => {
  for (const [method, table, col] of [["listReviewTimes", "card_reviews", "reviewed_at"], ["listFocusTimes", "study_sessions", "ended_at"]] as const) {
    it(`${method}: newest first under the cap, returned oldest first`, async () => {
      const calls: Call[] = [];
      const db = fakeDb(50_500, col, calls);
      const repo = supabaseRepo(db, "u1", () => db);
      const out = await repo[method]("2025-01-01T00:00:00Z");
      expect(calls).toHaveLength(50);
      expect(calls.every((c) => c.table === table && c.orders[0][0] === col && c.orders[0][1] === false)).toBe(true);
      expect(out).toHaveLength(50_000);
      // The newest row survives the cap; the oldest 500 are the ones dropped.
      expect(out.at(-1)).toBe(new Date(Date.UTC(2026, 0, 1) + 50_499 * 60_000).toISOString());
      expect(out[0]).toBe(new Date(Date.UTC(2026, 0, 1) + 500 * 60_000).toISOString());
      expect([...out].sort()).toEqual(out);
    });
  }
});

describe("supabase hasWrittenNote (progress)", () => {
  it("selects only the id, at most one row, never the note text", async () => {
    const asked: { select?: string; or?: string; limit?: number; eq?: [string, string] } = {};
    const b = {
      select: (c: string) => { asked.select = c; return b; },
      eq: (c: string, v: string) => { asked.eq = [c, v]; return b; },
      or: (f: string) => { asked.or = f; return b; },
      limit: (n: number) => { asked.limit = n; return Promise.resolve({ data: [{ id: "n1" }], error: null }); },
    };
    const db = { from: (t: string) => { expect(t).toBe("notes"); return b; } } as unknown as SupabaseClient;
    expect(await supabaseRepo(db, "u1", () => db).hasWrittenNote("s1")).toBe(true);
    expect(asked).toEqual({ select: "id", eq: ["subject_id", "s1"], or: "title.neq.,content_text.neq.", limit: 1 });
  });
});
