import { describe, expect, it } from "vitest";
import { scanPageChunks } from "./chunks";

const para = (t: string) => Array.from({ length: 8 }, (_, i) => `${t} fact ${i + 1} is worth learning well for the exam.`).join(" ");

describe("a read page's passages", () => {
  it("carry the page number and sort in reading order across pages", () => {
    const p3 = scanPageChunks(3, [para("Osmosis"), para("Diffusion")].join("\n\n"));
    const p10 = scanPageChunks(10, para("Mitosis"));
    expect(p3.length).toBeGreaterThan(0);
    expect(p3.every((c) => c.page === 3)).toBe(true);
    expect(p3[0].ordinal).toBe(3000);
    expect(Math.max(...p3.map((c) => c.ordinal))).toBeLessThan(p10[0].ordinal);
  });

  it("an empty page has none", () => {
    expect(scanPageChunks(1, "")).toEqual([]);
  });
});
