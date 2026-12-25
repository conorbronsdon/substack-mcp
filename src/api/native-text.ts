import { z } from "zod";

export const literal = z.string().min(1).max(512).refine(value => !/[\u0000-\u001f\u007f\p{Cs}]/u.test(value));
export const textEdits = z.array(z.object({ find: literal, replace: literal }).strict()).min(1).max(16)
  .describe("Literal, unique replacements within individual paragraph or heading text runs. No Markdown, overlap, deletion, body or allow_unsupported=true.");
export const editPreviews = z.array(z.object({
  path: z.array(z.number().int().nonnegative()).max(100),
  left_context: z.string().max(48), find: literal, replace: literal, right_context: z.string().max(48),
})).max(16);

const containers = new Set(["blockquote", "bullet_list", "ordered_list", "list_item"]);
export type TextRun = { text: string; path: number[]; node: Record<string, unknown>; siblings: unknown[]; editable: boolean };
type Match = { start: number; end: number; replacement: string };
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const CONTEXT = 48;
const high = (code: number) => code >= 0xd800 && code <= 0xdbff;
const low = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** A cut at `i` splits a surrogate pair when a high surrogate sits just before it and a low one at it. */
function splitsPair(text: string, i: number) {
  return i > 0 && i < text.length && high(text.charCodeAt(i - 1)) && low(text.charCodeAt(i));
}
/** Preview context bounded to 48 UTF-16 units, narrowed so it never emits a lone surrogate
 * (strict JSON consumers reject one). Matches already begin and end on code-point boundaries,
 * because `find` cannot contain a lone surrogate. */
export function previewContext(text: string, start: number, end: number) {
  let from = Math.max(0, start - CONTEXT);
  if (splitsPair(text, from)) from += 1;
  let to = Math.min(text.length, end + CONTEXT);
  if (splitsPair(text, to)) to -= 1;
  return { left_context: text.slice(from, start), right_context: text.slice(end, to) };
}

/** Every text node in document order, marked editable when it sits in an ordinary paragraph or heading. */
export function nativeTextRuns(body: string): { doc: Record<string, unknown>; runs: TextRun[]; nodes: number } | undefined {
  const doc: unknown = JSON.parse(body);
  if (!object(doc) || doc.type !== "doc" || !Array.isArray(doc.content)) return;
  const runs: TextRun[] = [];
  let nodes = 0;
  function visit(node: unknown, path: number[], allowed: boolean, parent: string, siblings: unknown[]) {
    if (++nodes > 10_000 || path.length > 100 || !object(node) || typeof node.type !== "string") {
      throw new Error("Invalid or oversized draft structure");
    }
    if (node.type === "text") {
      if (typeof node.text !== "string" || node.content !== undefined) throw new Error("Invalid text node");
      runs.push({ node, text: node.text, path, siblings, editable: allowed && ["paragraph", "heading"].includes(parent) });
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) throw new Error("Invalid content");
      const descend = allowed && !["paragraph", "heading"].includes(parent) && (path.length === 0 || containers.has(node.type) || ["paragraph", "heading"].includes(node.type));
      const parentType = node.type, children: unknown[] = node.content;
      children.forEach((child, i) => visit(child, [...path, i], descend, parentType, children));
    }
  }
  visit(doc, [], true, "", []);
  return { doc, runs, nodes };
}

/** Keep opaque nodes intact, even attributes containing numbers beyond JS precision.
 * Reject ambiguous JSON tokens instead of reserializing a whole document. */
export function editNativeText(body: string | null, edits: z.output<typeof textEdits>, limit: number) {
  if (!body) return;
  const parsed = nativeTextRuns(body);
  if (!parsed) return;
  const { doc, runs } = parsed;
  const matches = new Map<TextRun, Match[]>();
  const previews: z.output<typeof editPreviews> = [];
  for (const { find, replace } of edits) {
    let found = false;
    for (const run of runs) {
      const start = run.text.indexOf(find);
      if (start < 0) continue;
      if (found || !run.editable || run.text.indexOf(find, start + 1) >= 0) return;
      found = true;
      const end = start + find.length;
      const group = matches.get(run) ?? [];
      if (group.some(other => start < other.end && end > other.start)) return;
      group.push({ start, end, replacement: replace });
      matches.set(run, group);
      const { left_context, right_context } = previewContext(run.text, start, end);
      previews.push({ path: run.path, left_context, find, replace, right_context });
    }
    if (!found) return;
  }

  const replacements = new Map<string, string>();
  for (const [run, group] of matches) {
    let result = run.text;
    for (const { start, end, replacement } of group.sort((a, b) => b.start - a.start)) {
      result = result.slice(0, start) + replacement + result.slice(end);
    }
    if (result !== run.text) replacements.set(run.text, result);
    run.node.text = result;
  }
  const seen = new Set<string>();
  const updated = body.replace(/"(?:[^"\\]|\\.)*"/g, token => {
    const value: string = JSON.parse(token);
    const replacement = replacements.get(value);
    if (replacement === undefined) return token;
    if (seen.has(value)) throw new Error("Ambiguous JSON string");
    seen.add(value);
    return JSON.stringify(replacement);
  });
  if (updated.length > limit || JSON.stringify(JSON.parse(updated)) !== JSON.stringify(doc)) return;
  return { updated, previews };
}
