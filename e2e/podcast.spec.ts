import { expect, test, type Page } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, startDemo } from "./helpers";

// Phase 2 podcasts (docs/design/screens/podcast.md). Demo mode has no AI key, so the
// deterministic local script (podcast.md 12) writes the episode: Jo asks about each sentence and
// Sam says it word for word. Speech is stubbed so playing, pausing and finishing are driven here.

const NOTE = [
  "Mitochondria are the powerhouse of the cell.",
  "Osmosis is the movement of water across a partially permeable membrane.",
  "Ribosomes assemble proteins by reading messenger RNA in the cytoplasm.",
  "Chloroplasts capture sunlight and turn it into glucose during photosynthesis.",
  "Diffusion spreads particles from higher concentration to lower concentration.",
  "Enzymes speed up chemical reactions without being used up themselves.",
  "The nucleus stores genetic information inside chromosomes made of DNA.",
  "Lysosomes contain digestive enzymes that break down worn out organelles.",
  "The cell membrane controls which substances enter and leave the cell.",
  "Golgi bodies package proteins into vesicles for transport around the cell.",
  "Vacuoles in plant cells store water and keep the whole cell firm.",
  "Cytoplasm is the jelly where most chemical reactions in the cell happen.",
].join(" ");

/** A fake speechSynthesis: records what it was asked to say, `speaking` while a sentence is out, ends on request. */
async function stubSpeech(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const spoken: { text: string; pitch: number; voice: string | null }[] = [];
    let current: { onend?: () => void } | null = null;
    w.__spoken = spoken;
    const synth = {
      speaking: false, paused: false, pending: false,
      getVoices: () => voices,
      speak: (u: Utterance) => { spoken.push({ text: u.text, pitch: u.pitch, voice: (u.voice as { voiceURI?: string } | null)?.voiceURI ?? null }); current = u; synth.speaking = true; },
      cancel: () => { current = null; synth.speaking = false; },
      pause: () => {}, resume: () => {},
      addEventListener: () => {}, removeEventListener: () => {},
    };
    w.__finishSentence = () => { const u = current; current = null; synth.speaking = false; u?.onend?.(); };
    class Utterance { text: string; rate = 1; pitch = 1; lang = ""; voice: unknown = null; onend?: () => void; onerror?: () => void; constructor(t: string) { this.text = t; } }
    const voices = [
      { name: "Test UK", lang: "en-GB", voiceURI: "test-uk", localService: true, default: true },
      { name: "Test US", lang: "en-US", voiceURI: "test-us", localService: true, default: false },
    ];
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true });
  });
}
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { __spoken: { text: string; pitch: number; voice: string | null }[] }).__spoken);
const finishSentence = (page: Page) => page.evaluate(() => (window as unknown as { __finishSentence: () => void }).__finishSentence());

async function subjectWithNote(page: Page, subject: string, text = NOTE, title = "Cells") {
  await startDemo(page);
  await createSubject(page, subject);
  await page.getByRole("link", { name: new RegExp(subject) }).click();
  await page.getByRole("button", { name: "+ Write a note" }).first().click();
  await expect(page).toHaveURL(/\/notes\//);
  await page.getByLabel("Title").fill(title);
  await page.getByRole("textbox", { name: "Note text" }).click();
  await page.keyboard.insertText(text);
  await expect(page.getByTestId("save-state")).toHaveText("Saved ✓", { timeout: 10_000 });
  await page.getByRole("link", { name: `← ${subject}`, exact: true }).first().click();
  await expect(page).toHaveURL(/\/subjects\/[^/]+$/);
}

async function makeEpisode(page: Page) {
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByRole("heading", { name: "Make a podcast" })).toBeVisible();
  const box = dialog.getByRole("checkbox", { name: /Cells/ });
  if (!(await box.isChecked())) await box.check();
  await expect(dialog.getByTestId("podcast-coverage")).toHaveText("Sam and Jo can cover all of this.");
  await expect(dialog.getByRole("radio", { name: "Standard · about 6 min" })).toBeChecked();
  await expect(dialog.getByTestId("quota-chip")).toHaveText("3 of 3 left today");
  await dialog.getByRole("button", { name: "Make podcast" }).click();
  await expect(dialog.getByRole("heading", { name: "Your podcast is ready! 🎧" })).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByText("Talking through Mitochondria are the powerhouse of the")).toBeVisible();
  await expect(dialog.getByText(/· 28 lines · Sam and Jo/)).toBeVisible();
  await expect(dialog.getByTestId("quota-chip")).toHaveText("2 of 3 left today");
}

