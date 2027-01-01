import { describe, expect, it } from "vitest";
import { measureAudio } from "./audio-length";

/** A mono 16-bit PCM WAV; `claimSec` lets the header claim a different length than the data holds. */
function wav(sec: number, claimSec = sec): Uint8Array {
  const rate = 8000;
  const n = Math.round(rate * sec);
  const claimed = Math.round(rate * claimSec) * 2;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + claimed, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(claimed, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 3) * 3000), 44 + i * 2);
  return new Uint8Array(b);
}

describe("measureAudio", () => {
  it("reads a WAV's length from the file itself", async () => {
    expect(await measureAudio(wav(3), "wav")).toBeCloseTo(3, 1);
    // A header that claims 2 hours over 1 second of data measures the data really there.
    expect(await measureAudio(wav(1, 7200), "wav")).toBeCloseTo(1, 1);
    expect(await measureAudio(wav(700), "wav")).toBeGreaterThan(600);
  });
  it("is null for bytes that aren't audio", async () => {
    expect(await measureAudio(new Uint8Array([0x4f, 0x67, 0x67, 0x53, ...new Array(60).fill(7)]), "ogg")).toBeNull();
    expect(await measureAudio(new TextEncoder().encode("<html></html>"), "mp3")).toBeNull();
  });
});
