import { expect, test, type Page, type Route } from "@playwright/test";
import { createSubject, expectNoA11yViolations, expectNoHorizontalScroll, rowAction, smallTargets, startDemo } from "./helpers";

// QA edge cases for podcasts (docs/qa/podcast.md, spec docs/design/screens/podcast.md).
// Demo mode writes the script with the local generator; speech is a stub driven from the test.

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

type Spoken = { text: string; pitch: number; voice: string | null };

/** Fake speech. `voices`: how many on-device voices (0 = none installed); `none`: no speech at all. */
async function stubSpeech(page: Page, opts: { voices?: number; none?: boolean } = {}) {
  await page.addInitScript(({ voices, none }) => {
    const w = window as unknown as Record<string, unknown>;
    if (none) {
      // A browser with no Web Speech at all: neither the property nor the constructor exists.
      for (const target of [Window.prototype, window] as unknown as Record<string, unknown>[]) {
        delete target.speechSynthesis;
        delete target.SpeechSynthesisUtterance;
      }
      return;
    }
    const spoken: Spoken[] = [];
    let current: { onend?: () => void; onerror?: (e: { error: string }) => void } | null = null;
    w.__spoken = spoken;
    const synth = {
      speaking: false, paused: false, pending: false,
      getVoices: () => list,
      speak: (u: Utterance) => { spoken.push({ text: u.text, pitch: u.pitch, voice: (u.voice as { voiceURI?: string } | null)?.voiceURI ?? null }); current = u; synth.speaking = true; },
      cancel: () => { current = null; synth.speaking = false; },
      pause: () => {}, resume: () => {}, addEventListener: () => {}, removeEventListener: () => {},
    };
    w.__finish = () => { const u = current; current = null; synth.speaking = false; u?.onend?.(); };
    w.__fail = () => { const u = current; current = null; synth.speaking = false; u?.onerror?.({ error: "synthesis-failed" }); };
    class Utterance { text: string; rate = 1; pitch = 1; lang = ""; voice: unknown = null; onend?: () => void; onerror?: () => void; constructor(t: string) { this.text = t; } }
    const all = [
      { name: "Test UK", lang: "en-GB", voiceURI: "test-uk", localService: true, default: true },
      { name: "Test US", lang: "en-US", voiceURI: "test-us", localService: true, default: false },
    ];
    const list = all.slice(0, voices);
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { value: Utterance, configurable: true });
  }, { voices: opts.voices ?? 2, none: !!opts.none });
}
type W = { __spoken: Spoken[]; __finish: () => void; __fail: () => void };
const spoken = (page: Page) => page.evaluate(() => (window as unknown as W).__spoken);
const finish = (page: Page) => page.evaluate(() => (window as unknown as W).__finish());
const fail = (page: Page) => page.evaluate(() => (window as unknown as W).__fail());

