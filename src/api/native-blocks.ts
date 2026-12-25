import { z } from "zod";
import { MAX_POST_EMBEDS, postEmbedNode, postUrlInput, type PostEmbedNode } from "./native-resolved.js";

/**
 * Typed native blocks that can be inserted into an existing draft. Only shapes
 * with known editor attributes are offered: `youtube2` with `attrs.videoId`,
 * `button` with `attrs.url` and `attrs.text`, and `digestPostEmbed` built from a
 * public post (native-resolved.ts). Other editor nodes are preserved
 * byte-for-byte in existing drafts but cannot be created.
 */
const MAX_INSERTS = 16;
const MAX_INDEX = 10_000;
const CONTEXT_CHARS = 48;

function safeHttpsUrl(value: string): boolean {
  if (/[\u0000- \u007f]/.test(value)) return false;
  if (!/^https:\/\/[^/]/i.test(value) || /[\\\p{Cc}\p{Z}\p{Cf}\p{Cs}]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.href.length <= 2048 && url.protocol === "https:" && !url.username && !url.password && !!url.hostname;
  } catch { return false; }
}
const label = z.string().min(1).max(200)
  .refine(value => !/[\p{Cc}\p{Zl}\p{Zp}\p{Cf}\p{Cs}]/u.test(value) && value.trim() === value, "Single-line text without leading or trailing whitespace");

export const nativeBlock = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("youtube"),
    video_id: z.string().regex(/^[A-Za-z0-9_-]{11}$/).describe("The 11-character YouTube video ID, not a URL."),
  }).strict(),
  z.object({
    type: z.literal("button"),
    text: label.describe("Button label shown to readers."),
    url: z.string().max(2048).refine(safeHttpsUrl, "Absolute HTTPS URL without credentials or whitespace").describe("Absolute HTTPS destination."),
  }).strict(),
  z.object({
    type: z.literal("post"),
    url: postUrlInput.describe("Public Substack post URL ending in /p/slug. The plan reads its public card data without credentials."),
  }).strict(),
]);
export type NativeBlockInput = z.output<typeof nativeBlock>;

export const blockInserts = z.array(z.object({
  index: z.number().int().nonnegative().max(MAX_INDEX)
    .describe("Zero-based top-level position in the current draft body. The block is inserted before the block at this index; the block count appends. Indexes refer to the original body."),
  block: nativeBlock,
}).strict()).min(1).max(MAX_INSERTS)
  .refine(inserts => inserts.filter(({ block }) => block.type === "post").length <= MAX_POST_EMBEDS, `At most ${MAX_POST_EMBEDS} post embeds per change`)
  .describe("Insert native youtube (youtube2.attrs.videoId), button (button.attrs.text/url) or post (digestPostEmbed card for a public post URL, at most 4) blocks at top-level positions without reserializing other content. For people, use insert_mentions. No body, text_edits or allow_unsupported=true.");
export type BlockInserts = z.output<typeof blockInserts>;

const neighbor = z.object({ type: z.string().max(128).nullable(), text: z.string().max(CONTEXT_CHARS) });
export const blockInsertPreviews = z.array(z.object({
  index: z.number().int().nonnegative().max(MAX_INDEX),
  node: z.discriminatedUnion("type", [
    z.object({ type: z.literal("youtube2"), attrs: z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/) }).strict() }).strict(),
    z.object({ type: z.literal("button"), attrs: z.object({ url: z.string().max(2048).refine(safeHttpsUrl), text: label }).strict() }).strict(),
    postEmbedNode,
  ]),
  paywall: z.enum(["no_paywall", "before_paywall", "after_paywall", "multiple_paywalls"]),
  previous: neighbor, next: neighbor,
})).max(MAX_INSERTS);

