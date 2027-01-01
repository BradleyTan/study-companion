import { expect, test, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, startDemo } from "./helpers";

// Phase 2: notes from a recording (docs/design/screens/recording-notes.md). Demo mode has no AI
// key, so the deterministic local transcript (an enzymes explanation) and the local summary stand
// in. The microphone is Chromium's fake device, so recording runs end to end too.

test.use({
  permissions: ["microphone"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

/** A mono 16-bit PCM WAV of `sec` seconds of a quiet tone. */
function wav(sec: number): Buffer {
  const rate = 8000;
  const n = Math.round(rate * sec);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 3000), 44 + i * 2);
  return b;
}

async function openSubject(page: Page, name: string) {
  await startDemo(page);
  await createSubject(page, name);
  await page.getByRole("link", { name: new RegExp(name) }).first().click();
  await expect(page.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
}

test("upload an audio file and get a note with a summary and what was said", async ({ page }) => {
  await openSubject(page, "Biology");
  await page.getByRole("button", { name: "Make a note from a recording" }).click();
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await expect(dialog.getByTestId("quota-chip")).toHaveText("3 of 3 left today");
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles({ name: "week_3_enzymes.wav", mimeType: "audio/wav", buffer: wav(3) });
  await expect(dialog.getByText("Your file · 0:03")).toBeVisible();
  await expect(dialog.getByLabel("Name")).toHaveValue("week 3 enzymes");
  await expectNoA11yViolations(page);
  await expectNoHorizontalScroll(page);
  await dialog.getByLabel("Name").fill("Enzymes lecture");
  await dialog.getByRole("button", { name: "Make notes" }).click();
  const made = page.getByTestId("recording-made");
  await expect(made).toBeVisible({ timeout: 30_000 });
  await expect(made).toContainText("Recording: Enzymes lecture");
  await expect(made).toContainText("summary +");
  await expect(made.getByTestId("quota-chip")).toHaveText("2 of 3 left today");
  await made.getByRole("link", { name: "Open note" }).click();
  await expect(page).toHaveURL(/\/notes\//);
  const editor = page.locator(".tiptap");
  await expect(editor).toContainText("Written out from your recording");
  await expect(editor.getByRole("heading", { name: "Summary" })).toBeVisible();
  await expect(editor.getByRole("heading", { name: "What was said" })).toBeVisible();
  await expect(editor).toContainText("An enzyme is a protein that acts as a biological catalyst.");
});

test("refuses a file that isn't audio before uploading", async ({ page }) => {
  await openSubject(page, "History");
  await page.getByRole("button", { name: "Make a note from a recording" }).click();
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await dialog.getByRole("button", { name: "Upload audio" }).click();
  await dialog.getByTestId("audio-input").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 not audio") });
  await expect(dialog.getByRole("alert")).toHaveText("We couldn't play that file. Try an MP3, M4A or WAV.");
});

test("record with the microphone, pause, stop and make the note", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "fake microphone is a Chromium flag");
  await openSubject(page, "Chemistry");
  await page.getByRole("button", { name: "Make a note from a recording" }).click();
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await dialog.getByTestId("start-recording").click();
  const rec = dialog.getByTestId("recording");
  await expect(rec).toContainText("REC 0:01", { timeout: 5_000 });
  await expect(dialog.getByTestId("record-hint")).toHaveText("Up to 2 hours");
  await dialog.getByRole("button", { name: "Pause" }).click();
  await expect(rec).toContainText("PAUSED");
  await dialog.getByRole("button", { name: "Resume" }).click();
  await expect(rec).toContainText("REC 0:02");
  await expectNoHorizontalScroll(page);
  await dialog.getByTestId("stop-recording").click();
  await expect(dialog.getByText(/Your recording · 0:0\d/)).toBeVisible();
  await expect(dialog.getByLabel("Name")).toHaveValue(/^Recording \d{1,2} \w{3}, \d\d:\d\d$/);
  await dialog.getByRole("button", { name: "Make notes" }).click();
  await expect(page.getByTestId("recording-made")).toBeVisible({ timeout: 30_000 });
  // Closing goes back to the subject, where the new note is listed.
  await page.getByTestId("recording-made").getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("link", { name: /Recording: Recording/ }).first()).toBeVisible();
});

test("closing mid-recording throws it away and frees the microphone", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "fake microphone is a Chromium flag");
  await openSubject(page, "Physics");
  await page.getByRole("button", { name: "Make a note from a recording" }).click();
  const dialog = page.getByRole("dialog", { name: "Notes from a recording" });
  await dialog.getByTestId("start-recording").click();
  await expect(dialog.getByTestId("recording")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Make a note from a recording" }).click();
  await expect(dialog.getByTestId("start-recording")).toBeVisible();
});
