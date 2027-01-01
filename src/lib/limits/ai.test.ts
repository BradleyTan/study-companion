import { describe, expect, it } from "vitest";
import { APP_BUDGET, appBudgetFor, DAILY_ATTEMPTS, DAILY_LIMITS, quotaFrom, quotaLabel, PODCAST_EPISODES, RECORDING_MAX_SEC, SCAN_PAGE_READS } from "./ai";

describe("AI quotas", () => {
  it("matches the plan: 15 flashcard sets, 3 mindmaps, 3 quizzes, 20 chat questions, 5 sets of study notes, 10 page reads, 3 podcast episodes and 3 recordings a day, tries capped at 3x (recordings: 2 spare)", () => {
    expect(DAILY_LIMITS).toEqual({ flashcards: 15, mindmap: 3, quiz: 3, chat: 20, notes: 5, scan: 10, podcast: 3, audio: 3 });
    expect(DAILY_ATTEMPTS).toEqual({ flashcards: 45, mindmap: 9, quiz: 9, chat: 60, notes: 15, scan: 30, podcast: 9, audio: 5 });
    expect(SCAN_PAGE_READS).toBe(10);
    expect(PODCAST_EPISODES).toBe(3);
  });

  it("keeps each Whisper model under Groq's free 7,200 audio seconds a day, with room for one full recording", () => {
    for (const m of ["whisper-large-v3", "whisper-large-v3-turbo"]) {
      const b = appBudgetFor("groq", m);
      expect(b.requests).toBeLessThan(100);
      expect(b.tokens + RECORDING_MAX_SEC).toBeLessThanOrEqual(7_200);
    }
  });

  it("gives scan reading its own small budgets: 90 Groq requests, and a Cloudflare cap that leaves the text features' fallback alone", () => {
    expect(appBudgetFor("groq", "qwen/qwen3.8-27b")).toEqual({ requests: 90, tokens: 180_000 });
    const cf = appBudgetFor("cloudflare", "@cf/qwen/qwen3.8-27b");
    expect(cf.requests).toBeLessThan(APP_BUDGET.cloudflare.requests);
    expect(cf.tokens).toBeLessThan(APP_BUDGET.cloudflare.tokens);
  });

  it("gives each Groq model its own app-wide budget, under the free plan's daily limit", () => {
    expect(appBudgetFor("groq", "openai/gpt-oss-120b")).toEqual({ requests: 90, tokens: 180_000 });
    expect(appBudgetFor("groq", "openai/gpt-oss-20b")).toEqual({ requests: 90, tokens: 180_000 });
    expect(appBudgetFor("groq", "some/other-model")).toEqual(APP_BUDGET.groq);
    expect(appBudgetFor("cloudflare", "@cf/meta/llama-3.1-8b-instruct-fast")).toEqual(APP_BUDGET.cloudflare);
  });

  it("computes what's left and never goes below zero", () => {
    expect(quotaFrom("flashcards", 2, true)).toEqual({ kind: "flashcards", used: 2, limit: 15, left: 13, appAllowanceLeft: true });
    expect(quotaFrom("mindmap", 7, false).left).toBe(0);
  });

  it("labels the chip with a full sentence", () => {
    expect(quotaLabel(quotaFrom("flashcards", 2, true))).toBe("13 of 15 left today");
    expect(quotaLabel(quotaFrom("mindmap", 3, true))).toBe("0 of 3 left today");
  });
});
