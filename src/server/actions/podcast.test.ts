import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demoRepo, store } from "../repo/demo";
import type { Repo } from "../repo/types";

let repo: Repo;
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("../session", () => ({ getRepo: async () => repo }));
const actions = await import("./podcast");
const { makePodcast } = await import("../podcast-make");
const { shelfView, playerView, podcastCount } = await import("../podcast");
const { utcDay } = await import("../ai");
const { syncNoteChunks } = await import("../passages");
const { timing } = await import("@/lib/ai/run");

const NOTE = [
  "Mitochondria produce most of the energy in eukaryotic cells through respiration.",
  "Osmosis is the movement of water across a partially permeable membrane.",
  "Ribosomes assemble proteins by reading messenger RNA in the cytoplasm.",
  "Chloroplasts capture sunlight and convert it into glucose during photosynthesis.",
  "Diffusion spreads particles from a region of higher concentration to lower concentration.",
  "Enzymes speed up chemical reactions without being consumed themselves.",
  "The nucleus stores genetic information inside chromosomes made of DNA.",
  "Lysosomes contain digestive enzymes that break down worn out organelles.",
  "The cell membrane controls which substances enter and leave the cell.",
  "Golgi bodies package proteins into vesicles for transport around the cell.",
  "Vacuoles in plant cells store water and keep the cell firm.",
  "Cytoplasm is the jelly where most chemical reactions in the cell happen.",
].join(" ");

async function setup(text = NOTE) {
  repo = demoRepo(crypto.randomUUID());
  const subject = await repo.createSubject({ name: "Bio", colour: "mint", emoji: "🧬" });
  const { id: noteId } = await repo.createNote(subject.id);
  await repo.updateNote(noteId, { title: "Cells", contentJson: {}, contentText: text });
  await syncNoteChunks(repo, { id: noteId, subjectId: subject.id, title: "Cells", contentText: text });
  return { subjectId: subject.id, noteId };
}
const used = () => repo.aiUsageCount(utcDay(), "podcast");
const input = (subjectId: string, noteId: string, extra: Record<string, unknown> = {}) =>
  ({ subjectId, sources: [{ type: "note", id: noteId }], length: "standard", ...extra });

async function made(extra: Record<string, unknown> = {}) {
  const { subjectId, noteId } = await setup();
  const r = await makePodcast(input(subjectId, noteId, extra));
  if (!r.ok || r.result.status !== "made") throw new Error(`not made: ${JSON.stringify(r)}`);
  return { subjectId, noteId, episodeId: r.result.episodeId, result: r.result };
}

