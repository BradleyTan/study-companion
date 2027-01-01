import { expect, test, type Locator, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, smallTargets, startDemo } from "./helpers";

// QA for "Notes from a recording" (docs/qa/recording-notes.md, spec docs/design/screens/recording-notes.md).
// Demo build: the local transcript and summary stand in for Groq. Server answers that demo mode
// can't produce (busy, used up, no speech…) are played with page.route on /api/recording.

test.use({
  permissions: ["microphone"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

/** Mono PCM WAV of `sec` seconds (8 kHz, or `rate`). `bits` 8 and a low rate keep long files small. */
function wav(sec: number, opts: { bits?: 8 | 16; seed?: number; rate?: number } = {}): Buffer {
  const bits = opts.bits ?? 16;
  const bytes = bits / 8;
  const rate = opts.rate ?? 8000;
  const n = Math.round(rate * sec);
  const b = Buffer.alloc(44 + n * bytes);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * bytes, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * bytes, 28); b.writeUInt16LE(bytes, 32); b.writeUInt16LE(bits, 34);
  b.write("data", 36); b.writeUInt32LE(n * bytes, 40);
  const f = 440 + (opts.seed ?? 0) * 37;
  if (bits === 16) for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * f) * 3000), 44 + i * 2);
  else for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(Math.sin((i / rate) * 2 * Math.PI * f) * 20);
  return b;
}

async function openSubject(page: Page, name: string) {
  await startDemo(page);
  await createSubject(page, name);
  await page.getByRole("link", { name: new RegExp(name) }).first().click();
  await expect(page.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
}

async function openDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Make a note from a recording" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("quota-chip")).toBeVisible();
  return dialog;
}

async function pickWav(dialog: Locator, name: string, buffer: Buffer) {
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles({ name, mimeType: "audio/wav", buffer });
}

async function makeFromFile(page: Page, name: string, buffer: Buffer) {
  const dialog = await openDialog(page);
  await pickWav(dialog, name, buffer);
  await dialog.getByTestId("make-recording-note").click();
  const made = page.getByTestId("recording-made");
  await expect(made).toBeVisible({ timeout: 30_000 });
  return made;
}

