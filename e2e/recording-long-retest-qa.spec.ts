import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, startDemo } from "./helpers";

// QA re-test of the long-recording fixes (docs/qa/recording-notes.md, "Re-test"). Demo build: the
// local transcript fakes each part in about 2 seconds; nothing calls Groq.

test.use({
  permissions: ["microphone"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

/** An 8-bit mono PCM WAV; `bytes` of data at `rate` Hz (so the same size can have another length). */
function wavBytes(bytes: number, rate: number): Buffer {
  const b = Buffer.alloc(44 + bytes);
  b.write("RIFF", 0); b.writeUInt32LE(36 + bytes, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write("data", 36); b.writeUInt32LE(bytes, 40);
  for (let i = 0; i < bytes; i++) b[44 + i] = 128 + Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 20);
  return b;
}
const wav = (sec: number, rate = 8000) => wavBytes(Math.round(rate * sec), rate);
const LONG = wav(25 * 60);
/** Same name and byte size as LONG, but 12:30 long (16 kHz). */
const SAME_SIZE_OTHER_LENGTH = wavBytes(8000 * 25 * 60, 16000);

async function openSubject(page: Page, name: string) {
  await startDemo(page);
  await createSubject(page, name);
  await page.getByRole("link", { name: new RegExp(name) }).first().click();
  await expect(page.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
}

async function openDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Make a note from a recording" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await expect(dialog.getByTestId("quota-chip")).toBeVisible();
  return dialog;
}

async function startLong(page: Page, name: string, file = { name: "lecture.wav", mimeType: "audio/wav", buffer: LONG }): Promise<Locator> {
  const dialog = await openDialog(page);
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles(file);
  await expect(dialog.getByText(`${file.name} · 25:00`)).toBeVisible({ timeout: 15_000 });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByTestId("make-recording-note").click();
  await expect(dialog.getByTestId("writing-out")).toBeVisible({ timeout: 60_000 });
  return dialog;
}

/** How often each "⏱ m:ss" mark appears in the finished note. */
async function marks(page: Page, noteName: RegExp): Promise<Record<string, number>> {
  await page.getByRole("link", { name: noteName }).first().click();
  await expect(page.getByRole("textbox").first()).toBeVisible();
  const text = await page.locator("main").innerText();
  const out: Record<string, number> = {};
  for (const m of text.match(/⏱ \d+:\d\d/g) ?? []) out[m] = (out[m] ?? 0) + 1;
  return out;
}

/**
 * Starts a file job in a desktop context whose driver never reaches the server (its part requests
 * are held), then closes that context: the job is left with the file's first 2 parts in Storage and
 * no tab driving it. Returns the subject URL and the signed-in state for another device.
 */
async function leaveFileJob(browser: Browser, subject: string, name: string, file: { name: string; mimeType: string; buffer: Buffer }) {
  const desk = await browser.newContext({ permissions: [] });
  const page = await desk.newPage();
  await openSubject(page, subject);
  await page.route("**/api/recording/part", () => { /* held: this tab never drives */ });
  await startLong(page, name, file);
  const url = page.url();
  const state = await desk.storageState();
  await desk.close();
  return { url, state };
}

test.describe("choosing the file again after the tab closed", () => {
  test.skip(({ isMobile }) => isMobile, "desktop flow; the phone flows are below");

  test("a reload claims the job at once (previous id); a wrong file is refused; the right one resumes from part 3 with no part written twice", async ({ page }) => {
    test.setTimeout(180_000);
    await openSubject(page, "Rechoose");
    // The first part request reaches the server (which gives this page the job and writes part 1),
    // but its answer is held, so this page never uploads part 3; the reload lands meanwhile.
    let sent = 0;
    await page.route("**/api/recording/part", async (route) => {
      sent++;
      const res = await route.fetch().catch(() => null);
      await new Promise((r) => setTimeout(r, 20_000));
      if (res) await route.fulfill({ response: res }).catch(() => {});
    });
    await startLong(page, "Krebs");
    await expect.poll(() => sent).toBeGreaterThan(0);
    await page.waitForTimeout(3000); // the server has written part 1 and holds the job for this page
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.reload();
    const strip = page.getByTestId("job-strip");
    await expect(strip).toBeVisible();
    // Without the previous page's id the reload would be "on another tab" for 90 s; it carries on at once.
    await expect(strip.getByTestId("choose-file-again")).toBeVisible({ timeout: 30_000 });
    await expect(strip.getByTestId("job-line")).toHaveText("2 of 3 parts · choose lecture.wav again to carry on");
    await expect(strip.getByTestId("choose-file-again")).toHaveAccessibleName("Choose lecture.wav again to carry on writing out Krebs");
    const wrong = "That isn't the same file. Choose “lecture.wav” (25:00) to carry on.";
    // Same name, another size.
    await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture.wav", mimeType: "audio/wav", buffer: wav(24 * 60) });
    await expect(strip.getByRole("alert")).toHaveText(wrong);
    // Same name and size, another length (cuts into other parts).
    await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture.wav", mimeType: "audio/wav", buffer: SAME_SIZE_OTHER_LENGTH });
    await expect(strip.getByRole("alert")).toHaveText(wrong);
    // Another name, same bytes.
    await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture (1).wav", mimeType: "audio/wav", buffer: LONG });
    await expect(strip.getByRole("alert")).toHaveText(wrong);
    await expect(strip.getByTestId("job-line")).toHaveText("2 of 3 parts · choose lecture.wav again to carry on");
    await expectNoA11yViolations(page);
    // The right file: carries on from part 3 and finishes.
    await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture.wav", mimeType: "audio/wav", buffer: LONG });
    await expect(strip).toBeHidden({ timeout: 60_000 });
    expect(await marks(page, /Recording: Krebs/)).toEqual({ "⏱ 10:00": 1, "⏱ 20:00": 1 });
  });

  test("another computer: Continue writes out the 2 parts in Storage, then asks for the file and finishes", async ({ browser }) => {
    test.setTimeout(180_000);
    const { url, state } = await leaveFileJob(browser, "Elsewhere", "Glycolysis", { name: "lecture.wav", mimeType: "audio/wav", buffer: LONG });
    const other = await browser.newContext({ storageState: state });
    const page = await other.newPage();
    await page.goto(url);
    const strip = page.getByTestId("job-strip");
    // 2 parts wait in Storage: an ordinary Continue first. If the closed tab had claimed the job, it
    // counts as driving until its claim goes stale (RECORDING_DRIVER_STALE_MS, 90 s), so allow that.
    await expect(strip.getByTestId("continue-job")).toBeVisible({ timeout: 100_000 });
    await strip.getByTestId("continue-job").click();
    await expect(strip.getByTestId("choose-file-again")).toBeVisible({ timeout: 30_000 });
    await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture.wav", mimeType: "audio/wav", buffer: LONG });
    await expect(strip).toBeHidden({ timeout: 60_000 });
    expect(await marks(page, /Recording: Glycolysis/)).toEqual({ "⏱ 10:00": 1, "⏱ 20:00": 1 });
    await other.close();
  });
});

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => isMobile, "makes its own desktop and phone contexts");

  async function phone(browser: Browser, state: Awaited<ReturnType<BrowserContext["storageState"]>>) {
    return browser.newContext({ storageState: state, viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });
  }

  test("a job from an M4A can't be picked up again on a phone (spec copy); Stop still works", async ({ browser }) => {
    test.setTimeout(180_000);
    // The computer decodes it (the bytes are WAV; the name says M4A, so it takes the decode path).
    const file = { name: "lecture.m4a", mimeType: "audio/mp4", buffer: LONG };
    const { url, state } = await leaveFileJob(browser, "Phone M4A", "Osmosis", file);
    const ctx = await phone(browser, state);
    const page = await ctx.newPage();
    await page.goto(url);
    const strip = page.getByTestId("job-strip");
    await strip.getByTestId("continue-job").click();
    await expect(strip.getByTestId("choose-file-again")).toBeVisible({ timeout: 30_000 });
    await expectNoHorizontalScroll(page);
    await strip.getByTestId("choose-file-again-input").setInputFiles(file);
    await expect(strip.getByRole("alert")).toHaveText("On a phone, long recordings need to be MP3 or WAV. Carry on from a computer, or stop and keep what's written.");
    await expectNoHorizontalScroll(page);
    await strip.getByRole("button", { name: "Stop writing out Osmosis" }).click();
    await page.getByRole("dialog", { name: "Stop writing out Osmosis?" }).getByRole("button", { name: "Stop" }).click();
    await expect(strip).toBeHidden({ timeout: 15_000 });
    await ctx.close();
  });

  test("a job from a WAV is picked up again on a phone and finishes", async ({ browser }) => {
    test.setTimeout(180_000);
    const file = { name: "lecture.wav", mimeType: "audio/wav", buffer: LONG };
    const { url, state } = await leaveFileJob(browser, "Phone WAV", "Meiosis", file);
    const ctx = await phone(browser, state);
    const page = await ctx.newPage();
    await page.goto(url);
    const strip = page.getByTestId("job-strip");
    await strip.getByTestId("continue-job").click();
    await expect(strip.getByTestId("choose-file-again")).toBeVisible({ timeout: 30_000 });
    const btn = (await strip.getByTestId("choose-file-again").boundingBox())!;
    expect(btn.height).toBeGreaterThanOrEqual(44);
    await strip.getByTestId("choose-file-again-input").setInputFiles(file);
    await expect(strip).toBeHidden({ timeout: 60_000 });
    expect(await marks(page, /Recording: Meiosis/)).toEqual({ "⏱ 10:00": 1, "⏱ 20:00": 1 });
    await ctx.close();
  });
});

