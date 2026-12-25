import { z } from "zod";
import { rootContentSpans } from "./native-blocks.js";
import { compactMention, handleInput, MAX_MENTIONS, type MentionNode } from "./native-resolved.js";
import { literal, nativeTextRuns, previewContext, type TextRun } from "./native-text.js";

export const mentionInserts = z.array(z.object({
  find: literal.describe("Text to replace with the mention, such as @example. Must occur exactly once in the draft."),
  handle: handleInput.describe("Public Substack handle of the person, without @."),
}).strict()).min(1).max(MAX_MENTIONS)
  .describe("Replace unique, unformatted paragraph or heading text with a native mention of a person. The plan looks up each public profile and previews the name and ID; publishing the post may notify that person. No body, text_edits, insert_blocks or allow_unsupported=true.");
export type MentionInserts = z.output<typeof mentionInserts>;
export const mentionPreviews = z.array(z.object({
  path: z.array(z.number().int().nonnegative()).max(100),
  left_context: z.string().max(48), find: literal, handle: handleInput, node: compactMention, right_context: z.string().max(48),
})).max(MAX_MENTIONS);

/**
 * Replace literal text with mention nodes. Only a plain text node (no marks or unknown keys) is
 * split; every byte outside it is kept. Returns undefined when a match is missing, repeated,
 * overlapping or formatted.
 */
export function insertNativeMentions(body: string | null, inserts: MentionInserts, nodes: MentionNode[], limit: number) {
  if (!body || nodes.length !== inserts.length) return;
  const parsed = nativeTextRuns(body);
  if (!parsed) return;
  const visible = joinedText(parsed.runs);
  const matches = new Map<TextRun, { start: number; end: number; node: MentionNode }[]>();
  const previews: z.output<typeof mentionPreviews> = [];
  for (const [i, { find, handle }] of inserts.entries()) {
    if (visible.reduce((total, text) => total + occurrences(text, find), 0) !== 1) return;
    const run = parsed.runs.find(candidate => candidate.text.includes(find));
    if (!run?.editable || Object.keys(run.node).sort().join() !== "text,type") return;
    const start = run.text.indexOf(find), end = start + find.length;
    const group = matches.get(run) ?? [];
    if (group.some(other => start < other.end && end > other.start)) return;
    group.push({ start, end, node: nodes[i] });
    matches.set(run, group);
    previews.push({ path: run.path, ...previewContext(run.text, start, end), find, handle, node: nodes[i] });
  }
  if (parsed.nodes + inserts.length * 2 > 10_000) return;
  let updated = body;
  // Later nodes first: earlier spans and child indexes stay valid while both documents change.
  for (const run of parsed.runs.filter(candidate => matches.has(candidate)).reverse()) {
    const [from, to] = nodeSpan(body, run.path);
    const raw = body.slice(from, to).match(plainText);
    if (!raw) return;
    const [, before, escaped, after] = raw;
    const fragment = (start: number, end: number) => before + escaped.slice(rawOffset(escaped, start), rawOffset(escaped, end)) + after;
    const pieces: string[] = [];
    let position = 0;
    for (const { start, end, node } of matches.get(run)!.sort((a, b) => a.start - b.start)) {
      if (start > position) pieces.push(fragment(position, start));
      pieces.push(JSON.stringify(node));
      position = end;
    }
    if (position < run.text.length) pieces.push(fragment(position, run.text.length));
    updated = updated.slice(0, from) + pieces.join(",") + updated.slice(to);
    run.siblings.splice(run.path[run.path.length - 1], 1, ...pieces.map(piece => JSON.parse(piece)));
  }
  if (updated.length > limit || JSON.stringify(JSON.parse(updated)) !== JSON.stringify(parsed.doc)) return;
  return { updated, previews };
}

/** Text as a reader sees it: neighboring text nodes joined, so a repeat split by formatting still counts. */
function joinedText(runs: TextRun[]): string[] {
  const joined: string[] = [];
  runs.forEach((run, i) => {
    const previous = runs[i - 1];
    if (previous?.siblings === run.siblings && previous.path[previous.path.length - 1] + 1 === run.path[run.path.length - 1]) joined[joined.length - 1] += run.text;
    else joined.push(run.text);
  });
  return joined;
}
function occurrences(text: string, find: string): number {
  let count = 0;
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) count++;
  return count;
}

/** A text node with only `type` and `text`, split into what surrounds the still-escaped text. */
const plainText = /^(\{\s*(?:"type"\s*:\s*"text"\s*,\s*)?"text"\s*:\s*")((?:[^"\\]|\\.)*)("\s*(?:,\s*"type"\s*:\s*"text"\s*)?\})$/;

/** Position of the node at a content path in the original JSON. */
function nodeSpan(body: string, path: number[]): [number, number] {
  let from = 0, to = body.length;
  for (const index of path) {
    const [start, end] = rootContentSpans(body.slice(from, to)).elements[index];
    [from, to] = [from + start, from + end];
  }
  return [from, to];
}

/** Offset in escaped JSON string text of a UTF-16 index in the decoded text. */
function rawOffset(escaped: string, index: number): number {
  let offset = 0;
  for (let unit = 0; unit < index; unit++) offset += escaped[offset] !== "\\" ? 1 : escaped[offset + 1] === "u" ? 6 : 2;
  return offset;
}