beforeEach(() => {
  vi.stubEnv("GROQ_API_KEY", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_AI_TOKEN", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("makePodcast", () => {
  it("makes an episode with framing lines, cited teaching lines and uses one go", async () => {
    const { episodeId, result, subjectId } = await made();
    expect(result).toMatchObject({ title: expect.stringMatching(/^Talking through /), cached: false, sampled: false, quota: { used: 1, limit: 3 } });
    expect(await used()).toBe(1);
    const e = (await repo.getPodcast(episodeId))!;
    expect(e.subjectId).toBe(subjectId);
    expect(e.lines[0]).toMatchObject({ speaker: "sam", kind: "frame", cites: [] });
    expect(e.lines.at(-1)).toMatchObject({ kind: "frame" });
    const teach = e.lines.filter((l) => l.kind === "teach");
    expect(teach).toHaveLength(12);
    for (const l of teach) {
      expect(l.cites).toHaveLength(1);
      expect(l.cites[0]).toMatchObject({ title: "Cells", unit: "page", scan: false });
      expect(NOTE).toContain(l.cites[0].quote);
      expect(l.cites[0].chunkId).toBeTruthy();
    }
    expect(e.lines.map((l) => l.n)).toEqual(e.lines.map((_, i) => i + 1));
    expect(e.sources).toEqual([{ kind: "note", id: expect.any(String), title: "Cells", unit: "page", range: null, scan: false }]);
  });

  it("Quick makes a shorter episode", async () => {
    const { episodeId } = await made({ length: "quick" });
    const e = (await repo.getPodcast(episodeId))!;
    expect(e.length).toBe("quick");
    expect(e.lines.filter((l) => l.kind === "teach")).toHaveLength(6);
  });

  it("offers the shelf copy for the same notes and length without using a go; fresh makes another", async () => {
    const { subjectId, noteId, episodeId } = await made();
    const again = await makePodcast(input(subjectId, noteId));
    expect(again.ok && again.result).toMatchObject({ status: "already", episodeId });
    expect(await used()).toBe(1);
    const fresh = await makePodcast(input(subjectId, noteId, { fresh: true }));
    expect(fresh.ok && fresh.result.status).toBe("made");
    expect(await used()).toBe(2);
    expect(await podcastCount(repo, subjectId)).toBe(2);
  });

  it("saves a deleted episode again from the cache for free", async () => {
    const { subjectId, noteId, episodeId } = await made();
    expect((await actions.deletePodcast(episodeId)).ok).toBe(true);
    const r = await makePodcast(input(subjectId, noteId));
    expect(r.ok && r.result).toMatchObject({ status: "made", cached: true });
    expect(await used()).toBe(1);
  });

  it("says too_short for a tiny note and uses no go", async () => {
    const { subjectId, noteId } = await setup("Cells are small.");
    const r = await makePodcast(input(subjectId, noteId));
    expect(r.ok && r.result.status).toBe("too_short");
    expect(await used()).toBe(0);
  });

  it("refunds the go when the script has fewer than 6 teaching lines", async () => {
    const { subjectId, noteId } = await setup(NOTE.split(". ").slice(0, 4).join(". ") + ". " + "Short words here and there for padding the note out. ".repeat(3));
    const r = await makePodcast(input(subjectId, noteId, { length: "quick" }));
    expect(r.ok && r.result).toMatchObject({ status: "too_short", quota: { used: 0 } });
    expect(await used()).toBe(0);
  });

  it("stops at 3 episodes a day", async () => {
    const { subjectId, noteId } = await setup();
    for (let i = 0; i < 3; i++) expect((await makePodcast(input(subjectId, noteId, { fresh: true }))).ok).toBe(true);
    const r = await makePodcast(input(subjectId, noteId, { fresh: true }));
    expect(r.ok && r.result).toMatchObject({ status: "limit", quota: { used: 3, limit: 3 } });
    expect(await repo.listPodcasts(subjectId)).toHaveLength(3);
  });

  it("stops at 9 tries a day even when every try was refunded", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.spyOn(timing, "sleep").mockResolvedValue();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    for (let i = 0; i < 9; i++) {
      const r = await makePodcast(input(subjectId, noteId, { fresh: true }));
      expect(r.ok && r.result.status).toBe("failed");
    }
    expect(await used()).toBe(0);
    const r = await makePodcast(input(subjectId, noteId, { fresh: true }));
    expect(r.ok && r.result.status).toBe("limit");
  });

  it("a per-minute rate limit is 'busy' (try in a minute), not 'allowance', and gives the go back", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.spyOn(timing, "sleep").mockResolvedValue();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "45" } })));
    const r = await makePodcast(input(subjectId, noteId));
    expect(r.ok && r.result).toMatchObject({ status: "busy", quota: { used: 0, appAllowanceLeft: true } });
    expect(await used()).toBe(0);
    expect(await repo.listPodcasts(subjectId)).toHaveLength(0);
  });

  it("is 'allowance' once the app's own daily budget for the model is used up", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const before = new Map([...store.appUsage].map(([k, v]) => [k, { ...v }]));
    store.appUsage.set(`${utcDay()}|openai/gpt-oss-120b`, { requests: 0, tokens: 10_000_000 });
    try {
      const r = await makePodcast(input(subjectId, noteId));
      expect(r.ok && r.result).toMatchObject({ status: "allowance", quota: { used: 0, appAllowanceLeft: false } });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      // The demo store's app-wide budget is shared by every demo student: put it back.
      store.appUsage.clear();
      for (const [k, v] of before) store.appUsage.set(k, v);
    }
  });

  it("Groq's daily refusal is 'allowance' (try tomorrow), marks the model used up and gives the go back", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 429, headers: { "retry-after": "5000", "x-ratelimit-remaining-requests": "0" } }));
    vi.stubGlobal("fetch", fetchMock);
    const before = new Map([...store.appUsage].map(([k, v]) => [k, { ...v }]));
    try {
      const r = await makePodcast(input(subjectId, noteId));
      expect(r.ok && r.result).toMatchObject({ status: "allowance", quota: { used: 0, appAllowanceLeft: false } });
      expect(await used()).toBe(0);
      // The next student doesn't ask Groq again today.
      const again = await makePodcast(input(subjectId, noteId));
      expect(again.ok && again.result).toMatchObject({ status: "allowance" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      store.appUsage.clear();
      for (const [k, v] of before) store.appUsage.set(k, v);
    }
  });

  it("cancel aborts the AI request, refunds the go and saves nothing", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason ?? new DOMException("aborted", "AbortError")));
    }));
    vi.stubGlobal("fetch", fetchMock);
    const ctrl = new AbortController();
    const pending = makePodcast(input(subjectId, noteId), ctrl.signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    ctrl.abort();
    const r = await pending;
    expect(r.ok && r.result).toMatchObject({ status: "cancelled", quota: { used: 0 } });
    expect(await used()).toBe(0);
    expect(await repo.listPodcasts(subjectId)).toHaveLength(0);
  });

  it("a request cancelled in flight still counts its most tokens against the app-wide budget (security PA-1)", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const before = new Map(store.appUsage);
    try {
      const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }));
      vi.stubGlobal("fetch", fetchMock);
      const key = `${utcDay()}|openai/gpt-oss-120b`;
      const tokensBefore = store.appUsage.get(key)?.tokens ?? 0;
      const ctrl = new AbortController();
      const pending = makePodcast(input(subjectId, noteId), ctrl.signal);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      ctrl.abort();
      const r = await pending;
      expect(r.ok && r.result.status).toBe("cancelled");
      // At least a full reply (3,500) plus some prompt, never zero.
      expect((store.appUsage.get(key)?.tokens ?? 0) - tokensBefore).toBeGreaterThan(3500);
    } finally {
      store.appUsage.clear();
      for (const [k, v] of before) store.appUsage.set(k, v);
    }
  });

  it("a cancelled request before the AI call never reaches it", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await makePodcast(input(subjectId, noteId), ctrl.signal);
    expect(r.ok && r.result.status).toBe("cancelled");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await used()).toBe(0);
  });

  it("is not_configured in production without an AI key, and uses no go", async () => {
    const { subjectId, noteId } = await setup();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", "");
    const r = await makePodcast(input(subjectId, noteId));
    expect(r.ok && r.result.status).toBe("not_configured");
    expect(await used()).toBe(0);
  });

  it("is full at 50 episodes in a subject", async () => {
    const { subjectId, noteId } = await setup();
    const base = (await repo.getPodcast((await (async () => {
      const r = await makePodcast(input(subjectId, noteId));
      return r.ok && r.result.status === "made" ? r.result.episodeId : "";
    })()))!)!;
    for (let i = 1; i < 50; i++) {
      await repo.createPodcast({ subjectId, title: `Ep ${i}`, length: "quick", lines: base.lines, wordCount: 10, sources: base.sources, sampled: false, inputHash: `h${i}` });
    }
    const r = await makePodcast(input(subjectId, noteId, { fresh: true }));
    expect(r.ok && r.result.status).toBe("full");
    expect(await used()).toBe(1);
    await expect(repo.createPodcast({ subjectId, title: "x", length: "quick", lines: base.lines, wordCount: 1, sources: base.sources, sampled: false, inputHash: "z" })).rejects.toThrow("podcast limit reached");
  });

  it("rejects bad input and another student's subject or note", async () => {
    const { subjectId, noteId } = await setup();
    expect((await makePodcast({ subjectId, sources: [], length: "standard" })).ok).toBe(false);
    expect((await makePodcast({ ...input(subjectId, noteId), length: "epic" })).ok).toBe(false);
    expect((await makePodcast({ subjectId, sources: Array.from({ length: 6 }, () => ({ type: "note", id: crypto.randomUUID() })), length: "quick" })).ok).toBe(false);
    expect((await makePodcast({ subjectId, sources: [{ type: "note", id: noteId }, { type: "note", id: noteId }], length: "quick" })).ok).toBe(false);
    const mine = repo;
    const other = await setup();
    repo = mine;
    expect(await makePodcast(input(subjectId, other.noteId))).toMatchObject({ ok: false });
    expect(await makePodcast(input(other.subjectId, noteId))).toMatchObject({ ok: false, error: "Subject not found." });
  });
});

