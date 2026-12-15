import { z } from "zod";
import { readerSession, type ReaderCredential, type ReaderRequest } from "./reader-session.js";
import { feedItem, projectedRow, projectFeedRow, publicReadOrigin } from "./public-reader.js";
import { archiveText } from "../archive-text.js";
import { SubstackAPIError } from "../utils/errors.js";

/**
 * Read-only research over the configured READER account (#248).
 *
 * Every request goes through readerSession: substack.sid only, only to
 * https://substack.com, GET only. No publication client, publication cookie or
 * anonymous public-reader transport is reachable from here, and nothing here
 * can write. Upstream shapes are source-inferred and unverified; anything that
 * does not match fails closed or is counted in skipped_* rather than guessed.
 */

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const short = z.string().max(4000);
const urlText = z.string().max(4096);
const cursor = z.string().min(1).max(2048).refine(value => !/[\x00-\x1f\x7f-\x9f]/.test(value), "Cursor must not contain control characters.");
const upstreamCursor = cursor.or(z.literal("")).nullish();

/** Per-call page bound; Substack controls actual page sizes and may return fewer. */
export const READER_PAGE_MAX = 50;
/** Upstream rows inspected per page before local truncation. Larger pages fail closed. */
const UPSTREAM_ROWS_MAX = 200;
/** Byte limits per upstream response. Oversized responses fail with response_too_large. */
const LIST_BYTES = 2_000_000, POST_BYTES = 4_000_000;
export const READER_BODY_DEFAULT_CHARS = 20_000;
export const READER_BODY_MAX_CHARS = 100_000;

// --- Upstream (tolerant: unknown keys are stripped, never echoed) ---
const upstreamPublication = z.object({ id, name: short.nullish(), subdomain: short.nullish(),
  custom_domain: short.nullish(), base_url: urlText.nullish() });
const upstreamSubscription = z.object({ publication_id: id.nullish(), membership_state: short.nullish(),
  created_at: short.nullish(), publication: upstreamPublication.nullish() });
const upstreamPost = z.object({ id, is_saved: z.boolean().nullish(), is_viewed: z.boolean().nullish(), read_progress: z.number().finite().nullish(), title: short.nullish(), subtitle: short.nullish(), canonical_url: urlText.nullish(),
  post_date: short.nullish(), audience: short.nullish(), publication_id: id.nullish(), wordcount: count.nullish() });
const upstreamInboxItem = z.object({ post_id: id, publication_id: id.nullish(), content_date: short.nullish(),
  seen_at: short.nullish(), saved_at: short.nullish(), archived_at: short.nullish() });
const rows = z.array(z.unknown()).max(UPSTREAM_ROWS_MAX);
const subscriptionsPage = z.object({ items: rows.optional(), subscriptions: rows.optional(), publications: rows.optional(),
  nextCursor: upstreamCursor, more: z.boolean().nullish() })
  .refine(value => value.items !== undefined || value.subscriptions !== undefined);
const inboxPage = z.object({ posts: rows, publications: rows.optional(), inboxItems: rows.optional(),
  nextCursor: upstreamCursor, more: z.boolean().nullish() });
const feedPage = z.object({ items: rows, nextCursor: upstreamCursor, more: z.boolean().nullish() });
const postPage = z.object({ post: upstreamPost.extend({ body_html: z.string().nullish() }), publication: upstreamPublication.nullish() });

// --- Inputs ---
export const subscriptionsInput = z.object({
  limit: z.number().int().min(1).max(READER_PAGE_MAX).default(25).describe("Rows to return, 1–50 (default 25)."),
  cursor: cursor.optional().describe("next_cursor from a previous page."),
});
export const inboxInput = z.object({
  limit: z.number().int().min(1).max(READER_PAGE_MAX).default(20).describe("Rows to return, 1–50 (default 20)."),
  after: cursor.optional().describe("next_after from a previous page."),
});
export const notesFeedInput = z.object({
  limit: z.number().int().min(1).max(READER_PAGE_MAX).default(20).describe("Items to return, 1–50 (default 20)."),
  cursor: cursor.optional().describe("next_cursor from a previous page."),
});
export const readerPostInput = z.object({
  post_id: id.describe("Substack post ID, for example from list_reader_inbox."),
  include_body: z.boolean().default(false).describe("Return plain body text as Substack serves it to the reader account. Off by default."),
  max_body_chars: z.number().int().min(500).max(READER_BODY_MAX_CHARS).default(READER_BODY_DEFAULT_CHARS)
    .describe(`Body text cap in characters, 500–${READER_BODY_MAX_CHARS} (default ${READER_BODY_DEFAULT_CHARS}).`),
});

