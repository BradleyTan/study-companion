import { expect, test, type Locator, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, smallTargets, startDemo } from "./helpers";

// Long recordings, up to 2 hours in parts (docs/design/screens/recording-notes.md section 6).
// Demo build: each part is faked in about 2 seconds by the local transcript, so a 25-minute file
// (3 parts) runs end to end in a few seconds. The WAV is cut in the browser with fresh headers.

/** Mono 8-bit PCM WAV of `sec` seconds at 8 kHz (25 minutes is 12 MB). */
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

/** Picks the 25-minute WAV and starts making notes; returns at the writing-out step. */
async function startLong(page: Page, name = "Lecture 5"): Promise<Locator> {
  const dialog = await openDialog(page);
  await expect(dialog.getByTestId("listening-left")).toHaveText("2 hours of listening left today.");
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles({ name: "lecture-5.wav", mimeType: "audio/wav", buffer: LONG });
  await expect(dialog.getByText("lecture-5.wav · 25:00")).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText(/Long recordings take about as long as the recording itself to write out/)).toBeVisible();
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByTestId("make-recording-note").click();
  await expect(dialog.getByTestId("writing-out")).toBeVisible({ timeout: 30_000 });
  return dialog;
}

test("a 25-minute WAV is cut into 3 parts, uploaded, written out and summarised", async ({ page }, info) => {
  test.slow();
  await openSubject(page, "Biology");
  const dialog = await startLong(page);
  await expect(dialog.getByRole("progressbar", { name: "Writing out" })).toHaveAttribute("aria-valuetext", /of 3 parts/);
  await expect(dialog.getByTestId("writing-line")).toContainText(/Writing out: \d of 3 parts|Writing the summary/);
  await expectNoHorizontalScroll(page);
  if (info.project.name === "mobile") expect(await smallTargets(page)).toEqual([]);
  const made = page.getByTestId("recording-made");
  await expect(made).toBeVisible({ timeout: 60_000 });
  await expect(made).toContainText("Recording: Lecture 5");
  await expect(made).toContainText("25:00 of audio");
  await expect(made).toContainText("summary +");
  await expect(made.getByTestId("quota-chip")).toHaveText("2 of 3 left today");
  await expectNoA11yViolations(page);
  await made.getByRole("link", { name: "Open note" }).click();
  await expect(page).toHaveURL(/\/notes\//);
  const editor = page.locator(".tiptap");
  await expect(editor).toContainText("Written out from your recording");
  await expect(editor).not.toContainText("Still writing");
  await expect(editor.getByRole("heading", { name: "Summary" })).toBeVisible();
  await expect(editor.getByRole("heading", { name: "What was said" })).toBeVisible();
  await expect(editor).toContainText("⏱ 10:00");
  await expect(editor).toContainText("⏱ 20:00");
  // Finished: an ordinary, editable note again.
  await expect(editor).toHaveAttribute("contenteditable", "true");
  // Listening time used: 25 minutes of today's 2 hours.
  await page.goBack();
  const again = await openDialog(page);
  await expect(again.getByTestId("listening-left")).toHaveText("1 h 35 min of listening left today.");
});

test("reloading the page carries on writing out; the job strip shows it first and asks for the file again for its last part", async ({ page }) => {
  test.slow();
  await openSubject(page, "History");
  // Slow each part down so the reload lands before the third part has gone up.
  await page.route("**/api/recording/part", async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.continue().catch(() => {}); });
  const dialog = await startLong(page, "Tudors");
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await page.reload();
  const strip = page.getByTestId("job-strip");
  await expect(strip).toBeVisible();
  await expect(strip).toContainText("Recording: Tudors");
  await expect(strip.getByRole("progressbar")).toHaveAttribute("aria-valuetext", /of 3 parts/);
  await expectNoHorizontalScroll(page);
  // The reload carried on with the two parts already uploaded; the file's last part needs the file.
  await expect(strip.getByTestId("choose-file-again")).toBeVisible({ timeout: 60_000 });
  await expect(strip.getByTestId("job-chip")).toHaveText("Paused");
  await strip.getByTestId("choose-file-again-input").setInputFiles({ name: "lecture-5.wav", mimeType: "audio/wav", buffer: LONG });
  // Done: the strip goes and it is an ordinary note card again.
  await expect(strip).toBeHidden({ timeout: 60_000 });
  await expect(page.getByRole("link", { name: /Recording: Tudors/ })).toBeVisible();
});

