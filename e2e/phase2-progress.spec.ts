import { expect, test, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, smallTargets, startDemo } from "./helpers";

// Phase 2: progress dashboard + exam countdown (docs/design/screens/progress.md). The browser and
// the demo profile both use UTC, so "today" is the same day for the test, the page and the server.
test.use({ timezoneId: "UTC" });

const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const longDate = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).replace(",", "");

async function goToProgress(page: Page) {
  const nav = page.getByRole("navigation", { name: "Main" });
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(nav.getByRole("link", { name: "Progress" }).filter({ visible: true }).or(menu).first()).toBeVisible();
  if (await menu.isVisible()) await menu.click();
  await nav.getByRole("link", { name: "Progress" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/progress$/);
  await expect(page.getByRole("heading", { level: 1, name: "Your progress" })).toBeVisible();
}

test("brand new: one friendly empty state", async ({ page }) => {
  await startDemo(page);
  await goToProgress(page);
  await expect(page.getByText("Your progress lives here")).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to subjects" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Study time" })).toHaveCount(0);
});

test("exam date → countdown chips, dashboard sections, the numbers table and a suggestion link", async ({ page, isMobile }) => {
  // The timer needs a fake clock to log a round quickly; it starts six hours back so the round has
  // ended for the server too (same as the timer specs).
  await page.clock.install({ time: Date.now() - 6 * 60 * MIN });
  await startDemo(page);
  await createSubject(page, "Biology", { emoji: "🧬" });
  await page.getByRole("link", { name: /Biology/ }).click();
  await expect(page.getByTestId("subject-title")).toHaveText("Biology");

  // "+ Exam date" opens the edit dialog in the date field.
  await page.getByRole("button", { name: "Add an exam date for Biology" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit subject" });
  const field = dialog.getByLabel("Exam date (optional)");
  await expect(field).toBeFocused();
  await expect(dialog.getByText("We'll count down and suggest what to study. Pick your main exam.")).toBeVisible();
  const exam = Date.now() + 12 * DAY;
  await field.fill(iso(exam));
  await expect(dialog.getByTestId("exam-chip")).toContainText("12 days to go"); // live preview
  await expect(dialog.getByRole("button", { name: "Remove date" })).toBeVisible();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog).toBeHidden();

  // Subject header: the chip is a button with the full date in its name.
  const headerChip = page.getByRole("button", { name: `Exam in 12 days, ${longDate(exam)}` });
  await expect(headerChip).toBeVisible();
  await expect(headerChip).toContainText("12 days to go");

  // Subjects grid sticker.
  await page.getByRole("link", { name: "← All subjects" }).click();
  await expect(page.getByRole("link", { name: /Biology/ }).getByTestId("exam-chip")).toContainText("12 days to go");

  await goToProgress(page);
  const exams = page.getByRole("region", { name: "Next exams" });
  const card = exams.getByRole("article", { name: "Biology" });
  await expect(card.getByTestId("exam-chip")).toContainText("12 days to go");
  // No notes yet: plan study blocks and add notes.
  await expect(card.getByRole("link", { name: /Plan study blocks: no study booked this week/ })).toBeVisible();
  await expect(card.getByRole("link", { name: /Add your notes for Biology/ })).toBeVisible();
  for (const h of ["Study time", "Quiz scores", "Weak topics to practise"]) await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
  await expect(page.getByText("Start today")).toBeVisible();
  await expect(page.getByText("No quizzes finished yet. Take one from any subject and your scores show up here.")).toBeVisible();
  await expect(page.getByText("Nothing tricky yet. Anything you miss in a quiz shows up here to practise.")).toBeVisible();
  if (isMobile) {
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
  }
  await expectNoA11yViolations(page);

  // Empty chart → "Start focus" opens the timer; log a 3-minute round on Biology.
  await expect(page.getByText("No focus rounds yet. Start one from any subject page or the timer.")).toBeVisible();
  await page.getByRole("button", { name: "Start focus" }).click();
  const panel = page.getByRole("dialog", { name: "Study timer" });
  await expect(panel).toBeVisible();
  await panel.getByLabel("Studying").selectOption({ label: "🧬 Biology" });
  await panel.getByRole("button", { name: "Start focus" }).click();
  await expect(panel.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.clock.fastForward(3 * MIN);
  await panel.getByRole("button", { name: "Stop" }).click();
  await panel.getByRole("button", { name: "End round" }).click();
  await expect.poll(async () => ((await (await page.request.get("/api/export")).json()) as { studySessions: unknown[] }).studySessions.length).toBe(1);
  await page.keyboard.press("Escape");
  await page.reload();

  // The chart, its live detail line and the numbers table.
  await expect(page.getByRole("img", { name: /^Study time this week by day\./ })).toBeVisible();
  await expect(page.getByRole("radiogroup", { name: "Pick a day" })).toBeVisible();
  const chart = page.getByRole("region", { name: "Study time" });
  await expect(chart.getByTestId("chart-detail")).toBeVisible();
  await chart.getByRole("button", { name: "See the numbers" }).click();
  const table = page.getByRole("table", { name: "Study time by day" });
  await expect(table).toBeVisible();
  await expect(table.locator("tbody tr")).toHaveCount(7);
  await expect(table.getByText(/^3 min$/).first()).toBeVisible();
  await expect(page.getByText(/^1 day$/)).toBeVisible(); // the streak
  await expectNoA11yViolations(page);

  // A suggestion row is a link to the right place.
  await card.getByRole("link", { name: /Add your notes for Biology/ }).click();
  await expect(page).toHaveURL(/\/subjects\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("subject-title")).toHaveText("Biology");
});

test("day picker: one tab stop, arrows move the selection and the detail line follows", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard");
  await page.clock.install({ time: Date.now() - 6 * 60 * MIN });
  await startDemo(page);
  await createSubject(page, "Biology", { emoji: "🧬" });
  await page.getByRole("link", { name: /Biology/ }).click();
  await page.getByTestId("timer-chip").click();
  const panel = page.getByRole("dialog", { name: "Study timer" });
  await panel.getByRole("button", { name: "Start focus" }).click();
  await expect(panel.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.clock.fastForward(2 * MIN);
  await panel.getByRole("button", { name: "Stop" }).click();
  await panel.getByRole("button", { name: "End round" }).click();
  await expect.poll(async () => ((await (await page.request.get("/api/export")).json()) as { studySessions: unknown[] }).studySessions.length).toBe(1);
  await page.keyboard.press("Escape");
  await goToProgress(page);

  const detail = page.getByRole("region", { name: "Study time" }).getByTestId("chart-detail");
  const group = page.getByRole("radiogroup", { name: "Pick a day" });
  const checked = group.getByRole("radio", { checked: true });
  await expect(checked).toHaveCount(1);
  await checked.focus();
  await page.keyboard.press("Home");
  await expect(group.getByRole("radio").first()).toBeFocused();
  await expect(group.getByRole("radio").first()).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowRight");
  await expect(group.getByRole("radio").nth(1)).toBeFocused();
  const before = await detail.textContent();
  await page.keyboard.press("End");
  await expect(group.getByRole("radio").nth(6)).toHaveAttribute("aria-checked", "true");
  await expect(detail).not.toHaveText(before!);
  await expect(detail).toContainText((await group.getByRole("radio").nth(6).getAttribute("aria-label"))!.split(" ").slice(0, 2).join(" "));
  await expect(group.locator('[tabindex="0"]')).toHaveCount(1);
});
