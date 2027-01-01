// The note a recording becomes (recording-notes.md section 4): Tiptap JSON the note editor opens
// as-is, plus the plain text the editor would save for it (blocks joined by a blank line), so the
// note gets its passages straight away. Only plain text nodes: nothing from the model or the audio
// is ever read as HTML or Markdown.
import { clockText } from "./audio";

export type TextNode = { type: "text"; text: string };
export type Block =
  | { type: "paragraph"; content: TextNode[] }
  | { type: "heading"; attrs: { level: 2 }; content: TextNode[] }
  | { type: "bulletList"; content: { type: "listItem"; content: { type: "paragraph"; content: TextNode[] }[] }[] };

export type RecordingSummary = { overview: string[]; points: string[] };

const t = (text: string): TextNode => ({ type: "text", text });
export const para = (text: string): Block => ({ type: "paragraph", content: [t(text)] });
export const heading = (text: string): Block => ({ type: "heading", attrs: { level: 2 }, content: [t(text)] });
export const bullets = (items: string[]): Block => ({ type: "bulletList", content: items.map((i) => ({ type: "listItem", content: [{ type: "paragraph", content: [t(i)] }] })) });

export const NOTE_TITLE_MAX = 200;
export const recordingNoteTitle = (name: string) => `Recording: ${name}`.slice(0, NOTE_TITLE_MAX);

/** The note's first line. */
export function recordingIntro(name: string, durationSec: number, summarised: boolean): string {
  const base = introBase(name, durationSec);
  return summarised ? base : `${base} We couldn't write the summary this time.`;
}

export const introBase = (name: string, durationSec: number) =>
  `🎙 Written out from your recording "${name}" (${clockText(durationSec)}). We may have misheard some words, so check names, numbers and formulas.`;

export function recordingDocument(input: { name: string; durationSec: number; summary: RecordingSummary | null; paragraphs: string[] }): {
  title: string; contentJson: { type: "doc"; content: Block[] }; contentText: string;
} {
  const { name, durationSec, summary, paragraphs } = input;
  const intro = recordingIntro(name, durationSec, !!summary);
  const blocks: Block[] = [para(intro)];
  const lines: string[] = [intro];
  if (summary) {
    blocks.push(heading("Summary"), ...summary.overview.map(para));
    lines.push("Summary", ...summary.overview);
    if (summary.points.length) {
      blocks.push(heading("Key points"), bullets(summary.points));
      lines.push("Key points", ...summary.points);
    }
  }
  blocks.push(heading("What was said"), ...paragraphs.map(para));
  lines.push("What was said", ...paragraphs);
  return { title: recordingNoteTitle(name), contentJson: { type: "doc", content: blocks }, contentText: lines.join("\n\n") };
}
