import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, startDemo } from "./helpers";

// Phase 2: reading scans and handwritten notes (docs/design/screens/scan-reading.md). Demo mode
// uses the deterministic local reader ("Sample text read from page N."), so every state is testable.
const fixture = (name: string) => path.join(__dirname, "fixtures", name);
const panelTitle = (page: Page) => page.getByRole("region").getByRole("heading", { level: 2 }).first();

async function openSubject(page: Page, name: string) {
  await startDemo(page);
  await createSubject(page, name);
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByText("Drop a PDF, PowerPoint or photos of your notes here")).toBeVisible();
}

test("photos of notes: order and turn them, read the pages, fix the text, make flashcards", async ({ page }) => {
  test.setTimeout(90_000);
  await openSubject(page, "Biology");
  await expect(page.getByRole("button", { name: "Add photos of handwritten notes" })).toBeVisible();
  await expect(page.getByText("PDF or PPTX up to 25 MB. Photos: JPG, PNG or WebP, up to 20.")).toBeVisible();

  await page.locator("#photo-input").setInputFiles([fixture("notes-1.jpg"), fixture("notes-2.png")]);
  const tray = page.getByRole("dialog", { name: "New notes from photos" });
  await expect(tray).toBeVisible();
  await expect(tray.getByLabel("Name")).toHaveValue(/^Handwritten notes, \d{1,2} [A-Z][a-z]{2}$/);
  await expect(tray.getByText("Pages are read in this order. Turn any that are sideways.")).toBeVisible();
  await expect(tray.getByRole("button", { name: "Move page 1 earlier" })).toBeDisabled();
  await tray.getByRole("button", { name: "Turn page 2" }).click();
  await tray.getByRole("button", { name: "Move page 2 earlier" }).click();
  await expect(tray.getByText("Page moved to 1 of 2.")).toBeAttached();
  await expect(tray.getByText("notes-2.png")).toBeVisible();
  await expect(tray.getByTestId("quota-chip")).toHaveText("10 of 10 left today");

  // An empty name is caught before anything uploads.
  await tray.getByLabel("Name").fill("");
  await tray.getByRole("button", { name: "Read 2 pages" }).click();
  await expect(tray.getByRole("alert").filter({ hasText: "Give your notes a name." })).toBeVisible();
  await tray.getByLabel("Name").fill("Week 3 notes");
  await expectNoA11yViolations(page);
  // 375 px: the tray rows (72 px picture, name, four 44 px buttons) fit without sideways scroll.
  await page.setViewportSize({ width: 375, height: 760 });
  await expectNoHorizontalScroll(page);
  await tray.getByRole("button", { name: "Read 2 pages" }).click();

  // The scan page opens with reading already started.
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Week 3 notes" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("2 pages read", { exact: true })).toBeVisible();
  await expect(page.getByText("Photos · 2 pages · all read")).toBeVisible();
  await expect(page.getByText("Read from scan.", { exact: true })).toBeVisible();
  const page1 = page.locator("#page-1");
  await expect(page1.getByTestId("page-text")).toContainText("Sample text read from page 1.");
  await expect(page1.getByRole("img", { name: "Page 1" })).toBeVisible();
  await expectNoA11yViolations(page);
  await expectNoHorizontalScroll(page);
  for (const b of await page.locator("#page-1").getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(36);

  // Fix the text of page 1: saved as the student's text, never using a read.
  await page1.getByRole("button", { name: "Fix text on page 1" }).click();
  const area = page1.getByLabel("Text on page 1");
  await expect(area).toBeFocused();
  await area.fill("Mitochondria make ATP, the energy currency of the cell. Ribosomes build proteins from amino acids. The nucleus holds the cell's DNA.");
  await page1.getByRole("button", { name: "Save page" }).click();
  await expect(page.getByText("Page 1 saved")).toBeVisible();
  await expect(page1.getByText("Fixed by you")).toBeVisible();
  await expect(page1.getByTestId("page-text")).toContainText("Mitochondria make ATP");
  await expect(page1.getByRole("button", { name: "Fix text on page 1" })).toBeFocused();

  // Make flashcards from it: it works like any lecture file.
  await page.getByRole("region").getByRole("button", { name: "Make flashcards" }).click();
  await expect(page.getByRole("dialog", { name: "Make flashcards" })).toBeVisible();
  const make = page.locator("dialog[open]");
  await make.getByRole("button", { name: "Make flashcards" }).click();
  await expect(page.locator("dialog[open]").getByRole("heading", { name: /new cards?!/ })).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press("Escape");

  // In the deck, a card's source link says the text was read from a scan, and lands on the page
  // card beside its picture with the passage marked.
  const subjectUrl = page.url().replace(/\/sources\/.*$/, "");
  await page.goto(`${subjectUrl}/flashcards`);
  const link = page.getByRole("link", { name: /^Week 3 notes, page \d · read from scan$/ }).first();
  await expect(link).toBeVisible();
  await expect(page.getByText("· read from scan").first()).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\?(quote|card)=[0-9a-f-]{36}#page-\d$/);
  await expect(page.getByTestId("passage-mark")).toBeVisible();

  // Back on the subject page the row says where its text came from.
  await page.goto(subjectUrl);
  const row = page.getByTestId("source-row").filter({ hasText: "Week 3 notes" });
  await expect(row.getByText("PHOTOS")).toBeVisible();
  await expect(row.getByText("Ready · 2 pages")).toBeVisible();
  await expect(row.getByText("Read from scan")).toBeVisible();
});

test("a scanned PDF: 'Read the pages', blank pages are free, passages link to the page", async ({ page }) => {
  test.setTimeout(90_000);
  await openSubject(page, "Chemistry");
  await page.locator("#file-input").setInputFiles(fixture("scanned-notes.pdf"));
  const row = page.getByTestId("source-row").filter({ hasText: "scanned-notes.pdf" });
  await expect(row.getByText("Scanned · 3 pages")).toBeVisible({ timeout: 15_000 });
  await expect(row.getByText("No typed text in this file. We can read the pages for you.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await row.getByRole("link", { name: /Read the pages/ }).click();

  await expect(panelTitle(page)).toHaveText("Read the pages");
  await expect(page.getByText("We'll read each page and type out what it says. You can check and fix the text after.")).toBeVisible();
  await expect(page.getByText("Scanned PDF · 3 pages · 0 read")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0); // 3 pages: no strip
  await expect(page.getByText("Uses 3 of your 10 reads left today.")).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole("button", { name: "Read all 3 pages" }).click();

  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("2 pages read · 1 blank")).toBeVisible();
  await expect(page.locator("#page-3").getByText("Blank page")).toBeVisible();
  await expect(page.locator("#page-3").getByText("This page looks blank, so we skipped it. It didn't use a read.")).toBeVisible();
  await expect(page.locator("#page-2").getByTestId("page-text")).toContainText("Sample text read from page 2.");
  await page.reload();
  await expect(page.getByText("All 3 pages read")).toBeVisible();
  await expect(page.getByText("Scanned PDF · 3 pages · all read")).toBeVisible();
  await expectNoHorizontalScroll(page);

  // The subject page row now offers what any read file offers.
  await page.getByRole("link", { name: /← Chemistry/ }).click();
  const done = page.getByTestId("source-row").filter({ hasText: "scanned-notes.pdf" });
  await expect(done.getByText("Ready · 3 pages")).toBeVisible();
  await expect(done.getByText("Read from scan")).toBeVisible();
});

test("the daily page reads: a run stops at 10, and then the photo tray uploads for tomorrow", async ({ page }) => {
  test.setTimeout(150_000);
  await openSubject(page, "Physics");
  await page.locator("#file-input").setInputFiles(fixture("scanned-12.pdf"));
  const row = page.getByTestId("source-row").filter({ hasText: "scanned-12.pdf" });
  await expect(row.getByText("Scanned · 12 pages")).toBeVisible({ timeout: 15_000 });
  await row.getByRole("link", { name: /Read the pages/ }).click();

  // Default range: as far as today's reads allow.
  await expect(page.getByLabel("First page")).toHaveValue("1");
  await expect(page.getByLabel("Last page")).toHaveValue("10");
  await page.getByLabel("Last page").fill("12");
  await page.getByRole("button", { name: "Read all 12 pages" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "You have 10 reads left today. Pick up to 10 waiting pages." })).toBeVisible();
  await expect(page.getByLabel("Last page")).toBeFocused();
  await page.getByLabel("Last page").fill("10");
  await page.getByRole("button", { name: "Read pages 1 to 10" }).click();

  await expect(page.getByRole("navigation", { name: "Pages" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText("10 pages read", { exact: true })).toBeVisible();
  await expect(page.getByText("2 pages still waiting.")).toBeVisible();
  await expect(page.getByText("Pages 11 and 12 can be read tomorrow.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Page 11, waiting to be read" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Page 4, read" })).toBeVisible();

  // Coming back: no reads left today.
  await page.reload();
  await expect(page.getByText("You've used today's page reads. More tomorrow! Pages already read are ready to use.")).toBeVisible();
  await expect(page.getByTestId("quota-chip").first()).toHaveText("0 of 10 left today");
  await expect(page.getByRole("button", { name: /^Read page/ })).toHaveCount(0);
  await expectNoA11yViolations(page);

  // The photo tray still uploads, for reading tomorrow.
  await page.getByRole("link", { name: /← Physics/ }).click();
  const partial = page.getByTestId("source-row").filter({ hasText: "scanned-12.pdf" });
  await expect(partial.getByText("10 of 12 pages read")).toBeVisible();
  await page.locator("#photo-input").setInputFiles([fixture("notes-1.jpg")]);
  const tray = page.getByRole("dialog", { name: "New notes from photos" });
  await expect(tray.getByText("You've used today's page reads. Your photos are saved and ready to read tomorrow.")).toBeVisible();
  await tray.getByRole("button", { name: "Upload now, read tomorrow" }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByText("You've used today's page reads. More tomorrow! Pages already read are ready to use.")).toBeVisible();
  await expect(page.locator("#page-1").getByText("Waiting to be read")).toBeVisible();
});
