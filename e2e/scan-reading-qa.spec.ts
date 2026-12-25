import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, rowAction, startDemo } from "./helpers";

// QA for Phase 2 scan reading (docs/qa/scan-reading.md): runs that stop part way and carry on,
// two windows, page pictures removed with their source, photo problems, keyboard fixing,
// dark mode with reduced motion at 375 px, and citations landing on #page-N.
const fixture = (name: string) => path.join(__dirname, "fixtures", name);
const panelTitle = (page: Page) => page.getByRole("region").getByRole("heading", { level: 2 }).first();
const quotaChip = (page: Page) => page.getByRole("region").getByTestId("quota-chip").first();

async function openSubject(page: Page, name: string) {
  await startDemo(page);
  await createSubject(page, name);
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByText("Drop a PDF, PowerPoint or photos of your notes here")).toBeVisible();
}

/** Uploads a scanned PDF and opens its scan page. */
async function openScannedPdf(page: Page, file: string, pages: number) {
  await page.locator("#file-input").setInputFiles(fixture(file));
  const row = page.getByTestId("source-row").filter({ hasText: file });
  await expect(row.getByText(`Scanned · ${pages} pages`)).toBeVisible({ timeout: 15_000 });
  await row.getByRole("link", { name: /Read the pages/ }).click();
  await expect(panelTitle(page)).toHaveText("Read the pages");
}

/** Slows every server action down, so a run can be paused, cut off or watched from another window. */
async function slowActions(page: Page, ms: number, opts: { abort?: () => boolean } = {}) {
  await page.route("**/*", async (route: Route) => {
    const req = route.request();
    if (req.method() !== "POST" || !req.headers()["next-action"]) return route.continue();
    if (opts.abort?.()) return route.abort("connectionreset");
    await new Promise((r) => setTimeout(r, ms));
    return route.continue().catch(() => {});
  });
}

/** The quota chip as the server sees it: the All done panel has none, so look after a reload. */
async function readsLeftAfterReload(page: Page, text: string) {
  await page.reload();
  await expect(page.getByRole("region").getByTestId("quota-chip").first()).toHaveText(text);
}

async function setRange(page: Page, from: number, to: number) {
  await page.getByLabel("First page").fill(String(from));
  await page.getByLabel("Last page").fill(String(to));
}