/** The exact node written for a validated input that needs no lookup. */
export function nativeNode(block: Exclude<NativeBlockInput, { type: "post" }>): z.output<typeof blockInsertPreviews>[number]["node"] {
  return block.type === "youtube"
    ? { type: "youtube2" as const, attrs: { videoId: block.video_id } }
    : { type: "button" as const, attrs: { url: new URL(block.url).href, text: block.text } };
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Minimal scanner over JSON already accepted by JSON.parse: it locates the byte
// spans of the root object's content elements so the untouched text is kept.
const whitespace = new Set([" ", "\t", "\n", "\r"]);
function skipWs(s: string, i: number): number { while (i < s.length && whitespace.has(s[i])) i++; return i; }
function skipString(s: string, i: number): number {
  for (i++; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "\"") return i + 1;
  }
  throw new Error("Unterminated string");
}
function skipValue(s: string, i: number): number {
  if (s[i] === "\"") return skipString(s, i);
  if (s[i] === "{" || s[i] === "[") {
    let depth = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === "\"") { i = skipString(s, i); continue; }
      if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { if (--depth === 0) return i + 1; }
      i++;
    }
    throw new Error("Unterminated container");
  }
  const start = i;
  while (i < s.length && !whitespace.has(s[i]) && s[i] !== "," && s[i] !== "]" && s[i] !== "}") i++;
  if (i === start) throw new Error("Missing value");
  return i;
}
function consume(s: string, i: number, c: string): number {
  if (s[i] !== c) throw new Error("Unexpected JSON structure");
  return i + 1;
}
/** Spans of each element of the root object's single "content" array. */
export function rootContentSpans(s: string): { open: number; elements: [number, number][] } {
  let i = consume(s, skipWs(s, 0), "{");
  let found: { open: number; elements: [number, number][] } | undefined;
  i = skipWs(s, i);
  if (s[i] === "}") throw new Error("Empty root");
  for (;;) {
    i = skipWs(s, i);
    if (s[i] !== "\"") throw new Error("Unexpected JSON structure");
    const keyStart = i;
    i = skipString(s, i);
    const key: unknown = JSON.parse(s.slice(keyStart, i));
    i = skipWs(s, consume(s, skipWs(s, i), ":"));
    if (key === "content") {
      if (found) throw new Error("Duplicate content key");
      const open = i;
      i = skipWs(s, consume(s, i, "["));
      const elements: [number, number][] = [];
      if (s[i] !== "]") {
        for (;;) {
          i = skipWs(s, i);
          const start = i;
          i = skipValue(s, i);
          elements.push([start, i]);
          i = skipWs(s, i);
          if (s[i] === ",") { i++; continue; }
          break;
        }
      }
      i = consume(s, i, "]");
      found = { open, elements };
    } else i = skipValue(s, i);
    i = skipWs(s, i);
    if (s[i] === ",") { i++; continue; }
    i = consume(s, i, "}");
    break;
  }
  if (skipWs(s, i) !== s.length || !found) throw new Error("Unexpected root structure");
  return found;
}

/** Bounded text of a neighboring block: its end for the previous block, its start for the next. */
const cleanPreview = (s: string) => s.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cf}\p{Cs}]/gu, " ");
function textOf(node: unknown, fromEnd: boolean): string {
  const parts: string[] = [];
  const stack = [node];
  let length = 0;
  while (stack.length) {
    const current = stack.pop();
    if (!object(current)) continue;
    if (current.type === "text" && typeof current.text === "string") {
      const remaining = CONTEXT_CHARS + 1 - length;
      const part = fromEnd ? current.text.slice(-remaining) : current.text.slice(0, remaining);
      parts.push(part);
      length += part.length;
    }
    if (length >= CONTEXT_CHARS) break;
    if (Array.isArray(current.content)) for (let i = 0; i < current.content.length; i++) {
      stack.push(current.content[fromEnd ? i : current.content.length - 1 - i]);
    }
  }
  if (fromEnd) parts.reverse();
  // Cut on code points so a surrogate pair is never split.
  const points = Array.from(cleanPreview(parts.join("")));
  if (fromEnd) points.reverse();
  const kept: string[] = [];
  let units = 0;
  for (const point of points) {
    if (units + point.length > CONTEXT_CHARS) break;
    kept.push(point); units += point.length;
  }
  if (fromEnd) kept.reverse();
  return kept.join("");
}
function summarizeNeighbor(node: unknown, fromEnd: boolean) {
  if (!object(node)) return { type: null, text: "" };
  return { type: typeof node.type === "string" ? cleanPreview(node.type.slice(0, 128)) : null, text: textOf(node, fromEnd) };
}

