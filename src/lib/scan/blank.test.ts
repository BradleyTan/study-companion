import { describe, expect, it } from "vitest";
import { BLANK_SAMPLE, looksBlank } from "./blank";

const N = BLANK_SAMPLE;
function page(fill: [number, number, number, number], ink: (x: number, y: number) => boolean = () => false) {
  const px = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4;
    px.set(ink(x, y) ? [20, 20, 30, 255] : fill, i);
  }
  return px;
}

describe("the free blank-page check", () => {
  it("skips white, grey-paper and transparent pages", () => {
    expect(looksBlank(page([255, 255, 255, 255]), N, N)).toBe(true);
    expect(looksBlank(page([200, 196, 180, 255]), N, N)).toBe(true);
    expect(looksBlank(page([0, 0, 0, 0]), N, N)).toBe(true);
  });

  it("sends a page with a few lines of writing", () => {
    expect(looksBlank(page([250, 250, 250, 255], (x, y) => y % 8 === 0 && x > 4 && x < 50), N, N)).toBe(false);
  });

  it("sends even faint marks (lenient: a missed blank costs nothing, a skipped page would)", () => {
    expect(looksBlank(page([255, 255, 255, 255], (x, y) => y === 30 && x < 20), N, N)).toBe(false);
  });

  it("never calls broken input blank", () => {
    expect(looksBlank(new Uint8ClampedArray(10), N, N)).toBe(false);
    expect(looksBlank(new Uint8ClampedArray(0), 0, 0)).toBe(false);
  });
});