// --- Outputs ---
const publicationRef = z.object({ id, name: short.nullable(), url: urlText.nullable() });
const pageBounds = {
  limit: count.min(1).max(READER_PAGE_MAX), returned: count.max(READER_PAGE_MAX),
  truncated: z.boolean(), omitted_rows: count, skipped_rows: count, has_more: z.boolean().nullable(),
};
export const subscriptionsOutput = z.object({ ...pageBounds, next_cursor: cursor.nullable(),
  subscriptions: z.array(z.object({ publication: publicationRef, membership_state: short.nullable(), subscribed_at: short.nullable() })).max(READER_PAGE_MAX) });
export const inboxOutput = z.object({ ...pageBounds, next_after: cursor.nullable(),
  continuation: z.enum(["upstream_cursor", "last_item_date_unverified", "none"]),
  items: z.array(z.object({ post_id: id, title: short.nullable(), subtitle: short.nullable(), url: urlText.nullable(),
    post_date: short.nullable(), audience: short.nullable(), publication: publicationRef.nullable(), inbox_date: short.nullable(),
    read_progress: z.number().nullable(), read: z.boolean().nullable(), saved: z.boolean().nullable(), archived: z.boolean().nullable(),
    read_at: short.nullable(), saved_at: short.nullable() })).max(READER_PAGE_MAX) });
export const notesFeedOutput = z.object({ ...pageBounds, tab: z.literal("for-you"), next_cursor: cursor.nullable(),
  items: z.array(projectedRow).max(READER_PAGE_MAX) });
export const readerPostOutput = z.object({ id, title: short.nullable(), subtitle: short.nullable(), url: urlText.nullable(),
  post_date: short.nullable(), audience: short.nullable(), wordcount: count.nullable(), publication: publicationRef.nullable(),
  body_text: z.string().max(READER_BODY_MAX_CHARS).nullable(), body_truncated: z.boolean(),
  body_status: z.enum(["not_requested", "absent", "public", "restricted_as_served", "too_complex"]) });

export type ReaderResearchCode = "invalid_upstream_response" | "not_found";
export class ReaderResearchError extends SubstackAPIError {
  constructor(public code: ReaderResearchCode, status: number) {
    super(status, "Reader read could not be verified.", "reader_research", undefined, "client");
    this.name = "ReaderResearchError";
  }
}
function invalid(): never { throw new ReaderResearchError("invalid_upstream_response", 502); }
function parse<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) invalid();
  return result.data;
}
/** Parse rows one at a time; a malformed row is counted, never guessed. */
function each<T extends z.ZodTypeAny>(schema: T, values: unknown[] | undefined) {
  const parsed: z.output<T>[] = [];
  let skipped = 0;
  for (const value of values ?? []) {
    const row = schema.safeParse(value);
    if (row.success) parsed.push(row.data); else skipped++;
  }
  return { parsed, skipped };
}
function publicationUrl(p: z.output<typeof upstreamPublication>): string | null {
  const candidates = [p.custom_domain ? `https://${p.custom_domain}` : null,
    p.subdomain ? `https://${p.subdomain}.substack.com` : null, p.base_url ?? null];
  for (const value of candidates) {
    const origin = value ? publicReadOrigin(value.replace(/\/$/, "")) : null;
    if (origin) return origin;
  }
  return null;
}
function publicationRefOf(p: z.output<typeof upstreamPublication> | undefined | null) {
  return p ? { id: p.id, name: p.name ?? null, url: publicationUrl(p) } : null;
}
function state(value: string | null | undefined) { return value === undefined ? null : value !== null; }
function bound<T>(values: T[], limit: number) {
  const kept = values.slice(0, limit);
  return { kept, omitted: values.length - kept.length };
}

/** Read-only access to the configured reader account. Holds no publication client. */
export class ReaderResearch {
  private request: ReaderRequest;
  constructor(config: { reader: ReaderCredential; userAgent?: string; timeoutMs?: number }) {
    this.request = readerSession(config.reader, config.userAgent, config.timeoutMs).request;
  }
  private async get(path: string, maxBytes: number): Promise<unknown> {
    try { return await this.request(path, { method: "GET" }, maxBytes); }
    catch (error) {
      if (error instanceof SubstackAPIError && error.statusCode === 404 && error.statusSource === "http") throw new ReaderResearchError("not_found", 404);
      throw error;
    }
  }