test("Stop from the job strip keeps what was written, deletes the rest and makes the note editable", async ({ page }) => {
  test.slow();
  await openSubject(page, "Law");
  // Each part takes a while, so there is time to stop between parts.
  await page.route("**/api/recording/part", async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.continue(); });
  const dialog = await startLong(page, "Contracts");
  await dialog.getByRole("button", { name: "Keep working" }).click();
  await expect(dialog).toBeHidden();
  const strip = page.getByTestId("job-strip");
  await expect(strip).toBeVisible();
  await strip.getByRole("button", { name: "Stop writing out Contracts" }).click();
  const confirm = page.getByRole("dialog", { name: "Stop writing out Contracts?" });
  await expect(confirm).toContainText("delete the rest of the recording. You can't undo this.");
  await expect(confirm.getByRole("button", { name: "Keep going" })).toBeFocused();
  await confirm.getByTestId("confirm-stop-job").click();
  await expect(strip).toBeHidden();
  await page.getByRole("link", { name: /Recording: Contracts/ }).click();
  const editor = page.locator(".tiptap");
  await expect(editor).toContainText(/We stopped after \d+:\d\d of 25:00, so there's no summary\./);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(editor.getByRole("heading", { name: "Summary" })).toHaveCount(0);
});

test("the note is read-only while it's written out, with a status line", async ({ page }) => {
  test.slow();
  await openSubject(page, "Drama");
  await page.route("**/api/recording/part", async (route) => { await new Promise((r) => setTimeout(r, 2000)); await route.continue(); });
  const dialog = await startLong(page, "Hamlet");
  await dialog.getByRole("link", { name: "Open note" }).click();
  await expect(page.getByTestId("recording-note")).toBeVisible();
  await expect(page.getByTestId("status-line")).toContainText(/Writing out: \d of 3 parts|Writing the summary/);
  const view = page.getByRole("textbox", { name: "Recording: Hamlet" });
  await expect(view).toHaveAttribute("aria-readonly", "true");
  await expect(page.getByText("You can edit this note once it's finished.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  // When it's done the page becomes the ordinary editor.
  await expect(page.locator(".tiptap[contenteditable=true]")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".tiptap").getByRole("heading", { name: "Summary" })).toBeVisible();
});

// CI (other fonts and emoji) drew the header a few px wider than here, so with the recording pill it
// scrolled sideways at 375 and 412 px. The header must keep its padding free, not just fit the screen.
for (const width of [375, 412]) {
  test(`${width} px: with the recording pill the header keeps clear of the screen edge`, async ({ browser }) => {
    test.slow();
    const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await openSubject(page, "Edge");
    // Slow parts, so the pill is still there when it is measured.
    await page.route("**/api/recording/part", async (route) => { await new Promise((r) => setTimeout(r, 4000)); await route.continue().catch(() => {}); });
    const dialog = await startLong(page, "Edge");
    await dialog.getByRole("button", { name: "Keep working" }).click();
    const pill = page.getByTestId("recording-pill");
    await expect(pill).toBeVisible();
    // The compact form is what shows (the longer one is in the markup, hidden under 640 px).
    await expect.poll(() => pill.innerText()).toMatch(/^\d\/3$|^⏳$/);
    const menu = (await page.getByRole("button", { name: "Menu" }).boundingBox())!;
    // The nav keeps its own side padding (12 px on the narrowest phones) clear.
    expect(menu.x + menu.width).toBeLessThanOrEqual(width - 12);
    await expectNoHorizontalScroll(page);
    await context.close();
  });
}

test("on a phone, a long M4A is refused with the spec's copy and the two ways on", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openSubject(page, "Phone");
  const dialog = await openDialog(page);
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await expect(dialog.getByText("On a phone, files over 10 minutes need to be MP3 or WAV.")).toBeVisible();
  // The browser reads the length from the bytes; the name says M4A.
  await dialog.getByTestId("audio-input").setInputFiles({ name: "lecture.m4a", mimeType: "audio/mp4", buffer: LONG });
  await expect(dialog.getByRole("alert")).toHaveText(
    "This M4A file is 25:00 long. On a phone, long recordings need to be MP3 or WAV. Save it as MP3 first, or record the lecture in StudyNest instead. It also works on a computer.",
    { timeout: 15_000 },
  );
  await expect(dialog.getByRole("button", { name: "Choose another file" })).toBeVisible();
  await expect(dialog.getByTestId("make-recording-note")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await context.close();
});
