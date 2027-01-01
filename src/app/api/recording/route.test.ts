import { beforeEach, describe, expect, it, vi } from "vitest";

// Security review (docs/security/recording-notes.md RN-8): the /api/recording locks in front of makeRecordingNote.
const user = { current: { id: "u1" } as { id: string } | null };
const make = vi.fn(async () => ({ ok: true, result: { status: "missing", quota: { used: 0, limit: 3, left: 3 } } }));
vi.mock("@/server/session", () => ({ getCurrentUser: async () => user.current }));
vi.mock("@/server/recording", () => ({ makeRecordingNote: make }));
const { POST } = await import("./route");

const body = JSON.stringify({ subjectId: "x", name: "Lecture" });
function req(headers: Record<string, string>, data: string = body) {
  return new Request("https://app.test/api/recording", { method: "POST", headers: { host: "app.test", ...headers }, body: data });
}
const ok = { "sec-fetch-site": "same-origin", origin: "https://app.test", "content-type": "application/json" };

beforeEach(() => { user.current = { id: "u1" }; make.mockClear(); });

describe("POST /api/recording", () => {
  it("passes a same-origin JSON request from a signed-in student to makeRecordingNote", async () => {
    const res = await POST(req(ok));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(make).toHaveBeenCalledTimes(1);
  });

  it("refuses another site, a missing origin and a different host", async () => {
    expect((await POST(req({ ...ok, "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await POST(req({ "content-type": "application/json" }))).status).toBe(403);
    expect((await POST(req({ ...ok, "sec-fetch-site": "", origin: "https://evil.test" }))).status).toBe(403);
    expect((await POST(req({ ...ok, origin: "null" }))).status).toBe(403);
    expect(make).not.toHaveBeenCalled();
  });

  it("refuses non-JSON (a cross-site form can't send application/json without a preflight)", async () => {
    expect((await POST(req({ ...ok, "content-type": "text/plain" }))).status).toBe(415);
    expect(make).not.toHaveBeenCalled();
  });

  it("refuses a signed-out caller", async () => {
    user.current = null;
    expect((await POST(req(ok))).status).toBe(401);
    expect(make).not.toHaveBeenCalled();
  });

  it("refuses a body over 2,000 characters, by declared size before reading it, and by real size", async () => {
    expect((await POST(req({ ...ok, "content-length": "5000000" }))).status).toBe(413);
    expect((await POST(req(ok, JSON.stringify({ pad: "x".repeat(2_100) })))).status).toBe(413);
    expect((await POST(req(ok, "{not json"))).status).toBe(400);
    expect(make).not.toHaveBeenCalled();
  });
});
