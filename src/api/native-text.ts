import { z } from "zod";

const literal = z.string().min(1).max(512).refine(value => !/[\u0000-\u001f\u007f\p{Cs}]/u.test(value));
export const textEdits = z.array(z.object({ find: literal, replace: literal }).strict()).min(1).max(16)
  .describe("Literal, unique replacements within individual paragraph or heading text runs. No Markdown, overlap, deletion, body or allow_unsupported=true.");
export const editPreviews = z.array(z.object({
  path: z.array(z.number().int().nonnegative()).max(100),
  left_context: z.string().max(48), find: literal, replace: literal, right_context: z.string().max(48),
})).max(16);

const containers = new Set(["blockquote", "bullet_list", "ordered_list", "list_item"]);
type Run = { text: string; path: number[]; node: Record<string, unknown>; editable: boolean };
type Match = { start: number; end: number; replacement: string };
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Keep opaque nodes intact, even attributes containing numbers beyond JS precision.
 * Reject ambiguous JSON tokens instead of reserializing a whole document. */
export function editNativeText(body: string | null, edits: z.output<typeof textEdits>, limit: number) {
  if (!body) return;
  const doc: unknown = JSON.parse(body);
  if (!object(doc) || doc.type !== "doc" || !Array.isArray(doc.content)) return;
  const runs: Run[] = [];
  let nodes = 0;
  function visit(node: unknown, path: number[], allowed: boolean, parent: string) {
    if (++nodes > 10_000 || path.length > 100 || !object(node) || typeof node.type !== "string") {
      throw new Error("Invalid or oversized draft structure");
    }
    if (node.type === "text") {
      if (typeof node.text !== "string" || node.content !== undefined) throw new Error("Invalid text node");
      runs.push({ node, text: node.text, path, editable: allowed && ["paragraph", "heading"].includes(parent) });
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) throw new Error("Invalid content");
      const descend = allowed && !["paragraph", "heading"].includes(parent) && (path.length === 0 || containers.has(node.type) || ["paragraph", "heading"].includes(node.type));
      const parentType = node.type;
      node.content.forEach((child, i) => visit(child, [...path, i], descend, parentType));
    }
  }
  visit(doc, [], true, "");
  const matches = new Map<Run, Match[]>();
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
      previews.push({ path: run.path, left_context: run.text.slice(Math.max(0, start - 48), start),
        find, replace, right_context: run.text.slice(end, end + 48) });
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
