import { expect, test, type Locator, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, smallTargets, startDemo } from "./helpers";

// QA for long recordings (docs/qa/recording-notes.md, "Long recordings"; recording-notes.md section 6).
// Demo build: the local transcript fakes each part in about 2 seconds; nothing calls Groq.

test.use({
  permissions: ["microphone"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

function wav(sec: number, rate = 8000): Buffer {
  const n = Math.round(rate * sec);
  const b = Buffer.alloc(44 + n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write("data", 36); b.writeUInt32LE(n, 40);
  for (let i = 0; i < n; i++) b[44 + i] = 128 + Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 20);
  return b;
}
const LONG = wav(25 * 60);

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

async function pickLong(page: Page, name: string): Promise<Locator> {
  const dialog = await openDialog(page);
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles({ name: "lecture.wav", mimeType: "audio/wav", buffer: LONG });
  await expect(dialog.getByText("lecture.wav · 25:00")).toBeVisible({ timeout: 15_000 });
  await dialog.getByLabel("Name").fill(name);
  return dialog;
}

async function startLong(page: Page, name: string): Promise<Locator> {
  const dialog = await pickLong(page, name);
  await dialog.getByTestId("make-recording-note").click();
  await expect(dialog.getByTestId("writing-out")).toBeVisible({ timeout: 30_000 });
  return dialog;
}

const slowParts = (page: Page, ms: number) => page.route("**/api/recording/part", async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.continue().catch(() => {}); });

test("header pill while the dialog is closed: name, parts, link to the note; gone when done", async ({ page }) => {
  test.slow();
  await openSubject(page, "Pill");
  await slowParts(page, 1500);
  const dialog = await startLong(page, "Cells");
  await dialog.getByRole("button", { name: "Keep working" }).click();
  const pill = page.getByTestId("recording-pill");
  await expect(pill).toBeVisible();
  await expect(pill).toHaveAccessibleName(/^Writing out Cells, \d of 3 parts$/);
  await expect(pill).toHaveAttribute("href", /\/subjects\/.+\/notes\/.+/);
  await expectNoHorizontalScroll(page);
  await expect(pill).toBeHidden({ timeout: 60_000 });
  // Done with the dialog closed: the toast with Open note.
  await expect(page.getByText("Your note from Cells is ready")).toBeVisible();
});

test("tab closed mid-job: a new tab shows Paused with Continue, which carries on to the end", async ({ context }) => {
  test.setTimeout(240_000);
  const page = await context.newPage();
  await openSubject(page, "Resume");
  await slowParts(page, 2500);
  const dialog = await startLong(page, "Mitosis");
  await expect(dialog.getByRole("progressbar", { name: "Writing out" })).toHaveAttribute("aria-valuetext", /of 3 parts/);
  const url = page.url();
  await page.close();
  // The closed tab's driver goes quiet; after 90 s another tab may take over. Until then: "on another tab".
  const next = await context.newPage();
  await next.goto(url);
  const strip = next.getByTestId("job-strip");
  await expect(strip).toBeVisible();
  await expect(strip.getByTestId("job-line")).toHaveText(/of 3 parts · (on another tab|carry on within \d+ h or it stops)/);
  // Either way Stop is offered with its full name; Continue only once paused.
  await expect(strip.getByRole("button", { name: "Stop writing out Mitosis" })).toBeVisible();
  await expect(strip.getByTestId("continue-job")).toBeVisible({ timeout: 120_000 });
  await expect(strip.getByTestId("job-chip")).toHaveText("Paused");
  await expect(strip.getByTestId("continue-job")).toHaveAccessibleName("Continue writing out Mitosis");
  await expectNoA11yViolations(next);
  await strip.getByTestId("continue-job").click();
  await expect(strip.getByTestId("job-chip")).toHaveText(/Writing out|Summary|Paused/);
  // The file's last part never went up (parts go up just in time, LR-11): once the uploaded ones are
  // written out, the strip asks for the same file again and carries on from there.
  await expect(strip.getByTestId("choose-file-again")).toBeVisible({ timeout: 60_000 });
  await expect(strip.getByTestId("job-line")).toHaveText("2 of 3 parts · choose lecture.wav again to carry on");
  await expect(strip.getByTestId("choose-file-again")).toHaveAccessibleName("Choose lecture.wav again to carry on writing out Mitosis");
  // The wrong file is refused with the right name.
  await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "other.wav", mimeType: "audio/wav", buffer: wav(60) });
  await expect(strip.getByRole("alert")).toHaveText("That isn't the same file. Choose “lecture.wav” (25:00) to carry on.");
  await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture.wav", mimeType: "audio/wav", buffer: LONG });
  await expect(strip).toBeHidden({ timeout: 60_000 });
  await expect(next.getByRole("link", { name: /Recording: Mitosis/ })).toBeVisible();
});