/**
 * Insert typed native blocks at top-level positions. Every byte of the original
 * body outside the inserted text is kept, including attributes beyond JS number
 * precision, unknown nodes, marks and paywalls. Returns undefined for an unsafe
 * position or unsupported document; throws for malformed or oversized input.
 * `embeds` holds the resolved node of each post insert, in input order.
 */
export function insertNativeBlocks(body: string | null, inserts: BlockInserts, limit: number, embeds: PostEmbedNode[] = []) {
  if (!body || embeds.length !== inserts.filter(({ block }) => block.type === "post").length) return;
  const remaining = [...embeds];
  const doc: unknown = JSON.parse(body);
  if (!object(doc) || doc.type !== "doc" || !Array.isArray(doc.content)) return;
  let nodes = 0;
  const pending: { node: unknown; depth: number }[] = [{ node: doc, depth: 0 }];
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (++nodes > 10_000 || depth > 100 || !object(node) || typeof node.type !== "string") throw new Error("Invalid or oversized draft structure");
    if (node.type === "paywall" && depth !== 1) return;
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) throw new Error("Invalid content");
      for (const child of node.content) pending.push({ node: child, depth: depth + 1 });
    }
  }
  if (nodes + inserts.length > 10_000) throw new Error("Oversized draft structure");
  const content = doc.content as Record<string, unknown>[];
  const spans = rootContentSpans(body);
  if (spans.elements.length !== content.length) throw new Error("Unexpected root structure");
  const paywalls = content.flatMap((node, i) => node.type === "paywall" ? [i] : []);
  const previews: z.output<typeof blockInsertPreviews> = [];
  const grouped = new Map<number, string[]>();
  for (const { index, block } of inserts) {
    // An index past the end, or one that separates a footnote from the paragraph
    // or footnote run before it, would change the editor's footnote layout.
    if (index > content.length || content[index]?.type === "footnote") return;
    const node = block.type === "post" ? remaining.shift()! : nativeNode(block);
    const serialized = JSON.stringify(node);
    grouped.set(index, [...grouped.get(index) ?? [], serialized]);
    previews.push({
      index, node,
      paywall: !paywalls.length ? "no_paywall" : paywalls.length > 1 ? "multiple_paywalls" : index <= paywalls[0] ? "before_paywall" : "after_paywall",
      previous: summarizeNeighbor(content[index - 1], true),
      next: summarizeNeighbor(content[index], false),
    });
  }
  let updated = body;
  for (const index of [...grouped.keys()].sort((a, b) => b - a)) {
    const text = grouped.get(index)!.join(",");
    const [at, insertion]: [number, string] = !content.length ? [spans.open + 1, text]
      : index < content.length ? [spans.elements[index][0], text + ","]
      : [spans.elements[content.length - 1][1], "," + text];
    updated = updated.slice(0, at) + insertion + updated.slice(at);
  }
  // The result must parse to the original document with only the new nodes added.
  const expected = { ...doc, content: content.flatMap((node, i) => [...(grouped.get(i) ?? []).map(text => JSON.parse(text)), node]).concat((grouped.get(content.length) ?? []).map(text => JSON.parse(text))) };
  if (updated.length > limit || JSON.stringify(JSON.parse(updated)) !== JSON.stringify(expected)) return;
  return { updated, previews };
}