for (const width of [375, 412]) {
  test(`${width} px: the header pill is compact ("n/3", then an hourglass while waiting), 44 px, inside the screen`, async ({ browser }) => {
    test.slow();
    const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openSubject(page, `Pill ${width}`);
    // The first answer is passed on as it is (slowly); later ones become "busy, wait 5 minutes".
    let answers = 0;
    await page.route("**/api/recording/part", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      answers++;
      if (answers === 1) await new Promise((r) => setTimeout(r, 4000));
      else if (body?.ok && body.result?.job) body.result = { status: "waiting", job: { ...body.result.job, waitSec: 300, waitReason: "busy" } };
      await route.fulfill({ response: res, json: body }).catch(() => {});
    });
    const dialog = await startLong(page, "Tiny");
    await dialog.getByRole("button", { name: "Keep working" }).click();
    const pill = page.getByTestId("recording-pill");
    const menuInside = async () => {
      const menu = (await page.getByRole("button", { name: "Menu" }).boundingBox())!;
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      const box = (await pill.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      await expectNoHorizontalScroll(page);
    };
    await expect(pill).toHaveText(/^\d\/3$/, { useInnerText: true });
    await expect(pill).toHaveAccessibleName(/^Writing out Tiny, \d of 3 parts$/);
    await menuInside();
    await expect(pill).toHaveText("⏳", { useInnerText: true, timeout: 15_000 });
    await expect(pill).toHaveAccessibleName("Writing out Tiny, waiting for free listening time");
    await menuInside();
    await expect(page.getByTestId("job-strip").getByTestId("job-line")).toHaveText(/of 3 parts · carrying on in about 5 min/);
    await expectNoA11yViolations(page);
    await context.close();
  });
}