async function subjectWithNote(page: Page, subject: string) {
  await startDemo(page);
  await createSubject(page, subject);
  await page.getByRole("link", { name: new RegExp(subject) }).click();
  await page.getByRole("button", { name: "+ Write a note" }).first().click();
  await expect(page).toHaveURL(/\/notes\//);
  await page.getByLabel("Title").fill("Cells");
  await page.getByRole("textbox", { name: "Note text" }).click();
  await page.keyboard.insertText(NOTE);
  await expect(page.getByTestId("save-state")).toHaveText("Saved ✓", { timeout: 10_000 });
  await page.getByRole("link", { name: `← ${subject}`, exact: true }).first().click();
  await expect(page).toHaveURL(/\/subjects\/[^/]+$/);
}

async function openMaker(page: Page) {
  await page.getByTestId("podcast-tile").click();
  await expect(page).toHaveURL(/\/podcasts$/);
  await page.getByRole("button", { name: "Make a podcast" }).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByRole("checkbox", { name: /Cells/ }).check();
  return dialog;
}

/** Makes one episode from the shelf and opens it in the player. */
async function episode(page: Page, subject: string) {
  await subjectWithNote(page, subject);
  const dialog = await openMaker(page);
  await dialog.getByRole("button", { name: "Make podcast" }).click();
  await dialog.getByRole("button", { name: "Later" }).click();
  await page.getByRole("link", { name: /^Listen to/ }).click();
  await expect(page.getByRole("list", { name: "Transcript, 28 lines" })).toBeVisible();
}

/** Holds /api/podcast requests until `release()` (the "writing" step stays on screen). */
async function holdMaker(page: Page) {
  let held: Route | null = null;
  let resolveSeen: () => void = () => {};
  const seen = new Promise<void>((r) => { resolveSeen = r; });
  await page.route("**/api/podcast", (route) => { held = route; resolveSeen(); });
  return {
    seen,
    release: async () => { const r = held as Route | null; held = null; await r?.continue(); await page.unroute("**/api/podcast"); },
  };
}

test.describe("podcast QA", () => {
  test("Cancel while writing: back to Step 1 with choices kept, nothing saved, the go is still there", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await subjectWithNote(page, "Biology");
    const dialog = await openMaker(page);
    await dialog.getByText("Quick · about 3 min").click();
    const hold = await holdMaker(page);
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await hold.seen;
    await expect(dialog.getByTestId("podcast-writing-line")).toHaveText("Reading your notes…");
    await expect(dialog.getByRole("status").filter({ hasText: "Writing your podcast" })).toHaveText("Writing your podcast. This takes about 30 seconds.");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expectNoA11yViolations(page);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect(dialog.getByRole("heading", { name: "Make a podcast" })).toBeVisible();
    await expect(dialog.getByText("Stopped. If Sam and Jo had already finished, the episode is on your shelf.")).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /Cells/ })).toBeChecked();
    await expect(dialog.getByRole("radio", { name: "Quick · about 3 min" })).toBeChecked();
    await expect(dialog.getByTestId("quota-chip")).toHaveText("3 of 3 left today");

    // The request never reached the server: after a reload the shelf is still empty and the chip full.
    await page.unroute("**/api/podcast");
    await page.reload();
    await expect(page.getByTestId("podcast-empty")).toBeVisible();
    await expect(page.locator("#podcast-quota")).toHaveText("3 of 3 left today");
  });

  test("closing the dialog while writing keeps going; a toast with Listen says when it's ready", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await subjectWithNote(page, "Chemistry");
    const dialog = await openMaker(page);
    const hold = await holdMaker(page);
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await hold.seen;
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await hold.release();

    const toast = page.getByTestId("toast");
    await expect(toast).toContainText("Your Chemistry podcast is ready");
    await expect(page.getByTestId("podcast-sticker")).toHaveCount(1);
    await expect(page.getByTestId("podcast-sticker").getByText("New", { exact: true })).toBeVisible();
    await expect(page.locator("#podcast-quota")).toHaveText("2 of 3 left today");
    await toast.getByRole("link", { name: "Listen" }).click();
    await expect(page).toHaveURL(/\/podcasts\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("list", { name: "Transcript, 28 lines" })).toBeVisible();
  });

  test("already made: Open it is free; Make a fresh take uses a go and adds an episode", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await subjectWithNote(page, "Physics");
    let dialog = await openMaker(page);
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await dialog.getByRole("button", { name: "Later" }).click();
    await page.getByRole("button", { name: "Make a podcast" }).click();
    dialog = page.locator("dialog[open]");
    await dialog.getByRole("checkbox", { name: /Cells/ }).check();
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    const msg = dialog.getByTestId("podcast-message");
    await expect(msg).toContainText("You already have an episode from this exact text: Talking through Mitochondria are the powerhouse of the.");
    await expect(dialog.getByRole("heading", { name: "Make a podcast" })).toBeFocused();
    await expect(msg.getByTestId("quota-chip")).toHaveCount(0);
    // Back keeps the choices.
    await dialog.getByRole("button", { name: "Back" }).click();
    await expect(dialog.getByRole("checkbox", { name: /Cells/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await dialog.getByRole("button", { name: "Make a fresh take, uses 1 go" }).click();
    await expect(dialog.getByRole("heading", { name: "Your podcast is ready! 🎧" })).toBeVisible();
    await expect(dialog.getByTestId("quota-chip")).toHaveText("1 of 3 left today");
    await dialog.getByRole("button", { name: "Later" }).click();
    await expect(page.getByTestId("podcast-sticker")).toHaveCount(2);
    await expect(page.getByTestId("podcast-summary")).toHaveText(/^2 episodes · /);
  });

  test("busy (per-minute limit) and muddled replies offer Try again; the go isn't used", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await subjectWithNote(page, "Geology");
    const dialog = await openMaker(page);
    const quota = { kind: "podcast", used: 0, limit: 3, left: 3, appAllowanceLeft: true };
    let n = 0;
    await page.route("**/api/podcast", (route) => {
      n++;
      if (n === 1) return route.fulfill({ json: { ok: true, result: { status: "busy", quota } } });
      if (n === 2) return route.abort("connectionreset");
      return route.continue();
    });
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    const msg = dialog.getByTestId("podcast-message");
    await expect(msg).toContainText("Sam and Jo are a bit busy right now. Try again in a minute. This one didn't use up a go.");
    await expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(msg).toContainText("The script got muddled. Try again. This one didn't use up a go.");
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.getByRole("heading", { name: "Your podcast is ready! 🎧" })).toBeVisible();
    await expect(dialog.getByTestId("quota-chip")).toHaveText("2 of 3 left today");
  });

  test("a line that fails is skipped; three failures in a row stop with 'Jo's voice stopped working'", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await episode(page, "History");
    const status = page.getByTestId("podcast-status");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(async () => (await spoken(page)).length).toBe(1);
    await fail(page); // line 1 (Sam)
    await expect(status).toHaveText("Couldn't say that line. Skipping…");
    await expect(page.locator("li[data-line='2']")).toHaveAttribute("aria-current", "true");
    await expect.poll(async () => (await spoken(page)).length).toBe(2);
    await fail(page); // line 2, sentence 1 (Jo)
    await expect.poll(async () => (await spoken(page)).length).toBe(3);
    await fail(page); // line 2, sentence 2 (Jo)
    const alert = page.getByTestId("podcast-voice-failed");
    await expect(alert).toContainText("Jo's voice stopped working. Try another voice.");
    await expect(status).toHaveText("Jo's voice stopped working. Try another voice.");
    await alert.getByRole("button", { name: "Voices" }).click();
    await expect(page.getByTestId("podcast-voices").getByRole("heading", { name: "Voices" })).toBeVisible();
    await page.getByTestId("podcast-voices").getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "Voices" }).first()).toBeFocused();
    // Play carries on from the line where it stopped.
    await page.getByTestId("podcast-play").click();
    await expect(alert).toHaveCount(0);
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toContain("And I'm Jo.");
  });

  test("one voice on the device: Jo uses it higher, with a one-time note", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page, { voices: 1 });
    await episode(page, "Music");
    const note = page.getByTestId("podcast-one-voice");
    await expect(note).toContainText("Your device has one voice, so Jo uses it a little higher. You can pick an online voice for Jo in Voices.");
    await expect(page.getByTestId("podcast-status")).toHaveText(/Your device has one voice/);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await finish(page);
    await expect.poll(async () => (await spoken(page)).length).toBe(2);
    const [sam, jo] = await spoken(page);
    expect(sam).toMatchObject({ voice: "test-uk", pitch: 0.9 });
    expect(jo).toMatchObject({ voice: "test-uk", pitch: 1.2 });
    await page.getByRole("button", { name: "Voices" }).first().click();
    const sheet = page.getByTestId("podcast-voices");
    await expect(sheet.getByText("Your device has one voice, so Jo uses it a little higher.")).toBeVisible();
    await sheet.getByRole("button", { name: "Done" }).click();
    await note.getByRole("button", { name: "Got it" }).click();
    await expect(note).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("list", { name: "Transcript, 28 lines" })).toBeVisible();
    await expect(page.getByTestId("podcast-one-voice")).toHaveCount(0);
  });

  test("Space on Play isn't a scroll: the transcript keeps following; a real scroll shows 'Back to now'", async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "keyboard and wheel");
    test.setTimeout(90_000);
    await stubSpeech(page);
    await episode(page, "Art");
    await page.getByTestId("podcast-play").focus();
    await page.keyboard.press("Space");
    await expect(page.locator("li[data-line='1']")).toHaveAttribute("aria-current", "true");
    await finish(page);
    await expect(page.locator("li[data-line='2']")).toHaveAttribute("aria-current", "true");
    await page.waitForTimeout(500);
    await expect(page.getByRole("button", { name: /^Back to now/ })).toHaveCount(0);
    await expect(page.getByTestId("podcast-play")).toBeFocused();

    // The student scrolls away, then the line changes: no auto-scroll, a chip instead.
    await page.mouse.move(800, 400);
    await page.mouse.wheel(0, 2500);
    await page.waitForTimeout(300);
    await finish(page);
    await finish(page);
    const chip = page.getByRole("button", { name: /^Back to now/ });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveText("Back to now ↑");
    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(page.locator("li[aria-current='true']")).toBeInViewport();
  });

  test("Listen now (?play=1) starts at line 1 and tidies the address", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await subjectWithNote(page, "Drama");
    const dialog = await openMaker(page);
    await dialog.getByRole("button", { name: "Make podcast" }).click();
    await dialog.getByRole("link", { name: "Listen now" }).click();
    await expect(page).toHaveURL(/\/podcasts\/[0-9a-f-]{36}$/);
    await expect(page.locator("li[data-line='1']")).toHaveAttribute("aria-current", "true");
    await expect.poll(async () => (await spoken(page)).map((s) => s.text)).toEqual(["Hi, I'm Sam."]);
    await expect(page.getByTestId("host-sam-state")).toContainText("talking");
  });

  test("375 px: the bottom bar never covers the last line or the finished card, and it has 44 px targets", async ({ page }, info) => {
    test.skip(info.project.name !== "mobile", "phone layout");
    test.setTimeout(90_000);
    await stubSpeech(page);
    await page.setViewportSize({ width: 375, height: 740 });
    await episode(page, "Biology");
    const bar = page.getByRole("region", { name: "Podcast player" });
    // The lock-screen note makes the bar taller than its 112 px design height.
    await expect(bar.getByText(/Keep StudyNest open while you listen/)).toBeVisible();
    await expect(bar).toHaveCSS("position", "fixed");
    const covered = async () => {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(200);
      const barTop = (await bar.boundingBox())!.y;
      const list = (await page.getByTestId("transcript").boundingBox())!;
      return list.y + list.height - barTop;
    };
    await expect.poll(covered).toBeLessThanOrEqual(0);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);

    // Finish the episode: the finished card sits above the bar.
    await page.locator("li[data-line='28']").getByRole("button", { name: /^Line 28, Jo:/ }).click();
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toBe("Nice work listening.");
    await finish(page);
    await expect.poll(async () => (await spoken(page)).at(-1)?.text).toBe("See you next time!");
    await finish(page);
    const done = page.getByTestId("podcast-finished");
    await expect(done).toContainText("That's the episode! 🎉");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
    const card = (await done.boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);

    // Got it: the bar shrinks back and the room follows.
    await bar.getByRole("button", { name: "Got it" }).click();
    await expect(bar.getByText(/Keep StudyNest open/)).toHaveCount(0);
    await expect.poll(async () => (await bar.boundingBox())!.height).toBeLessThan(160);
    await expectNoHorizontalScroll(page);
  });

  test("dark mode, reduced motion, 375 px: player and shelf pass axe", async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport: { width: 375, height: 800 }, colorScheme: "dark", reducedMotion: "reduce", hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await stubSpeech(page);
    await episode(page, "Latin");
    await page.getByRole("button", { name: "Play" }).click();
    await expect(page.getByTestId("host-sam-state")).toContainText("talking");
    // Reduced motion: no lift on the talking host and no sound-wave bars, the chip still says it.
    expect(await page.locator(".host-on").evaluate((el) => getComputedStyle(el).transform)).toBe("none");
    await expect(page.locator(".wave")).toBeHidden();
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
    await page.getByRole("link", { name: "Back to Latin podcasts" }).click();
    await expect(page.getByTestId("podcast-sticker")).toHaveCount(1);
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
    await context.close();
  });

  test("no speech in this browser: notices, Play explains, the transcript and sources still work", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page, { none: true });
    await episode(page, "Ethics");
    expect(await page.evaluate(() => "speechSynthesis" in window)).toBe(false);
    await expect(page.getByRole("note").filter({ hasText: "This browser can't speak" })).toHaveText("This browser can't speak, so Sam and Jo can't talk here. You can still read the transcript.");
    const play = page.getByTestId("podcast-play");
    await expect(play).toHaveAttribute("aria-disabled", "true");
    await play.click({ force: true }); // aria-disabled still takes the press, to explain why
    await expect(page.getByRole("alert").filter({ hasText: "Read aloud isn't available" })).toHaveText("Read aloud isn't available in this browser. Try Chrome, Edge or Safari.");
    await page.locator("li[data-line='4']").getByRole("button", { name: "Source for line 4: Cells (note)" }).click();
    await expect(page.getByTestId("citation-preview").locator("mark")).toHaveText("Mitochondria are the powerhouse of the cell.");
    await page.getByTestId("citation-preview").getByRole("button", { name: "Close" }).click();
    await page.getByRole("link", { name: "Back to Ethics podcasts" }).click();
    await expect(page.getByTestId("podcast-no-speech")).toContainText("This browser can't speak, so Sam and Jo can't talk here. Try Chrome, Edge or Safari.");
  });

  test("a deleted note: 'Source deleted' with the saved quote; Make again leaves it out", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await episode(page, "Botany");
    const player = page.url();
    // A live citation link goes through passageHref (?quote=… on the note).
    await page.locator("li[data-line='4']").getByRole("button", { name: /^Source for line 4/ }).click();
    await expect(page.getByTestId("citation-preview").getByRole("link", { name: "Open in note" })).toHaveAttribute("href", /\/notes\/[0-9a-f-]{36}\?quote=/);
    await page.getByTestId("citation-preview").getByRole("button", { name: "Close" }).click();

    await page.getByRole("link", { name: "Back to Botany podcasts" }).click();
    await page.getByRole("link", { name: "← Botany" }).click();
    await page.getByRole("button", { name: "More for Cells", exact: true }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).filter({ visible: true }).last().click();
    await page.getByRole("dialog", { name: "Delete this note?" }).getByRole("button", { name: /Delete/ }).click();
    await expect(page.getByRole("button", { name: "More for Cells", exact: true })).toHaveCount(0);

    await page.goto(player);
    await expect(page.locator("header").getByText("Source deleted")).toBeVisible();
    await expect(page.locator("header").getByRole("link", { name: "Cells" })).toHaveCount(0);
    const row = page.locator("li[data-line='4']");
    await expect(row.getByText("Source deleted")).toBeVisible();
    await row.getByRole("button", { name: /^Source for line 4/ }).click();
    const preview = page.getByTestId("citation-preview");
    await expect(preview).toContainText("Mitochondria are the powerhouse of the cell.");
    await expect(preview.getByRole("link", { name: /Open in/ })).toHaveCount(0);
    await preview.getByRole("button", { name: "Close" }).click();

    await page.getByRole("link", { name: "Back to Botany podcasts" }).click();
    const sticker = page.getByTestId("podcast-sticker");
    await expect(sticker.getByText("Source deleted")).toBeVisible();
    await sticker.getByRole("button", { name: /^More for / }).click();
    await page.getByRole("button", { name: "Make again", exact: true }).click();
    const dialog = page.locator("dialog[open]");
    await expect(dialog.getByText("Cells has been deleted, so it's left out.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Make podcast" })).toBeDisabled();
  });

  test("deleting the subject deletes its episodes", async ({ page }) => {
    test.setTimeout(90_000);
    await stubSpeech(page);
    await episode(page, "Zoology");
    const player = page.url();
    const subjectUrl = player.replace(/\/podcasts\/.*$/, "");
    await page.goto(subjectUrl);
    await rowAction(page, "Zoology", "Delete subject", "Delete");
    await page.getByRole("dialog", { name: "Delete Zoology?" }).getByRole("button", { name: "Delete subject" }).click();
    await expect(page).toHaveURL(/\/subjects$/);
    // The subject is gone, so its episode is too (the route streams, so the status stays 200).
    await page.goto(player);
    await expect(page.getByText("This page fell out of the notebook")).toBeVisible();
    await expect(page.getByRole("list", { name: /^Transcript/ })).toHaveCount(0);
  });
});