  async listSubscriptions(value: z.input<typeof subscriptionsInput>) {
    const input = subscriptionsInput.parse(value);
    const params = new URLSearchParams({ limit: String(input.limit) });
    if (input.cursor) params.set("cursor", input.cursor);
    const page = parse(subscriptionsPage, await this.get(`/api/v1/subscriptions/all/v2?${params}`, LIST_BYTES));
    const pubs = each(upstreamPublication, page.publications);
    const byId = new Map(pubs.parsed.map(p => [p.id, p]));
    if (byId.size !== pubs.parsed.length) invalid();
    let skipped = 0;
    let projected: z.output<typeof subscriptionsOutput>["subscriptions"];
    if (page.items) {
      projected = [];
      const itemSchema = z.object({ type: z.literal("subscription"), pub: upstreamPublication,
        subscription: upstreamSubscription.extend({ id: id.optional() }).refine(s => s.id !== undefined || s.publication_id != null) });
      for (const item of page.items) {
        if (z.object({ type: z.enum(["label", "add_more"]) }).safeParse(item).success) continue;
        const parsed = itemSchema.safeParse(item);
        if (!parsed.success) { skipped++; continue; }
        const { pub, subscription } = parsed.data;
        if (subscription.publication_id != null && subscription.publication_id !== pub.id) { skipped++; continue; }
        projected.push({ publication: publicationRefOf(pub)!, membership_state: subscription.membership_state ?? null,
          subscribed_at: subscription.created_at ?? null });
      }
    } else {
      const subs = each(upstreamSubscription, page.subscriptions ?? []);
      skipped += subs.skipped;
      projected = [];
      for (const s of subs.parsed) {
        if (s.publication && s.publication_id != null && s.publication.id !== s.publication_id) { skipped++; continue; }
        const ref = publicationRefOf(s.publication ?? (s.publication_id != null ? byId.get(s.publication_id) : undefined));
        if (!ref) { skipped++; continue; }
        projected.push({ publication: ref, membership_state: s.membership_state ?? null, subscribed_at: s.created_at ?? null });
      }

    }
    const { kept, omitted } = bound(projected, input.limit);
    const next_cursor = page.more === false ? null : page.nextCursor || null;
    return subscriptionsOutput.parse({ limit: input.limit, returned: kept.length, truncated: omitted > 0, omitted_rows: omitted,
      skipped_rows: skipped, next_cursor, subscriptions: kept,
      has_more: page.more ?? (page.nextCursor === undefined ? null : next_cursor !== null) });
  }

