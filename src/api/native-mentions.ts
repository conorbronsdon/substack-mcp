import { z } from "zod";
import { handleInput, MAX_MENTIONS, mentionNode, type MentionNode } from "./native-resolved.js";
import { literal, nativeTextRuns, previewContext, type TextRun } from "./native-text.js";

export const mentionInserts = z.array(z.object({
  find: literal.describe("Text to replace with the mention, such as @example. Must occur exactly once in the draft."),
  handle: handleInput.describe("Public Substack handle of the person, without @."),
}).strict()).min(1).max(MAX_MENTIONS)
  .describe("Replace unique, unformatted paragraph or heading text with a native mention of a person. The plan looks up each public profile and previews the name and ID; publishing the post may notify that person. No body, text_edits, insert_blocks or allow_unsupported=true.");
export type MentionInserts = z.output<typeof mentionInserts>;
export const mentionPreviews = z.array(z.object({
  path: z.array(z.number().int().nonnegative()).max(100),
  left_context: z.string().max(48), find: literal, handle: handleInput, node: mentionNode, right_context: z.string().max(48),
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
  const matches = new Map<TextRun, { start: number; end: number; node: MentionNode }[]>();
  const previews: z.output<typeof mentionPreviews> = [];
  for (const [i, { find, handle }] of inserts.entries()) {
    const found = parsed.runs.filter(run => run.text.includes(find));
    const run = found[0];
    if (found.length !== 1 || !run.editable || Object.keys(run.node).sort().join() !== "text,type") return;
    const start = run.text.indexOf(find), end = start + find.length;
    if (run.text.indexOf(find, start + 1) >= 0) return;
    const group = matches.get(run) ?? [];
    if (group.some(other => start < other.end && end > other.start)) return;
    group.push({ start, end, node: nodes[i] });
    matches.set(run, group);
    previews.push({ path: run.path, ...previewContext(run.text, start, end), find, handle, node: nodes[i] });
  }
  if (parsed.nodes + inserts.length * 2 > 10_000) return;
  let updated = body;
  // Later siblings first, so earlier child indexes stay valid while the expected document is built.
  for (const run of parsed.runs.filter(candidate => matches.has(candidate)).reverse()) {
    const pieces: Record<string, unknown>[] = [];
    let position = 0;
    for (const { start, end, node } of matches.get(run)!.sort((a, b) => a.start - b.start)) {
      if (start > position) pieces.push({ type: "text", text: run.text.slice(position, start) });
      pieces.push(node);
      position = end;
    }
    if (position < run.text.length) pieces.push({ type: "text", text: run.text.slice(position) });
    const span = plainTextSpan(updated, run.text);
    if (!span) return;
    updated = updated.slice(0, span[0]) + pieces.map(piece => JSON.stringify(piece)).join(",") + updated.slice(span[1]);
    run.siblings.splice(run.path[run.path.length - 1], 1, ...pieces);
  }
  if (updated.length > limit || JSON.stringify(JSON.parse(updated)) !== JSON.stringify(parsed.doc)) return;
  return { updated, previews };
}

/** Span of the one `{"type":"text","text":...}` object holding `text`; undefined if the string appears elsewhere. */
function plainTextSpan(body: string, text: string): [number, number] | undefined {
  let token: [number, number] | undefined;
  for (const match of body.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
    if (JSON.parse(match[0]) !== text) continue;
    if (token) return;
    token = [match.index, match.index + match[0].length];
  }
  if (!token) return;
  const open = body.lastIndexOf("{", token[0]), close = body.indexOf("}", token[1]);
  return open < 0 || close < 0 ? undefined : [open, close + 1];
}