test("a second tab shows progress only ('on another tab'), with no Continue", async ({ context }) => {
  test.slow();
  const page = await context.newPage();
  await openSubject(page, "Two tabs");
  const dialog = await startLong(page, "Genetics");
  // Once this tab has written a part it certainly holds the job.
  await expect(dialog.getByTestId("writing-line")).toContainText(/Writing out: [12] of 3 parts/, { timeout: 30_000 });
  const other = await context.newPage();
  await other.goto(page.url());
  const strip = other.getByTestId("job-strip");
  await expect(strip).toBeVisible();
  await expect(strip.getByTestId("job-line")).toHaveText(/\d of 3 parts · on another tab|All 3 parts written out/);
  await expect(strip.getByRole("button", { name: "Stop writing out Genetics" })).toBeVisible();
  await expect(strip.getByTestId("continue-job")).toHaveCount(0);
  await expect(other.getByTestId("recording-pill")).toHaveCount(0);
  await expect(strip).toBeHidden({ timeout: 90_000 });
});

test("Stop confirm by keyboard: focus starts on Keep going, Escape keeps going and focus goes back to Stop", async ({ page }) => {
  test.slow();
  await openSubject(page, "Keys");
  await slowParts(page, 3000);
  const dialog = await startLong(page, "Keyboard");
  await dialog.getByRole("button", { name: "Keep working" }).click();
  const stop = page.getByTestId("job-strip").getByRole("button", { name: "Stop writing out Keyboard" });
  await stop.focus();
  await page.keyboard.press("Enter");
  const confirm = page.getByRole("dialog", { name: "Stop writing out Keyboard?" });
  await expect(confirm.getByRole("button", { name: "Keep going" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId("job-strip")).toBeVisible();
  await expect(stop).toBeFocused();
});

test("Cancel while uploading: nothing saved, the go and the listening time come back", async ({ page }) => {
  test.slow();
  await openSubject(page, "Cancel");
  // Slow the demo part uploads (server actions are POSTs to the page) so the uploading step can be seen.
  await page.route(/\/subjects\//, async (route) => {
    if (route.request().method() === "POST" && (route.request().postData() ?? "").includes("part.wav")) await new Promise((r) => setTimeout(r, 2500));
    await route.continue().catch(() => {});
  });
  const dialog = await pickLong(page, "Cancelled");
  await dialog.getByTestId("make-recording-note").click();
  await expect(dialog.getByTestId("long-making").getByText(/Uploading part \d of 3/)).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole("progressbar", { name: "Uploading" })).toHaveAttribute("aria-valuetext", /of 3 parts uploaded/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const confirm = page.getByRole("dialog", { name: "Stop uploading?" });
  await expect(confirm.getByRole("button", { name: "Keep uploading" })).toBeFocused();
  await confirm.getByRole("button", { name: "Stop" }).click();
  await expect(dialog).toBeHidden();
  // Finding LR-9: the "Stop uploading?" confirm stays open (modal, invisible inside the closed dialog,
  // so the page is inert) until the cancel request returns; wait for it before clicking again.
  await page.waitForFunction(() => !Array.from(document.querySelectorAll("dialog")).some((d) => d.open), null, { timeout: 15_000 });
  const again = await openDialog(page);
  await expect(again.getByTestId("quota-chip")).toHaveText("3 of 3 left today");
  await expect(again.getByTestId("listening-left")).toHaveText("2 hours of listening left today.");
  await again.getByRole("button", { name: "Close" }).click();
  await expect(page.getByTestId("job-strip")).toHaveCount(0);
});

test("375 px, dark mode, reduced motion: writing-out step stacks Keep working on top; strip and note have no sideways scroll and no animation", async ({ browser }) => {
  test.slow();
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, colorScheme: "dark", reducedMotion: "reduce", hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openSubject(page, "Narrow");
  await slowParts(page, 2500);
  const dialog = await startLong(page, "A very long lecture name that should truncate on a phone");
  const keep = (await dialog.getByRole("button", { name: "Keep working" }).boundingBox())!;
  const open = (await dialog.getByRole("link", { name: "Open note" }).boundingBox())!;
  expect(keep.y).toBeLessThan(open.y);
  expect(keep.height).toBeGreaterThanOrEqual(44);
  expect(open.height).toBeGreaterThanOrEqual(44);
  expect(await dialog.locator(".progress-fill").first().evaluate((el) => getComputedStyle(el).transitionDuration)).toMatch(/^0s/);
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  await dialog.getByRole("button", { name: "Keep working" }).click();
  const strip = page.getByTestId("job-strip");
  await expect(strip).toBeVisible();
  // The strip itself fits (the header with the pill is finding LR-2, tested below).
  expect(await strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect((await strip.boundingBox())!.x + (await strip.boundingBox())!.width).toBeLessThanOrEqual(375);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  await strip.getByRole("link", { name: "Open note" }).click();
  await expect(page.getByTestId("recording-note")).toBeVisible();
  expect((await page.getByTestId("status-line").boundingBox())!.width).toBeLessThanOrEqual(375);
  await expectNoA11yViolations(page);
  const p = page.locator(".para-in").first();
  if (await p.count()) expect(await p.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  await context.close();
});

// Finding LR-2: at 375 px the header pill ("🎙 0 of 3", 60 px) pushes the ⋯ menu 11 px past the
// screen edge, so every page scrolls sideways while a long recording is written out in this tab.
test("finding LR-2: at 375 px the header with the recording pill has no sideways scroll", async ({ browser }) => {
  test.slow();
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openSubject(page, "Pill narrow");
  await slowParts(page, 3000);
  const dialog = await startLong(page, "Tiny");
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await expect(page.getByTestId("recording-pill")).toBeVisible();
  const menu = (await page.getByRole("button", { name: "Menu" }).boundingBox())!;
  expect(menu.x + menu.width).toBeLessThanOrEqual(375);
  await expectNoHorizontalScroll(page);
  await context.close();
});

test("closing mid-recording after 10 minutes asks first, focus on Keep recording", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "fake microphone is a Chromium flag");
  test.slow();
  await page.clock.install();
  await openSubject(page, "Discard");
  const dialog = await openDialog(page);
  await dialog.getByTestId("start-recording").click();
  await expect(dialog.getByTestId("recording")).toBeVisible();
  for (let i = 0; i < 11; i++) { await page.clock.fastForward("01:00"); await page.waitForTimeout(80); }
  await expect(dialog.getByTestId("recording")).toContainText("REC 11:0");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Throw away this 11-minute recording?" });
  await expect(confirm.getByRole("button", { name: "Keep recording" })).toBeFocused();
  await confirm.getByRole("button", { name: "Keep recording" }).click();
  await expect(dialog.getByTestId("recording")).toBeVisible();
});

// Finding LR-1: the recording clock and each part's length are wall-clock time. When the laptop
// sleeps (or the page is frozen) mid-recording no audio is captured, but the clock jumps on waking:
// the part is then claimed as 25 minutes, over the 10 min + 75 s a part may be, and Make notes is
// refused by the server's validation. Expected: the recording can still be made into notes.
test("finding LR-1: a laptop that sleeps mid-recording can still make notes", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "fake microphone is a Chromium flag");
  test.slow();
  await page.clock.install();
  await openSubject(page, "Sleep");
  const dialog = await openDialog(page);
  await dialog.getByTestId("start-recording").click();
  await expect(dialog.getByTestId("recording")).toContainText("REC 0:0");
  await page.clock.fastForward("00:05");
  // The lid closes for 25 minutes: timers fire once on waking. Nothing was recorded meanwhile, so the
  // clock counts only the audio that arrived (fixed: it used to jump by 25 minutes).
  await page.clock.fastForward("25:00");
  await page.waitForTimeout(500);
  await expect(dialog.getByTestId("recording")).toContainText(/REC 0:\d\d/);
  await dialog.getByTestId("stop-recording").click();
  await expect(dialog.getByText(/Your recording · 0:\d\d/)).toBeVisible();
  await dialog.getByTestId("make-recording-note").click();
  await expect(page.getByTestId("recording-made")).toBeVisible({ timeout: 30_000 });
  // And never the raw validation text.
  await expect(page.getByText(/expected number/)).toHaveCount(0);
});

// Finding LR-10: the app shell's job state is seeded once from the layout and never picks up a job
// started after this tab opened (another tab or device). Navigating in this tab then shows the job's
// note as an ordinary card, with no strip, Continue or Stop, until a full reload.
test("finding LR-10: a tab that was already open shows a job started in another tab", async ({ context }) => {
  test.setTimeout(120_000);
  const a = await context.newPage();
  await openSubject(a, "Sync");
  const subjectUrl = a.url();
  await a.getByRole("link", { name: "StudyNest" }).first().click();
  await expect(a).toHaveURL(/\/subjects$/);
  const b = await context.newPage();
  await b.goto(subjectUrl);
  await slowParts(b, 5000);
  await startLong(b, "Elsewhere");
  await b.close();
  await a.bringToFront();
  await a.getByRole("link", { name: /Sync/ }).first().click();
  await expect(a.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
  await expect(a.getByTestId("job-strip")).toBeVisible({ timeout: 5_000 });
});