test("Pause, carry on, and leaving the page mid-run pauses; reads are counted once", async ({ page }) => {
  test.setTimeout(150_000);
  await openSubject(page, "Physics");
  await openScannedPdf(page, "scanned-12.pdf", 12);
  await expect(quotaChip(page)).toHaveText("10 of 10 left today");
  await slowActions(page, 400);
  await setRange(page, 1, 6);
  await page.getByRole("button", { name: "Read pages 1 to 6" }).click();
  await expect(panelTitle(page)).toHaveText("Reading your pages");
  await expect(panelTitle(page)).toBeFocused();
  await expect(page.getByText("Keep this page open while we read. If you leave, we'll pause.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Page 1, read" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Pausing after this page…" })).toBeDisabled();
  await expect(panelTitle(page)).toHaveText("Paused", { timeout: 30_000 });
  await expect(panelTitle(page)).toBeFocused();
  await expect(page.getByRole("region").getByText(/^Pages? [\d–, and]+ (are|is) read and saved\. \d pages? (are|is) still waiting\.$/)).toBeVisible();
  const readSoFar = await page.getByRole("link", { name: /^Page \d+, read$/ }).count();
  await expect(quotaChip(page)).toHaveText(`${10 - readSoFar} of 10 left today`);
  await page.getByRole("button", { name: "Carry on reading" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(`${6 - readSoFar} page${6 - readSoFar === 1 ? "" : "s"} read`, { exact: true })).toBeVisible();
  // Six pages read in all: six reads used, never one twice.
  await expect(page.getByRole("button", { name: "Read pages 7 to 10" })).toBeVisible();
  await readsLeftAfterReload(page, "4 of 10 left today");

  // Leaving mid-run: the page asks for pages one at a time, so it pauses after the current one.
  await page.getByRole("button", { name: "Read pages 7 to 10" }).click();
  await expect(page.getByRole("link", { name: "Page 7, read" })).toBeVisible({ timeout: 30_000 });
  const scanUrl = page.url();
  await page.getByRole("link", { name: /← Physics/ }).click();
  await expect(page.getByText("Drop a PDF, PowerPoint or photos of your notes here")).toBeVisible();
  await page.waitForTimeout(1500);
  await page.goto(scanUrl);
  await expect(panelTitle(page)).toHaveText("Paused");
  await page.getByRole("button", { name: "Carry on reading" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Scanned PDF · 12 pages · 10 read")).toBeVisible();
  await readsLeftAfterReload(page, "0 of 10 left today");
});

test("connection lost and service trouble: pages read so far are kept and the run carries on", async ({ page, context }) => {
  test.setTimeout(150_000);
  await openSubject(page, "Chemistry");
  await openScannedPdf(page, "scanned-12.pdf", 12);
  await slowActions(page, 400);
  await setRange(page, 1, 4);
  await page.getByRole("button", { name: "Read pages 1 to 4" }).click();
  await expect(page.getByRole("link", { name: "Page 1, read" })).toBeVisible({ timeout: 30_000 });
  await context.setOffline(true);
  await expect(panelTitle(page)).toHaveText("We lost the connection", { timeout: 30_000 });
  await expect(page.getByRole("region").getByText(/is saved\. Check your connection, then carry on\.$|^Check your connection, then carry on\.$/)).toBeVisible();
  await context.setOffline(false);
  await page.getByRole("button", { name: "Carry on reading" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 60_000 });
  await readsLeftAfterReload(page, "6 of 10 left today");

  // A request that never gets through while online: "The page reader is busy", then Try again.
  let cut = false;
  await page.unroute("**/*");
  await slowActions(page, 300, { abort: () => cut });
  await setRange(page, 5, 7);
  await page.getByRole("button", { name: "Read pages 5 to 7" }).click();
  await expect(page.getByRole("link", { name: "Page 5, read" })).toBeVisible({ timeout: 30_000 });
  cut = true;
  await expect(panelTitle(page)).toHaveText("The page reader is busy", { timeout: 30_000 });
  await expect(page.getByRole("region").getByText(/Try again in a few minutes\. Page \d+ didn't use a read\./)).toBeVisible();
  cut = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 60_000 });
  await readsLeftAfterReload(page, "3 of 10 left today");
});

test("two windows: the second shows the run read-only and comes back when it ends", async ({ page, context }) => {
  test.setTimeout(150_000);
  await openSubject(page, "Biology");
  await openScannedPdf(page, "scanned-12.pdf", 12);
  await slowActions(page, 900);
  await setRange(page, 1, 4);
  await page.getByRole("button", { name: "Read pages 1 to 4" }).click();
  await expect(page.getByRole("link", { name: "Page 1, read" })).toBeVisible({ timeout: 30_000 });

  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.getByText("Reading in another window…")).toBeVisible();
  await expect(other.getByRole("button", { name: "Pause" })).toHaveCount(0);
  // Menus can't start a second run on this source meanwhile.
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 60_000 });
  await expect(other.getByText("Reading in another window…")).toHaveCount(0, { timeout: 15_000 });
  await expect(other.getByText("Scanned PDF · 12 pages · 4 read")).toBeVisible();
  await expect(other.getByRole("region").getByTestId("quota-chip").first()).toHaveText("6 of 10 left today");
});

test("photos: problem photos, take-photo only on touch, keyboard fixing, and deleting removes the pictures", async ({ page, isMobile }) => {
  test.setTimeout(120_000);
  await openSubject(page, "History");
  await page.locator("#photo-input").setInputFiles([
    { name: "notes-1.jpg", mimeType: "image/jpeg", buffer: readFileSync(fixture("notes-1.jpg")) },
    { name: "IMG_0001.HEIC", mimeType: "image/heic", buffer: Buffer.from("not really a heic file") },
    { name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a jpeg at all") },
  ]);
  const tray = page.getByRole("dialog", { name: "New notes from photos" });
  await expect(tray.getByText("This browser can't open HEIC photos. Try Safari, or save the photo as a JPEG first.")).toBeVisible();
  await expect(tray.getByText("We couldn't open this photo. Try taking it again.")).toBeVisible();
  await expect(tray.getByRole("button", { name: "Take a photo" })).toHaveCount(isMobile ? 1 : 0);
  // Problem photos aren't uploaded or counted.
  await expect(tray.getByRole("button", { name: "Read 1 page" })).toBeVisible();
  await tray.getByRole("button", { name: "Remove page 3" }).click();
  await tray.getByRole("button", { name: "Remove page 2" }).click();
  await expect(tray.getByRole("alert")).toHaveCount(0);
  await tray.getByLabel("Name").fill("Tudor notes");
  await tray.getByRole("button", { name: "Read 1 page" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 30_000 });
  const sourceId = page.url().match(/sources\/([0-9a-f-]{36})/)![1];
  expect((await page.request.get(`/api/demo-page/${sourceId}/1`)).status()).toBe(200);

  // Keyboard only: Fix text, Esc asks before discarding, Ctrl+Enter saves; no read used.
  const card = page.locator("#page-1");
  await card.getByRole("button", { name: "Fix text on page 1" }).focus();
  await page.keyboard.press("Enter");
  const area = card.getByLabel("Text on page 1");
  await expect(area).toBeFocused();
  await expect(area).toHaveAttribute("aria-describedby", /.+/);
  await page.keyboard.press("Escape");
  await expect(card.locator("textarea")).toHaveCount(0);
  await card.getByRole("button", { name: "Fix text on page 1" }).click();
  await expect(area).toBeFocused(); // focus moves a frame later; typing before it lands goes nowhere
  await page.keyboard.type(" Henry VIII");
  await page.keyboard.press("Escape");
  await expect(card.getByText("Discard your changes?")).toBeVisible();
  await card.getByRole("button", { name: "Keep editing" }).click();
  await expect(area).toBeFocused();
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("Page 1 saved")).toBeVisible();
  await expect(card.getByText("Fixed by you")).toBeVisible();
  await expect(card.getByTestId("page-text")).toContainText("Henry VIII");
  await expect(card.getByRole("button", { name: "Fix text on page 1" })).toBeFocused();
  await page.reload();
  await expect(page.getByText("All 1 pages read")).toBeVisible();

  // Deleting the source deletes its page picture.
  await page.getByRole("link", { name: /← History/ }).click();
  const row = page.getByTestId("source-row").filter({ hasText: "Tudor notes" });
  await rowAction(page, "Tudor notes", "Delete", "Delete-never-a-direct-button");
  await expect(row.getByText("Its page pictures are deleted too.")).toBeVisible();
  await row.getByRole("button", { name: "Delete file" }).click();
  await expect(page.getByTestId("source-row").filter({ hasText: "Tudor notes" })).toHaveCount(0);
  expect((await page.request.get(`/api/demo-page/${sourceId}/1`)).status()).toBe(404);
  // One page read, the fix used none (and deleting gives nothing back).
  await page.locator("#photo-input").setInputFiles([fixture("notes-1.jpg")]);
  await expect(page.getByRole("dialog", { name: "New notes from photos" }).getByTestId("quota-chip")).toHaveText("9 of 10 left today");
});

test("deleting the subject removes its page pictures", async ({ page }) => {
  test.setTimeout(90_000);
  await openSubject(page, "Geography");
  await page.locator("#photo-input").setInputFiles([fixture("notes-1.jpg")]);
  const tray = page.getByRole("dialog", { name: "New notes from photos" });
  await tray.getByRole("button", { name: "Read 1 page" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 30_000 });
  const sourceId = page.url().match(/sources\/([0-9a-f-]{36})/)![1];
  expect((await page.request.get(`/api/demo-page/${sourceId}/1`)).status()).toBe(200);
  await page.getByRole("link", { name: /← Geography/ }).click();
  await rowAction(page, "Geography", "Delete subject", "Delete");
  const confirm = page.getByRole("dialog", { name: "Delete Geography?" });
  await confirm.getByRole("button", { name: "Delete subject" }).click();
  await expect(page).toHaveURL(/\/subjects$/);
  expect((await page.request.get(`/api/demo-page/${sourceId}/1`)).status()).toBe(404);
});

test("dark mode, reduced motion and 375 px: the scan page with a page strip, mid-run and done", async ({ browser }) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({ viewport: { width: 375, height: 800 }, colorScheme: "dark", reducedMotion: "reduce", hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await openSubject(page, "Maths");
  await openScannedPdf(page, "scanned-12.pdf", 12);
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  await slowActions(page, 700);
  await setRange(page, 1, 3);
  await page.getByRole("button", { name: "Read pages 1 to 3" }).click();
  await expect(page.locator(".scan-sweep")).toHaveCount(1, { timeout: 30_000 });
  // Reduced motion: no sweep over the picture; the chip and text carry the state.
  await expect(page.locator(".scan-sweep")).toBeHidden();
  await expect(page.getByText("Reading…").first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 60_000 });
  // Pictures are never filtered in dark mode.
  const filter = await page.locator("#page-1 img").first().evaluate((el) => getComputedStyle(el).filter);
  expect(filter).toBe("none");
  // The page strip: 44 px targets, status as text, wraps at 375 px.
  for (const chip of await page.getByRole("navigation", { name: "Pages" }).getByRole("link").all()) {
    const box = (await chip.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  await context.close();
});

test("citations from a scanned source land on the page card: quiz sources and chat", async ({ page }) => {
  test.setTimeout(150_000);
  await openSubject(page, "Botany");
  await openScannedPdf(page, "scanned-notes.pdf", 3);
  await page.getByRole("button", { name: "Read all 3 pages" }).click();
  await expect(page.getByRole("heading", { name: /Your pages are read!/ })).toBeVisible({ timeout: 45_000 });
  const subjectUrl = page.url().replace(/\/sources\/.*$/, "");

  // Ask your notes: the citation says "read from scan" and links to #page-N.
  await page.goto(`${subjectUrl}/ask`);
  await page.getByRole("textbox", { name: "Ask a question about Botany" }).fill("What is chlorophyll?");
  await page.getByRole("button", { name: "Send" }).click();
  const answer = page.getByRole("article", { name: "Answer from your notes" }).last();
  await expect(answer).toBeVisible({ timeout: 30_000 });
  const cite = page.locator('a[href*="#page-"]').first();
  await expect(cite).toBeVisible();
  await expect(page.getByText("· read from scan").first()).toBeVisible();
  await cite.click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\?quote=[0-9a-f-]{36}#page-\d$/);
  await expect(page.getByTestId("passage-mark")).toBeVisible();
});