test("empty notes box: new copy and the three buttons; on a phone every control is at least 44 px", async ({ page }, info) => {
  const phone = info.project.name === "mobile";
  await openSubject(page, "Biology");
  await expect(page.getByText("No notes yet. Type your first one, let us make notes from your lecture files or a web page, or record a lecture.")).toBeVisible();
  const btn = page.getByRole("button", { name: "Make a note from a recording" });
  await expect(btn).toHaveText("🎙 From a recording");
  await expect(page.getByRole("link", { name: /Write a note/ }).or(page.getByRole("button", { name: /Write a note/ })).first()).toBeVisible();
  await expect(page.getByTestId("make-notes").first()).toBeVisible();
  if (phone) expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const dialog = await openDialog(page);
  if (phone) expect(await smallTargets(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await expect(dialog.getByText("MP3, M4A, WAV, WebM, OGG or FLAC, up to 2 hours.")).toBeHidden();
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await expect(dialog.getByText("MP3, M4A, WAV, WebM, OGG or FLAC, up to 2 hours.")).toBeVisible();
  await expect(dialog.getByTestId("audio-input")).toHaveAttribute("accept", /audio\/\*.*\.mp3.*\.m4a.*\.wav.*\.webm.*\.ogg.*\.oga.*\.flac/);
});

test("a file over 2 hours is refused before upload with its length", async ({ page }) => {
  await openSubject(page, "History");
  const dialog = await openDialog(page);
  await pickWav(dialog, "long lecture.wav", wav(2 * 3600 + 14 * 60 + 20, { bits: 8, rate: 4000 }));
  await expect(dialog.getByRole("alert")).toHaveText("That recording is 2:14:20 long. Notes from a recording work with up to 2 hours. Trim it, or record the part you need.", { timeout: 15_000 });
  await expect(dialog.getByTestId("make-recording-note")).toHaveCount(0);
});

test("a file over 25 MB that isn't audio is refused before upload", async ({ page }) => {
  await openSubject(page, "Law");
  const dialog = await openDialog(page);
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles({ name: "huge.mp3", mimeType: "audio/mpeg", buffer: Buffer.alloc(26 * 1024 * 1024, 1) });
  await expect(dialog.getByRole("alert")).toHaveText("We couldn't play that file. Try an MP3, M4A or WAV.", { timeout: 15_000 });
});

test("the same file again uses another go (nothing is cached); after 3 recordings the chip shows 0 and both start buttons are disabled", async ({ page }) => {
  test.slow();
  await openSubject(page, "Chemistry");
  let made = await makeFromFile(page, "one.wav", wav(3, { seed: 1 }));
  await expect(made.getByTestId("quota-chip")).toHaveText("2 of 3 left today");
  await made.getByRole("button", { name: "Close" }).click();
  // Exactly the same bytes: nothing is cached (security RN-4), so it uses a go.
  made = await makeFromFile(page, "one again.wav", wav(3, { seed: 1 }));
  await expect(made.getByTestId("quota-chip")).toHaveText("1 of 3 left today");
  await made.getByRole("button", { name: "Close" }).click();
  made = await makeFromFile(page, "two.wav", wav(3, { seed: 2 }));
  await expect(made.getByTestId("quota-chip")).toHaveText("0 of 3 left today");
  await made.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("link", { name: /Recording: one again/ }).first()).toBeVisible();
  const dialog = await openDialog(page);
  await expect(dialog.getByTestId("quota-chip")).toHaveText("0 of 3 left today");
  await expect(dialog.getByText("You've made 3 notes from recordings today. More tomorrow.")).toBeVisible();
  await dialog.getByRole("button", { name: "Record now" }).click();
  await expect(dialog.getByTestId("start-recording")).toBeDisabled();
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await expect(dialog.getByRole("button", { name: "Choose an audio file" })).toBeDisabled();
});

const messages: [string, Record<string, unknown>, string, boolean][] = [
  ["busy", { status: "busy", retryAfterSec: 130 }, "Lots of people are using this right now. Try again in about 3 minutes.", true],
  ["busy (no wait given)", { status: "busy", retryAfterSec: null }, "Lots of people are using this right now. Try again in about 1 minute.", true],
  // Refused with goes still left means the day's tries ran out (QA F5); the 0-left copy is checked above.
  ["limit", { status: "limit" }, "You've had all of today's tries at notes from recordings. More tomorrow.", false],
  ["allowance", { status: "allowance" }, "StudyNest's free listening time is used up for today. Try again tomorrow.", false],
  ["no_speech", { status: "no_speech" }, "We couldn't hear any words in that recording. Check the right microphone is picked, or try a file with speech in it.", true],
  ["too_long", { status: "too_long" }, "That recording is over 2 hours. Trim it, or record the part you need.", false],
  ["failed", { status: "failed" }, "Something went wrong on our side. Try again in a minute.", true],
  ["bad_file", { status: "bad_file" }, "We couldn't play that file. Try an MP3, M4A or WAV.", false],
  ["full", { status: "full" }, "A subject can hold up to 500 notes.", false],
  ["not_configured", { status: "not_configured" }, "AI isn't set up yet on this copy of StudyNest.", false],
];

for (const [label, result, copy, retry] of messages) {
  test(`message: ${label}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "copy check, one project is enough");
    await openSubject(page, `Msg ${label.replace(/\W/g, "").slice(0, 8)}`);
    await page.route("**/api/recording", (route) => route.fulfill({ json: { ok: true, result: { ...result, quota: { used: 0, limit: 3, left: 3 } } } }));
    const dialog = await openDialog(page);
    await pickWav(dialog, "talk.wav", wav(3));
    await dialog.getByLabel("Name").fill("My talk");
    await dialog.getByTestId("make-recording-note").click();
    await expect(dialog.getByText(copy)).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByRole("heading", { name: "Notes from a recording" })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Try again" })).toHaveCount(retry ? 1 : 0);
    if (retry) {
      await dialog.getByRole("button", { name: "Try again" }).click();
      await expect(dialog.getByLabel("Name")).toHaveValue("My talk");
    }
  });
}

test("Cancel while writing: back to the file, nothing saved, the go kept", async ({ page }) => {
  await openSubject(page, "Physics");
  await page.route("**/api/recording", () => { /* never answers: held until Cancel */ });
  const dialog = await openDialog(page);
  await pickWav(dialog, "held.wav", wav(3));
  await dialog.getByTestId("make-recording-note").click();
  await expect(dialog.getByRole("status")).toHaveText("Writing out what was said…", { timeout: 15_000 });
  await expect(dialog.getByRole("status")).toHaveAttribute("aria-live", "polite");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog.getByText("Your file · 0:03")).toBeVisible();
  await expect(dialog.getByTestId("quota-chip")).toHaveText("3 of 3 left today");
  await page.reload();
  await expect(page.getByText(/No notes yet/)).toBeVisible();
});

test("closing the dialog while writing carries on and a toast offers Open note", async ({ page }) => {
  await openSubject(page, "Geography");
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  await page.route("**/api/recording", async (route) => { await gate; await route.continue(); });
  const dialog = await openDialog(page);
  await pickWav(dialog, "rivers.wav", wav(3));
  await dialog.getByTestId("make-recording-note").click();
  await expect(dialog.getByRole("status")).toHaveText("Writing out what was said…", { timeout: 15_000 });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  release();
  const toast = page.getByText(/note from rivers is ready/);
  await expect(toast).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: "Open note" }).click();
  await expect(page).toHaveURL(/\/notes\//);
  await expect(page.locator(".tiptap")).toContainText("Written out from your recording \"rivers\"");
});

test("microphone refused: the spec's message, no recording state", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await openSubject(page, "Music");
  const dialog = await openDialog(page);
  await dialog.getByTestId("start-recording").click();
  await expect(dialog.getByRole("alert")).toHaveText("StudyNest can't hear you. Allow the microphone for this site in your browser settings, or upload a file instead.");
  await expect(dialog.getByTestId("recording")).toHaveCount(0);
});

test("no MediaRecorder: opens on Upload audio with Record now disabled and the hint", async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, "MediaRecorder"); });
  await openSubject(page, "Art");
  const dialog = await openDialog(page);
  await expect(dialog.getByRole("button", { name: "Upload audio" })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("button", { name: "Record now" })).toBeDisabled();
  await expect(dialog.getByText("Recording isn't available in this browser. Upload a file instead.")).toBeVisible();
});

test("the recording clock uses wall-clock time, starts a new part every 10 minutes and stops itself at 2 hours", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "fake microphone is a Chromium flag");
  test.slow();
  await page.clock.install();
  await openSubject(page, "Maths");
  const dialog = await openDialog(page);
  await dialog.getByTestId("start-recording").click();
  const rec = dialog.getByTestId("recording");
  await expect(rec).toBeVisible();
  // One jump, timers fire at most once (like a throttled background tab): the clock still shows the real time.
  await page.clock.fastForward("03:05");
  await expect(rec).toContainText("REC 3:05");
  await expect(dialog.getByTestId("record-hint")).toHaveText("Up to 2 hours");
  // Then five minutes at a time, so each 10-minute part is cut on time (silently: no text changes).
  for (let m = 5; m < 115; m += 5) {
    await page.clock.fastForward(m === 5 ? "01:55" : "05:00");
    await page.waitForTimeout(150);
  }
  await expect(rec).toContainText(/REC 1:50:\d\d/);
  await expect(dialog.getByTestId("record-hint")).toHaveText(/^Up to 2 hours · (9|10) min left$/);
  await page.clock.fastForward("05:00");
  await expect(dialog.getByTestId("record-hint")).toHaveText("5 minutes left");
  await page.waitForTimeout(150);
  await page.clock.fastForward("05:00");
  await expect(dialog.getByText("We stopped at 2 hours.")).toBeVisible();
  await expect(dialog.getByText("2:00:00 recorded · 12 parts")).toBeVisible();
});

test("keyboard only: open, switch to upload and close with Escape", async ({ page }) => {
  await openSubject(page, "Drama");
  await page.getByRole("button", { name: "Make a note from a recording" }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await expect(dialog).toBeVisible();
  const upload = dialog.getByRole("button", { name: "Upload audio" });
  for (let i = 0; i < 6 && !(await upload.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(upload).toBeFocused();
  await page.keyboard.press("Space");
  await expect(upload).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("375 px, dark mode, reduced motion: no sideways scroll, no pulse, axe clean while recording and when done", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "fake microphone is a Chromium flag");
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, colorScheme: "dark", reducedMotion: "reduce", hasTouch: true, isMobile: true, permissions: ["microphone"] });
  const page = await context.newPage();
  await openSubject(page, "Dark");
  const dialog = await openDialog(page);
  await dialog.getByTestId("start-recording").click();
  await expect(dialog.getByTestId("recording")).toContainText("REC 0:01", { timeout: 5_000 });
  expect(await dialog.locator(".rec-pulse, [class*=rounded-full]").first().evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  expect(await smallTargets(page)).toEqual([]);
  await dialog.getByTestId("stop-recording").click();
  await expect(dialog.getByText(/Your recording · 0:0\d/)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await dialog.getByTestId("make-recording-note").click();
  await expect(page.getByTestId("recording-made")).toBeVisible({ timeout: 30_000 });
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  expect(await smallTargets(page)).toEqual([]);
  await context.close();
});

test("375 px notes header with a note: the three buttons wrap under the heading, each at least 44 px, no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await openSubject(page, "Header");
  await makeFromFile(page, "first.wav", wav(3)).then((m) => m.getByRole("button", { name: "Close" }).click());
  const heading = await page.getByRole("heading", { name: "Notes", exact: true }).boundingBox();
  for (const name of ["Make notes", "Make a note from a recording", "+ New note"]) {
    const b = (await page.getByRole("button", { name, exact: true }).first().boundingBox())!;
    expect(b.y).toBeGreaterThan(heading!.y);
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(b.x + b.width).toBeLessThanOrEqual(375);
  }
  await expectNoHorizontalScroll(page);
});