test.describe("podcasts", () => {
  test.beforeEach(async ({ page }) => { await stubSpeech(page); });

  test("make an episode, play it with highlighting, jump, check a source, finish, carry on", async ({ page }, info) => {
    test.setTimeout(120_000);
    await subjectWithNote(page, "Biology");

    // The fifth study tool.
    const tile = page.getByTestId("podcast-tile");
    await expect(tile).toHaveAccessibleName("Podcasts, listen to your notes");
    await tile.click();
    await expect(page).toHaveURL(/\/podcasts$/);
    await expect(page.getByRole("heading", { name: "Podcasts", level: 1 })).toBeVisible();
    await expect(page.getByTestId("podcast-empty")).toContainText("No episodes yet");
    await expectNoA11yViolations(page);

    await page.getByRole("button", { name: "Make a podcast" }).click();
    await makeEpisode(page);
    await expectNoA11yViolations(page);
    await page.locator("dialog[open]").getByRole("button", { name: "Later" }).click();

    // The shelf: one sticker marked New.
    const sticker = page.getByTestId("podcast-sticker");
    await expect(sticker).toHaveCount(1);
    await expect(sticker.getByText("New", { exact: true })).toBeVisible();
    await expect(sticker).toContainText("made today");
    await expect(sticker).toContainText("From Cells");
    await expect(page.getByTestId("podcast-summary")).toHaveText(/^1 episode · about \d+ min of listening$/);
    await expect(page.locator("#podcast-quota")).toHaveText("2 of 3 left today");
    await expectNoA11yViolations(page);
    await expectNoHorizontalScroll(page);

    await sticker.getByRole("link", { name: /^Listen to Talking through/ }).click();
    await expect(page).toHaveURL(/\/podcasts\/[^/]+$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Talking through Mitochondria are the powerhouse of the");
    const transcript = page.getByRole("list", { name: "Transcript, 28 lines" });
    const rows = transcript.getByRole("listitem");
    await expect(rows).toHaveCount(28);
    await expect(rows.nth(0)).toContainText("Hi, I'm Sam.");
    await expect(rows.nth(1)).toContainText("And I'm Jo. Today we're talking through");
    await expect(rows.nth(2)).toContainText("What should we know about Mitochondria are the powerhouse of the?");
    await expect(rows.nth(3).getByRole("button", { name: "Line 4, Sam: Mitochondria are the powerhouse of the cell." })).toBeVisible();
    await expect(rows.last()).toContainText("Nice work listening. See you next time!");
    await expect(page.getByTestId("podcast-progress")).toContainText("28 lines · about");
    await expectNoA11yViolations(page);
    await expectNoHorizontalScroll(page);

    // Play: Sam talks, line 1 is current and marked.
    const play = page.getByRole("button", { name: "Play", exact: true });
    await expect(play).toBeEnabled();
    await play.click();
    await expect(page.getByTestId("podcast-status")).toHaveText("Playing Talking through Mitochondria are the powerhouse of the");
    await expect(rows.nth(0)).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(0).locator("mark")).toHaveText("Hi, I'm Sam.");
    await expect(page.getByTestId("host-sam-state")).toContainText("talking");
    await expect.poll(async () => (await spoken(page)).map((s) => s.text)).toEqual(["Hi, I'm Sam."]);

    // Next sentence: Jo, in a different voice, after the turn gap.
    await finishSentence(page);
    await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("host-jo-state")).toContainText("talking");
    await expect(page.getByTestId("host-sam-state")).not.toContainText("talking");
    await expect.poll(async () => (await spoken(page)).length).toBe(2);
    const [sam, jo] = await spoken(page);
    expect(sam.voice).toBe("test-uk");
    expect(jo.voice).toBe("test-us");
    await expect(page.getByTestId("podcast-progress")).toContainText(/Line 2 of 28 · /);

    // Pause keeps the line; K resumes from its start.
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(page.getByTestId("host-jo-state")).toContainText("paused");
    await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
    await page.locator("body").press("k");
    await expect(page.getByTestId("host-jo-state")).toContainText("talking");
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toContain("And I'm Jo.");

    // Tap a line: playback jumps there.
    await rows.nth(3).getByRole("button", { name: /^Line 4, Sam:/ }).click();
    await expect(rows.nth(3)).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(3).locator("mark")).toHaveText("Mitochondria are the powerhouse of the cell.");
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toBe("Mitochondria are the powerhouse of the cell.");

    // Its source opens the passage with the quote marked; playback keeps going.
    await rows.nth(3).getByRole("button", { name: "Source for line 4: Cells (note)" }).click();
    const preview = page.getByTestId("citation-preview");
    await expect(preview).toBeVisible();
    await expect(preview.locator("mark")).toHaveText("Mitochondria are the powerhouse of the cell.");
    await expect(preview.getByRole("link", { name: "Open in note" })).toBeVisible();
    await preview.getByRole("button", { name: "Close" }).click();
    await expect(page.getByTestId("host-sam-state")).toContainText("talking");

    // Speed applies to the time left.
    await page.getByLabel("Speed", { exact: true }).selectOption("2");
    await expect(page.getByTestId("podcast-progress")).toContainText("Line 4 of 28");

    // Voices sheet.
    await page.getByRole("button", { name: "Voices" }).first().click();
    const sheet = page.getByTestId("podcast-voices");
    await expect(sheet.getByRole("heading", { name: "Voices" })).toBeVisible();
    await expect(sheet.getByLabel("Sam's voice (explains)")).toHaveValue("test-uk");
    await expect(sheet.getByLabel("Jo's voice (asks)")).toHaveValue("test-us");
    await expectNoA11yViolations(page);
    await sheet.getByRole("button", { name: "Done" }).click();

    if (info.project.name === "mobile") {
      // 375 px: the controls sit in the bottom bar and nothing scrolls sideways.
      await page.setViewportSize({ width: 375, height: 740 });
      await expectNoHorizontalScroll(page);
      const bar = page.getByRole("region", { name: "Podcast player" });
      expect(await bar.evaluate((el) => getComputedStyle(el).position)).toBe("fixed");
      await expectNoA11yViolations(page);
    }

    // Jump to the last line and let it finish: the finished card.
    await rows.last().getByRole("button", { name: /^Line 28, Jo:/ }).click();
    await expect(rows.last()).toHaveAttribute("aria-current", "true");
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toBe("Nice work listening.");
    await finishSentence(page);
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toBe("See you next time!");
    await finishSentence(page);
    const done = page.getByTestId("podcast-finished");
    await expect(done).toContainText("That's the episode! 🎉");
    await expect(done).toContainText("You listened to all 28 lines.");
    await expect(page.getByTestId("podcast-status")).toHaveText("Finished");
    await expectNoA11yViolations(page);

    // Back on the shelf: Listened.
    await done.getByRole("link", { name: "Back to Podcasts" }).click();
    await expect(page.getByTestId("podcast-sticker").getByText("Listened", { exact: true })).toBeVisible();

    // Play a few lines, leave: the shelf offers to carry on.
    await page.getByTestId("podcast-sticker").getByRole("link", { name: /^Listen to/ }).click();
    await rows.nth(4).getByRole("button", { name: /^Line 5, Jo:/ }).click();
    await expect(rows.nth(4)).toHaveAttribute("aria-current", "true");
    await page.getByRole("link", { name: "Back to Biology podcasts" }).click();
    await expect(page.getByTestId("podcast-sticker").getByRole("link", { name: /^Carry on/ })).toHaveText("Carry on · line 5 of 28");
  });

  test("row menu: the same note again offers the episode on the shelf; rename and delete with undo", async ({ page }, info) => {
    test.setTimeout(90_000);
    await subjectWithNote(page, "Chemistry");
    await page.getByTestId("podcast-tile").click();
    await page.getByRole("button", { name: "Make a podcast" }).click();
    await makeEpisode(page);
    await page.locator("dialog[open]").getByRole("button", { name: "Later" }).click();

    // From the note's row menu on the subject page: the note comes ticked, and it's the same text.
    await page.getByRole("link", { name: "← Chemistry", exact: true }).click();
    await page.getByRole("button", { name: "More for Cells", exact: true }).click();
    await page.getByRole("button", { name: "Make a podcast", exact: true }).click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog.getByText(/^From Cells\./)).toBeVisible();
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await expect(dialog.getByTestId("podcast-message")).toContainText("You already have an episode from this exact text");
    await expect(dialog.getByRole("button", { name: "Make a fresh take, uses 1 go" })).toBeVisible();
    await expectNoA11yViolations(page);
    await dialog.getByRole("link", { name: "Open it" }).click();
    await expect(page).toHaveURL(/\/podcasts\/[^/]+$/);
    await page.getByRole("link", { name: "Back to Chemistry podcasts" }).click();

    // Rename.
    const sticker = page.getByTestId("podcast-sticker");
    await sticker.getByRole("button", { name: /^More for / }).click();
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    const name = sticker.getByLabel("Episode name");
    await name.fill("   ");
    await sticker.getByRole("button", { name: "Save" }).click();
    await expect(sticker.getByRole("alert")).toHaveText("Give it a name.");
    await name.fill("Cell biology recap");
    await name.press("Enter");
    await expect(sticker.getByRole("heading", { name: "Cell biology recap" })).toBeVisible();
    await expect(page.getByTestId("toast")).toContainText("Renamed");

    // Delete, undo, delete.
    await sticker.getByRole("button", { name: "More for Cell biology recap" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await sticker.getByRole("group", { name: "Delete this episode?" }).getByRole("button", { name: "Delete" }).click();
    await expect(page.getByTestId("podcast-sticker")).toHaveCount(0);
    await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("podcast-sticker")).toHaveCount(1);
    if (info.project.name === "mobile") {
      await page.setViewportSize({ width: 375, height: 740 });
      await expectNoHorizontalScroll(page);
    }
  });

  test("a note too short for an episode gives the friendly message and keeps the go", async ({ page }) => {
    await subjectWithNote(page, "Physics", "Speed is distance over time. Velocity has a direction too. Acceleration is the change in velocity.", "Motion");
    await page.getByTestId("podcast-tile").click();
    await page.getByRole("button", { name: "Make a podcast" }).click();
    const dialog = page.locator("dialog[open]");
    await dialog.getByRole("checkbox", { name: /Motion/ }).check();
    await expect(dialog.getByTestId("podcast-coverage")).toHaveText("There isn't much text here yet. Tick another source or add a paragraph.");
    await dialog.getByText("Quick · about 3 min").click();
    await expect(dialog.getByRole("radio", { name: "Quick · about 3 min" })).toBeChecked();
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await expect(dialog.getByTestId("podcast-message")).toContainText("There isn't quite enough here for an episode.");
    await expect(dialog.getByTestId("quota-chip")).toHaveText("3 of 3 left today");
    await expectNoA11yViolations(page);
    await dialog.getByRole("button", { name: "Back" }).click();
    await expect(dialog.getByRole("checkbox", { name: /Motion/ })).toBeChecked();
  });

  test("an episode that doesn't exist shows the not-found message", async ({ page }) => {
    await subjectWithNote(page, "History", NOTE);
    const url = page.url();
    await page.goto(`${url}/podcasts/00000000-0000-4000-8000-000000000000`);
    await expect(page.getByTestId("podcast-not-found")).toContainText("We couldn't find that episode. It may have been deleted.");
    await expect(page.getByRole("link", { name: "Back to Podcasts" })).toBeVisible();
  });
});