describe("podcast actions", () => {
  it("renames, deletes and restores only the student's own episodes", async () => {
    const { episodeId, subjectId } = await made();
    expect(await actions.renamePodcast({ id: episodeId, title: "  Cell\u202e biology \u200b recap " })).toEqual({ ok: true, title: "Cell biology recap" });
    expect((await repo.getPodcast(episodeId))!.title).toBe("Cell biology recap");
    expect((await actions.renamePodcast({ id: episodeId, title: "   " })).ok).toBe(false);
    expect((await actions.renamePodcast({ id: episodeId, title: "x".repeat(81) })).ok).toBe(false);

    expect((await actions.deletePodcast(episodeId)).ok).toBe(true);
    expect(await repo.listPodcasts(subjectId)).toHaveLength(0);
    expect((await actions.renamePodcast({ id: episodeId, title: "New" })).ok).toBe(false);
    expect((await actions.restorePodcast(episodeId)).ok).toBe(true);
    expect(await repo.listPodcasts(subjectId)).toHaveLength(1);

    // Another student can't see or touch it.
    const owner = repo;
    repo = demoRepo(crypto.randomUUID());
    expect(await actions.renamePodcast({ id: episodeId, title: "Mine now" })).toEqual({ ok: false, error: "Episode not found." });
    expect((await actions.deletePodcast(episodeId)).ok).toBe(false);
    expect((await actions.restorePodcast(episodeId)).ok).toBe(false);
    expect(await repo.getPodcast(episodeId)).toBeNull();
    repo = owner;
    expect((await repo.getPodcast(episodeId))!).toMatchObject({ title: "Cell biology recap", deletedAt: null });
    expect((await actions.deletePodcast("not-an-id")).ok).toBe(false);
  });

  it("loads the dialog options with the podcast quota", async () => {
    const { subjectId } = await setup();
    const r = await actions.loadPodcastOptions(subjectId);
    expect(r.ok && r.notes.map((n) => n.title)).toEqual(["Cells"]);
    expect(r.ok && r.quota).toMatchObject({ used: 0, limit: 3 });
    expect((await actions.loadPodcastOptions(crypto.randomUUID())).ok).toBe(false);
    expect((await actions.loadPodcastOptions("nope")).ok).toBe(false);
  });

  it("builds shelf and player views with passage links", async () => {
    const { episodeId, subjectId, noteId } = await made();
    const shelf = await shelfView(repo, subjectId);
    expect(shelf).toHaveLength(1);
    expect(shelf[0]).toMatchObject({ id: episodeId, length: "standard" });
    expect(shelf[0].sources[0]).toMatchObject({ title: "Cells", deleted: false, href: expect.stringContaining(noteId) });
    const view = await playerView(repo, (await repo.getPodcast(episodeId))!);
    const cite = view.lines.find((l) => l.kind === "teach")!.cites[0];
    expect(cite).toMatchObject({ deleted: false, href: expect.stringContaining(noteId) });
    expect(cite.label).toContain("Cells");
    // The note goes: its citations say so and lose their link.
    await repo.deleteNote(noteId);
    const after = await playerView(repo, (await repo.getPodcast(episodeId))!);
    expect(after.lines.find((l) => l.kind === "teach")!.cites[0]).toMatchObject({ deleted: true, href: null, chunkId: null });
  });
});