test("a slow connection: a file's parts go up one at a time, in order, never two at once", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop flow");
  test.setTimeout(180_000);
  await openSubject(page, "Slow");
  // Each part: a target (server action, JSON with its index), then the demo upload (server action,
  // multipart, whose body Playwright can't read). The upload takes 3 s here.
  let inFlight = 0;
  let most = 0;
  const order: number[] = [];
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() !== "POST" || !req.headers()["next-action"]) return route.fallback();
    const type = req.headers()["content-type"] ?? "";
    const m = /^\[\{"jobId":"[^"]+","index":(\d+),"size":\d+\}\]$/.exec(req.postData() ?? "");
    if (m) order.push(Number(m[1]));
    if (!type.startsWith("multipart/form-data")) return route.fallback();
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 3000));
    await route.continue().catch(() => {});
    inFlight--;
  });
  const dialog = await startLong(page, "Dial-up");
  await expect(dialog.getByTestId("writing-out")).toBeVisible();
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await expect(page.getByTestId("job-strip")).toBeHidden({ timeout: 90_000 });
  expect(most).toBe(1);
  expect(order).toEqual([0, 1, 2]);
});

test("a laptop that sleeps 25 minutes mid-way through an 11-minute recording: the clock and the parts count only recorded time, and it's made into notes", async ({ page, browserName, isMobile }) => {
  test.skip(browserName !== "chromium" || isMobile, "fake microphone is a Chromium flag; desktop flow");
  test.setTimeout(180_000);
  await page.clock.install();
  await openSubject(page, "Sleepy");
  const dialog = await openDialog(page);
  await dialog.getByTestId("start-recording").click();
  await expect(dialog.getByTestId("recording")).toContainText("REC 0:0");
  for (let i = 0; i < 11; i++) { await page.clock.fastForward("01:00"); await page.waitForTimeout(80); }
  await expect(dialog.getByTestId("recording")).toContainText("REC 11:0");
  // The lid closes for 25 minutes.
  await page.clock.fastForward("25:00");
  await page.waitForTimeout(500);
  await expect(dialog.getByTestId("recording")).toContainText(/REC 11:\d\d/);
  await page.clock.fastForward("01:00");
  await page.waitForTimeout(200);
  await expect(dialog.getByTestId("recording")).toContainText(/REC 12:\d\d/);
  await dialog.getByTestId("stop-recording").click();
  await expect(dialog.getByText(/12:\d\d recorded · 2 parts/)).toBeVisible();
  await dialog.getByTestId("make-recording-note").click();
  await expect(page.getByText(/expected number|Too big/)).toHaveCount(0);
  await expect(dialog.getByTestId("writing-out")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("recording-made")).toBeVisible({ timeout: 90_000 });
});