  async listInbox(value: z.input<typeof inboxInput>) {
    const input = inboxInput.parse(value);
    const params = new URLSearchParams({ limit: String(input.limit) });
    if (input.after) params.set("after", input.after);
    const page = parse(inboxPage, await this.get(`/api/v1/reader/posts?${params}`, LIST_BYTES));
    const posts = each(upstreamPost, page.posts);
    const pubs = each(upstreamPublication, page.publications);
    const postById = new Map(posts.parsed.map(p => [p.id, p]));
    if (postById.size !== posts.parsed.length) invalid();
    const pubById = new Map(pubs.parsed.map(p => [p.id, p]));
    if (pubById.size !== pubs.parsed.length) invalid();
    let skipped = posts.skipped;
    // Inbox items carry ordering and read/saved state; without them, state is unknown (null).
    const entries: z.output<typeof upstreamInboxItem>[] = [];
    if (page.inboxItems?.length) {
      const items = each(upstreamInboxItem, page.inboxItems);
      skipped += items.skipped;
      for (const item of items.parsed) {
        if (!postById.has(item.post_id)) { skipped++; continue; }
        entries.push(item);
      }
    }
    const seen = new Set(entries.map(item => item.post_id));
    if (seen.size !== entries.length) invalid();
    const partial = !!page.inboxItems?.length && posts.parsed.some(post => !seen.has(post.id));
    if (partial || !entries.length) {
      const metadata = new Map(entries.map(entry => [entry.post_id, entry]));
      entries.length = 0;
      for (const post of posts.parsed) {
        entries.push(metadata.get(post.id) ?? { post_id: post.id, publication_id: post.publication_id });
        metadata.delete(post.id);
      }
      entries.push(...metadata.values());
    }
    const projected = entries.map(entry => {
      const post = postById.get(entry.post_id);
      if (entry.publication_id != null && post?.publication_id != null && entry.publication_id !== post.publication_id) invalid();
      const pubId = entry.publication_id ?? post?.publication_id ?? null;
      return { post_id: entry.post_id, title: post?.title ?? null, subtitle: post?.subtitle ?? null,
        url: post?.canonical_url ?? null, post_date: post?.post_date ?? null, audience: post?.audience ?? null,
        publication: pubId !== null ? publicationRefOf(pubById.get(pubId)) : null,
        inbox_date: entry.content_date ?? null,
        read_progress: post?.read_progress ?? null, read: post?.is_viewed ?? state(entry.seen_at), saved: post?.is_saved ?? state(entry.saved_at), archived: state(entry.archived_at),
        read_at: post?.is_viewed === false ? null : entry.seen_at ?? null, saved_at: post?.is_saved === false ? null : entry.saved_at ?? null };
    });
    const { kept, omitted } = bound(projected, input.limit);
    const upstream = page.more === false ? null : page.nextCursor || null;
    const full = entries.length >= input.limit;
    const candidate = kept.at(-1)?.inbox_date ?? null;
    const derived = !partial && !skipped && !upstream && page.more !== false && (page.more || full) && candidate !== null && cursor.safeParse(candidate).success ? candidate : null;
    return inboxOutput.parse({ limit: input.limit, returned: kept.length, truncated: omitted > 0, omitted_rows: omitted,
      skipped_rows: skipped, items: kept, next_after: upstream ?? derived,
      continuation: upstream ? "upstream_cursor" : derived ? "last_item_date_unverified" : "none",
      has_more: page.more ?? (upstream ? true : null) });
  }

  async getNotesFeed(value: z.input<typeof notesFeedInput>) {
    const input = notesFeedInput.parse(value);
    const params = new URLSearchParams({ tab: "for-you", limit: String(input.limit) });
    if (input.cursor) params.set("cursor", input.cursor);
    const page = parse(feedPage, await this.get(`/api/v1/reader/feed?${params}`, LIST_BYTES));
    const items = each(feedItem, page.items);
    const { kept, omitted } = bound(items.parsed.map(projectFeedRow), input.limit);
    const next_cursor = page.more === false ? null : page.nextCursor || null;
    return notesFeedOutput.parse({ tab: "for-you", limit: input.limit, returned: kept.length, truncated: omitted > 0,
      omitted_rows: omitted, skipped_rows: items.skipped, next_cursor, items: kept,
      has_more: page.more ?? (page.nextCursor === undefined ? null : next_cursor !== null) });
  }

  async getPost(value: z.input<typeof readerPostInput>) {
    const input = readerPostInput.parse(value);
    const data = parse(postPage, await this.get(`/api/v1/posts/by-id/${input.post_id}`, POST_BYTES));
    if (data.post.id !== input.post_id) invalid();
    if (data.publication && data.post.publication_id != null && data.publication.id !== data.post.publication_id) invalid();
    const html = data.post.body_html ?? null;
    let body_text: string | null = null, body_truncated = false;
    let body_status: z.output<typeof readerPostOutput>["body_status"] = "not_requested";
    if (input.include_body) {
      let text: string | null = null, complex = false;
      if (html) {
        try { text = archiveText(html); } catch { complex = true; }
      }
      if (complex) body_status = "too_complex";
      else if (!text) body_status = "absent";
      else {
        body_status = data.post.audience === "everyone" ? "public" : "restricted_as_served";
        body_truncated = text.length > input.max_body_chars;
        // Never end on a lone high surrogate.
        body_text = body_truncated ? text.slice(0, input.max_body_chars).replace(/[\uD800-\uDBFF]$/, "") : text;
      }
    }
    return readerPostOutput.parse({ id: data.post.id, title: data.post.title ?? null, subtitle: data.post.subtitle ?? null,
      url: data.post.canonical_url ?? null, post_date: data.post.post_date ?? null, audience: data.post.audience ?? null,
      wordcount: data.post.wordcount ?? null, publication: publicationRefOf(data.publication), body_text, body_truncated, body_status });
  }
}
