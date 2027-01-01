import { afterEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "./repo/demo";
import type { Repo } from "./repo/types";

// QA re-test (docs/qa/recording-notes.md, "Re-test"): a signed-in student gets at most 24 upload
// targets for long-recording parts in 24 hours, then "Try again tomorrow". Storage is a stand-in.
let repo: Repo;
const signed: string[] = [];
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./session", () => ({
  getRepo: async () => repo,
  requireUser: async () => ({ id: repo.userId, email: null, demo: false, lastSignInAt: null }),
}));
vi.mock("./files", async (orig) => {
  const real = await orig<typeof import("./files")>();
  return {
    ...real,
    createSignedUpload: async (_user: unknown, path: string) => { signed.push(path); return { path, token: `t-${signed.length}` }; },
    readFile: async (_user: unknown, path: string) => store.files.get(path) ?? null,
    removeFiles: async (_user: unknown, paths: string[]) => { for (const p of paths) store.files.delete(p); },
  };
});
const jobs = await import("./recording-job");
const { RECORDING_TARGETS_PER_DAY } = await import("@/lib/limits/ai");

afterEach(() => { vi.restoreAllMocks(); });

describe("upload targets per day (re-test)", () => {
  it(`the ${RECORDING_TARGETS_PER_DAY + 1}th target in 24 hours is refused with "Try again tomorrow"; the day before doesn't count`, async () => {
    repo = demoRepo(crypto.randomUUID());
    const subjectId = (await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" })).id;
    // A target from yesterday, outside the window.
    store.uploadLog.push({ userId: repo.userId, at: new Date(Date.now() - 25 * 3600_000).toISOString(), kind: "recording" });
    const s = await jobs.startRecordingJob({ subjectId, name: "Lecture", ext: "webm", parts: [{ sec: 600, size: 1_000_000 }, { sec: 60, size: 100_000 }] });
    if (!s.ok || s.result.status !== "started") throw new Error(JSON.stringify(s));
    // A flaky connection asking again and again for part 1's target.
    for (let i = 0; i < RECORDING_TARGETS_PER_DAY; i++) {
      expect(await jobs.recordingPartUpload({ jobId: s.result.job.id, index: 0, size: 1_000_000 })).toMatchObject({ ok: true, upload: { mode: "supabase" } });
    }
    expect(await jobs.recordingPartUpload({ jobId: s.result.job.id, index: 0, size: 1_000_000 }))
      .toEqual({ ok: false, error: "You've uploaded a lot of recording parts today. Try again tomorrow." });
    expect(signed.length).toBe(RECORDING_TARGETS_PER_DAY);
  });
});
