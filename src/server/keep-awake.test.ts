import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAuthorizedCron, pingDatabase } from "./keep-awake";

const SECRET = "a-long-random-cron-secret-123";

describe("isAuthorizedCron", () => {
  it("accepts the exact bearer secret", () => {
    expect(isAuthorizedCron(`Bearer ${SECRET}`, SECRET)).toBe(true);
  });
  it("rejects a wrong, missing or differently formatted header", () => {
    expect(isAuthorizedCron("Bearer nope", SECRET)).toBe(false);
    expect(isAuthorizedCron(null, SECRET)).toBe(false);
    expect(isAuthorizedCron(SECRET, SECRET)).toBe(false);
    expect(isAuthorizedCron(`bearer ${SECRET}`, SECRET)).toBe(false);
  });
  it("rejects everything when the secret is unset or too short", () => {
    expect(isAuthorizedCron("Bearer ", undefined)).toBe(false);
    expect(isAuthorizedCron("Bearer ", "")).toBe(false);
    expect(isAuthorizedCron("Bearer short", "short")).toBe(false);
  });
});

function fakeDb(results: Array<{ error: { message: string } | null }>) {
  const select = vi.fn();
  results.forEach((r) => select.mockResolvedValueOnce(r));
  const from = vi.fn(() => ({ select }));
  return { db: { from } as unknown as SupabaseClient, from, select };
}

describe("pingDatabase", () => {
  it("makes head-only count requests on three tables", async () => {
    const { db, from, select } = fakeDb([{ error: null }, { error: null }, { error: null }]);
    await expect(pingDatabase(db)).resolves.toBe(3);
    expect(from.mock.calls.map((c: unknown[]) => c[0])).toEqual(["profiles", "subjects", "notes"]);
    expect(select.mock.calls.map((c: unknown[]) => c[0])).toEqual(["user_id", "id", "id"]);
    expect(select).toHaveBeenCalledWith("id", { count: "exact", head: true });
  });
  it("succeeds when at least one ping works", async () => {
    const { db } = fakeDb([{ error: { message: "x" } }, { error: null }, { error: { message: "y" } }]);
    await expect(pingDatabase(db)).resolves.toBe(1);
  });
  it("throws when every ping fails", async () => {
    const { db } = fakeDb([{ error: { message: "down" } }, { error: { message: "down" } }, { error: { message: "down" } }]);
    await expect(pingDatabase(db)).rejects.toThrow(/keep-awake failed/);
  });
});
