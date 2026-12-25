import { describe, expect, it } from "vitest";
import { checkPageImage, detectImage, fitSize, nextRotation } from "./image";

const bytes = (...b: number[]) => new Uint8Array(b);

describe("page picture checks (magic bytes)", () => {
  it("knows JPEG, PNG and WebP by their first bytes, not their name or type", () => {
    expect(detectImage(bytes(0xff, 0xd8, 0xff, 0xe1, 0, 0))).toBe("image/jpeg");
    expect(detectImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(detectImage(new Uint8Array([...new TextEncoder().encode("RIFF"), 1, 2, 3, 4, ...new TextEncoder().encode("WEBPVP8 ")]))).toBe("image/webp");
    expect(detectImage(new TextEncoder().encode("RIFF1234WAVEfmt "))).toBeNull();
    expect(detectImage(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(detectImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(detectImage(new TextEncoder().encode("%PDF-1.7"))).toBeNull();
    expect(detectImage(bytes(0xff, 0xd8))).toBeNull();
  });

  it("refuses missing, empty, oversized and fake pictures", () => {
    expect(checkPageImage(null)).toEqual({ ok: false, error: "missing" });
    expect(checkPageImage(bytes())).toEqual({ ok: false, error: "missing" });
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect(checkPageImage(big)).toEqual({ ok: false, error: "too_big" });
    expect(checkPageImage(new TextEncoder().encode("<html>"))).toEqual({ ok: false, error: "not_image" });
    expect(checkPageImage(bytes(0xff, 0xd8, 0xff, 0xdb))).toEqual({ ok: true, mime: "image/jpeg" });
  });
});

describe("turning and scaling", () => {
  it("turns 90° clockwise and wraps", () => {
    expect([0, 90, 180, 270].map(nextRotation)).toEqual([90, 180, 270, 0]);
    expect(nextRotation(-90)).toBe(0);
  });

  it("fits the long side to 2,000 px, swapping sides when turned, never enlarging", () => {
    expect(fitSize(4000, 3000)).toEqual({ width: 2000, height: 1500 });
    expect(fitSize(4000, 3000, 90)).toEqual({ width: 1500, height: 2000 });
    expect(fitSize(800, 600, 270)).toEqual({ width: 600, height: 800 });
    expect(fitSize(0, 0)).toEqual({ width: 1, height: 1 });
  });
});
