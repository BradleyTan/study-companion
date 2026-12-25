import { expect, test, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, rowAction, smallTargets, startDemo } from "./helpers";

// QA for Phase 2 (docs/qa/progress.md): many subjects (chart "Other", "Show all", "+n more exams"),
// countdown on exam day / tomorrow / just past, dark mode with reduced motion, 375 px, the header
// at 640 and 768 px, and focus mode. Browser and demo profile are both UTC.
test.use({ timezoneId: "UTC" });

const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const COLOURS = ["sky", "sun", "coral", "mint", "lilac", "peach", "rose", "sage", "sky"] as const;
const EMOJIS = ["🧬", "📐", "⚖️", "🧪", "💻", "📊", "🌍", "📚", "🎨"];
// Days to the exam per subject (null: none). Subject 1 has its exam today, 2 tomorrow, 9 was 13 days ago.
const EXAMS = [0, 1, 5, 12, 30, 59, null, 61, -13];
const NAMES = ["Biology", "Calculus", "Contract Law", "Chemistry", "Computing", "Statistics", "Geography", "Literature", "Art History"];

async function newSubject(page: Page, i: number) {
  const add = page.getByRole("button", { name: "+ New subject" }).or(page.getByRole("button", { name: "Create your first subject" }));
  await add.filter({ visible: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New subject" });
  await dialog.getByLabel("Name").fill(NAMES[i]);
  await dialog.getByRole("radio", { name: COLOURS[i] }).check({ force: true });
  await dialog.getByRole("radio", { name: EMOJIS[i] }).check({ force: true });
  const days = EXAMS[i];
  if (days !== null) await dialog.getByLabel("Exam date (optional)").fill(iso(Date.now() + days * DAY));
  await dialog.getByRole("button", { name: "Create subject" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("link", { name: new RegExp(NAMES[i]) })).toBeVisible();
}

async function focusRound(page: Page, subject: string, minutes: number) {
  await page.getByTestId("timer-chip").click();
  const panel = page.getByRole("dialog", { name: "Study timer" });
  await expect(panel).toBeVisible();
  await panel.getByLabel("Studying").selectOption({ label: subject });
  await panel.getByRole("button", { name: "Start focus" }).click();
  await expect(panel.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.clock.fastForward(minutes * MIN);
  await panel.getByRole("button", { name: "Stop" }).click();
  await panel.getByRole("button", { name: "End round" }).click();
  await expect(panel.getByRole("button", { name: "Start focus" })).toBeVisible();
  await page.keyboard.press("Escape");
}

async function sessions(page: Page) {
  return ((await (await page.request.get("/api/export")).json()) as { studySessions: unknown[] }).studySessions.length;
}

/** Nine subjects with exam dates and focus rounds on seven of them. */
async function seed(page: Page) {
  // Fake clock 8 h back (the timer needs it), so every round has ended for the server too.
  await page.clock.install({ time: Date.now() - 8 * 60 * MIN });
  await startDemo(page);
  for (let i = 0; i < NAMES.length; i++) await newSubject(page, i);
  for (let i = 0; i < 7; i++) {
    await focusRound(page, `${EMOJIS[i]} ${NAMES[i]}`, 3 + i * 2);
    await expect.poll(() => sessions(page)).toBe(i + 1);
  }
  await page.goto("/progress");
  await expect(page.getByRole("heading", { level: 1, name: "Your progress" })).toBeVisible();
}

test("9+ subjects: Other segment, Show all, +n more exams, exam-day and tomorrow chips", async ({ page, isMobile }) => {
  test.slow();
  await seed(page);

  // Next exams: subjects 1–6 are in the window (0–59 days); 61 days, none and past aren't.
  const exams = page.getByRole("region", { name: "Next exams" });
  await expect(exams.getByRole("article")).toHaveCount(3);
  await expect(exams.getByRole("article").first()).toHaveAccessibleName("Biology");
  await expect(exams.getByRole("article", { name: "Biology" }).getByTestId("exam-chip")).toContainText("Today — good luck!");
  await expect(exams.getByRole("article", { name: "Biology" })).toContainText("Good luck today! You've got this.");
  await expect(exams.getByRole("article", { name: "Calculus" }).getByTestId("exam-chip")).toContainText("Tomorrow");
  // Laptop (≥ 900 px): three cards side by side; phone: stacked (one column).
  const tops = await exams.getByRole("article").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  const spread = Math.max(...tops) - Math.min(...tops);
  if (isMobile) expect(spread).toBeGreaterThan(100);
  else expect(spread).toBeLessThan(20);
  const more = exams.getByRole("button", { name: "+3 more exams" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(exams.getByRole("article")).toHaveCount(6);
  await expect(exams.getByRole("article", { name: "Literature" })).toHaveCount(0);
  await expect(exams.getByRole("article", { name: "Art History" })).toHaveCount(0);

  // Chart: top five drawn, the rest share the hatched "Other" segment.
  const chart = page.getByRole("region", { name: "Study time" });
  await expect(chart.locator('rect[style*="#hatch"]')).not.toHaveCount(0);
  const showAll = chart.getByRole("button", { name: "Show all (7)" });
  await expect(chart.getByRole("list").getByRole("listitem")).toHaveCount(6);
  await showAll.click();
  await expect(chart.getByRole("list").getByRole("listitem")).toHaveCount(7);
  await expect(chart.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");

  // Streak: rounds today.
  await expect(page.getByText("Studied today ✓")).toBeVisible();

  if (isMobile) {
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
  }
  await expectNoA11yViolations(page);

  // Subjects grid: the past exam and the 61-day one keep/omit chips per the table.
  await page.goto("/subjects");
  await expect(page.getByRole("link", { name: /Art History/ }).getByTestId("exam-chip")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Literature/ }).getByTestId("exam-chip")).toContainText("61 days to go");
  await expect(page.getByRole("link", { name: /Biology/ }).getByTestId("exam-chip")).toContainText("Today — good luck!");
  if (isMobile) await expectNoHorizontalScroll(page);
  // Subject header: the past exam shows "Exam done ✓" there only.
  await page.getByRole("link", { name: /Art History/ }).click();
  await expect(page.getByRole("button", { name: /^Exam done, / })).toContainText("Exam done ✓");
});

test("dark mode + reduced motion: no tilt or bar growth, axe clean, 375 px no sideways scroll", async ({ page, isMobile }) => {
  test.slow();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 }); // Pixel 7 is 412 px; the spec says 375
  await seed(page);
  const card = page.getByRole("region", { name: "Next exams" }).getByRole("article").first();
  expect(await card.evaluate((el) => getComputedStyle(el).rotate)).toMatch(/^(none|0deg)$/);
  const bar = page.locator(".bar-grow").first();
  expect(await bar.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  await page.getByRole("region", { name: "Study time" }).getByRole("button", { name: "See the numbers" }).click();
  await page.getByRole("region", { name: "Quiz scores" }).scrollIntoViewIfNeeded();
  if (isMobile) await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  await page.screenshot({ path: `${process.env.QA_SHOTS ?? "test-results"}/qa-progress-dark-${isMobile ? "mobile" : "desktop"}.png`, fullPage: true });
});

test("header: Progress link fits at 640 and 768 px, and the phone Menu lists it", async ({ page, isMobile }) => {
  test.skip(isMobile, "viewport set per step");
  await startDemo(page);
  for (const width of [640, 700, 768, 899, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/progress");
    await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Progress" })).toBeVisible();
    await expectNoHorizontalScroll(page);
  }
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/subjects");
  await page.getByRole("button", { name: "Menu" }).click();
  const items = page.getByRole("navigation", { name: "Main" }).getByRole("listitem");
  await expect(items).toHaveText(["Subjects", "Progress", "Settings", "Sign out"]);
  await page.getByRole("link", { name: "Progress" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/progress$/);
  await page.getByRole("button", { name: "Menu" }).click();
  await expect(page.getByRole("link", { name: "Progress" }).filter({ visible: true })).toHaveAttribute("aria-current", "page");
  await expectNoHorizontalScroll(page);
});

const NOTE = [
  "The mitochondria is the organelle that makes energy for the cell through respiration.",
  "Ribosomes are small structures that build proteins from amino acids.",
  "The nucleus contains the genetic material of the cell and controls its activity.",
  "Photosynthesis means turning light energy into chemical energy inside chloroplasts.",
  "Osmosis is the movement of water across a partially permeable membrane.",
].join(" ");

async function makeQuiz(page: Page, count: "5" | "10" | "15") {
  await rowAction(page, "Cells", "Make a quiz", "Make a quiz from Cells");
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("radiogroup", { name: "How many questions" }).getByText(count, { exact: true }).click();
  await dialog.getByRole("button", { name: "Make quiz" }).click();
  await expect(dialog.getByRole("heading", { name: /^Quiz ready! \d+ questions?$/ })).toBeVisible({ timeout: 15_000 });
  return dialog;
}

test("Practise from the dashboard: opens Make a quiz on the topic, or only scrolls to it once the quiz quota is used up", async ({ page, isMobile }) => {
  test.skip(isMobile, "flow, not layout");
  test.slow();
  await startDemo(page);
  await createSubject(page, "Botany");
  await page.getByRole("link", { name: /Botany/ }).click();
  await expect(page).toHaveURL(/\/subjects\/[0-9a-f-]{36}$/);
  const subjectUrl = page.url();
  await page.getByRole("button", { name: "+ Write a note" }).first().click();
  await page.getByLabel("Title").fill("Cells");
  await page.getByRole("textbox", { name: "Note text" }).click();
  await page.keyboard.insertText(NOTE);
  await expect(page.getByTestId("save-state")).toHaveText("Saved ✓", { timeout: 10_000 });
  await page.getByRole("link", { name: "← Botany", exact: true }).click();
  await expect(page).toHaveURL(subjectUrl);

  // Quiz 1 of 3: every answer "I don't know", so each question's topic becomes a weak topic.
  const dialog = await makeQuiz(page, "5");
  await dialog.getByRole("link", { name: "Start quiz" }).click();
  for (;;) {
    await page.getByTestId("question").getByRole("button", { name: "I don't know" }).click();
    const next = page.getByTestId("feedback").getByRole("button", { name: /^(Next question|See results)$/ });
    const last = (await next.textContent()) === "See results";
    await next.click();
    if (last) break;
  }
  await expect(page.getByText(/You scored|Good practice\./).first()).toBeVisible();

  await page.goto("/progress");
  const weak = page.getByRole("region", { name: "Weak topics to practise" });
  const practise = weak.getByRole("link", { name: /^Practise .+, Botany$/ }).first();
  const topic = ((await practise.getAttribute("aria-label")) ?? "").replace(/^Practise /, "").replace(/, Botany$/, "");
  await expect(page.getByRole("region", { name: "Quiz scores" }).getByRole("link", { name: /^Botany quizzes\./ })).toContainText("Last: 0/5");
  await practise.click();
  await expect(page).toHaveURL(/\/weak-topics\?practise=/);
  const make = page.locator("dialog[open]");
  await expect(make).toBeVisible();
  await expect(make).toContainText(topic);
  await page.keyboard.press("Escape");

  // Use up the quiz quota (3 a day): two more quizzes.
  await page.goto(subjectUrl);
  await page.keyboard.press("Escape");
  await makeQuiz(page, "10");
  await page.goto(subjectUrl);
  await makeQuiz(page, "15");
  await page.goto(`${subjectUrl}/weak-topics`);
  await expect(page.getByTestId("quota-chip")).toContainText(/^0 /);

  await page.goto("/progress");
  await weak.getByRole("link", { name: `Practise ${topic}, Botany` }).click();
  await expect(page).toHaveURL(/\/weak-topics\?practise=/);
  await expect(page.getByRole("heading", { name: topic, exact: true })).toBeInViewport();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // A made-up or someone else's id just loads the page.
  await page.goto(`${subjectUrl}/weak-topics?practise=00000000-0000-4000-8000-000000000000`);
  await expect(page.getByRole("heading", { name: "Weak topics" })).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});

test("focus mode: exam cards lose their tilt while a focus round runs", async ({ page, isMobile }) => {
  test.skip(isMobile, "CSS only");
  await startDemo(page);
  await newSubject(page, 3); // Chemistry, exam in 12 days
  await page.goto("/progress");
  const card = page.getByRole("region", { name: "Next exams" }).getByRole("article", { name: "Chemistry" });
  expect(await card.evaluate((el) => getComputedStyle(el).rotate)).toBe("-1deg");
  await page.getByTestId("timer-chip").click();
  await page.getByRole("dialog", { name: "Study timer" }).getByRole("button", { name: "Start focus" }).click();
  await expect(page.locator("html[data-focus-mode]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).rotate)).toMatch(/^(none|0deg)$/);
});

test("exam date dialog: keyboard open and focus return, out-of-range date, past-date hint, Remove date", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard");
  await startDemo(page);
  await createSubject(page, "Bio");
  await page.getByRole("link", { name: /Bio/ }).click();
  const btn = page.getByRole("button", { name: "Add an exam date for Bio" });
  await btn.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Exam date (optional)")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(btn).toBeFocused();
  // Before 2000: the inline error. A past date: the neutral hint, then "Exam done" on the header.
  await btn.click();
  const d = page.getByRole("dialog", { name: "Edit subject" });
  await d.getByLabel("Exam date (optional)").fill("1999-05-05");
  await d.getByRole("button", { name: "Save changes" }).click();
  await expect(d.getByRole("alert")).toHaveText("That doesn't look like a date. Try again or leave it empty.");
  await d.getByLabel("Exam date (optional)").fill(iso(Date.now() - 3 * DAY));
  await expect(d.getByText("That date has passed, so it'll show as done.")).toBeVisible();
  await d.getByRole("button", { name: "Save changes" }).click();
  await expect(d).toBeHidden();
  const chip = page.getByRole("button", { name: /^Exam done, / });
  await expect(chip).toBeVisible();
  // Remove date, then Cancel: nothing changes, and the next Edit still shows the saved date.
  const past = iso(Date.now() - 3 * DAY);
  await chip.click();
  await d.getByRole("button", { name: "Remove date" }).click();
  await d.getByRole("button", { name: "Cancel" }).click();
  await expect(d).toBeHidden();
  await chip.click();
  await expect(d.getByLabel("Exam date (optional)")).toHaveValue(past);
  await d.getByRole("button", { name: "Remove date" }).click();
  await expect(d.getByLabel("Exam date (optional)")).toBeFocused();
  await expect(d.getByLabel("Exam date (optional)")).toHaveValue("");
  await d.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Add an exam date for Bio" })).toBeVisible();
});
