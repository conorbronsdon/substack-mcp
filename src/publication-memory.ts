import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compareHistory, type comparisonInput } from "./history-comparison.js";
import { z } from "zod";
import type { PublicationConfig } from "./server.js";

export type MemoryPublication = PublicationConfig & { userId: string };
export type Features = { archive: boolean; history: boolean };
export const memoryFeatures = (env: NodeJS.ProcessEnv): Features => ({
  archive: env.SUBSTACK_ARCHIVE === "1", history: env.SUBSTACK_HISTORY === "1",
});

export const archiveFilters = z.object({
  published_from: z.string().date().optional().describe("Inclusive UTC publication date, YYYY-MM-DD"),
  published_before: z.string().date().optional().describe("Exclusive UTC publication date, YYYY-MM-DD"),
  metadata_only: z.boolean().default(false).describe("Search and return excerpts only from titles, subtitles and descriptions"),
  order: z.enum(["relevance", "newest", "oldest"]).default("relevance"),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 20).default(0),
});

const count = z.number().int().nonnegative().nullish();
const identity = z.object({
  id: z.number().int().positive(), publication_id: z.number().int().positive().nullish(),
  is_published: z.literal(true).optional(),
});
const text = z.string().max(10000).nullish();
const published = identity.extend({
  title: text, subtitle: text, description: text, post_date: z.string().max(64).refine(s => Number.isFinite(Date.parse(s))),
  canonical_url: z.string().max(4096).url().regex(/^https?:\/\//).nullish(),
  stats: z.object({ views: count, sent: count, opened: count, signups: count, subscribes: count }).nullish(),
});
const metrics = ["views", "sent", "opened", "signups", "subscribes"] as const;
type Post = z.output<typeof published> & { body?: string | null };
type Page = { offset: number; limit: number; include_bodies?: boolean };

function validateIdentity(raw: unknown, publication: number) {
  const post = identity.parse(raw);
  if (post.publication_id != null && post.publication_id !== publication) throw new Error("Publication mismatch");
  return post.id;
}

/** Stable failure codes for the memory tools. Messages never include paths, keys or upstream detail. */
export type MemoryErrorCode = "publication_changed" | "newer_sync_committed" | "concurrent_sync" | "storage_not_private" | "fts5_unavailable";
const memoryMessages: Record<MemoryErrorCode, string> = {
  publication_changed: "This local store is bound to a different publication ID than the one Substack now returns. Nothing was committed. Use a separate private MCP home for the other publication, or remove the memory directory to start over.",
  newer_sync_committed: "A newer sync already committed at least one post on this page. Nothing from this call was committed. Run the sync again to refresh.",
  concurrent_sync: "Another sync wrote this page at the same moment or holds the local database. Nothing from this call was committed. Retry once the other sync finishes.",
  storage_not_private: "Local memory storage must be an owner-only directory (0700) holding owner-only regular files (0600). Restrict the permissions and retry.",
  fts5_unavailable: "This Node build's SQLite lacks FTS5, which the local archive needs. Use Node 22.13+ or 24 with built-in SQLite, or unset SUBSTACK_ARCHIVE.",
};
export class MemoryError extends Error {
  constructor(public readonly code: MemoryErrorCode) { super(memoryMessages[code]); this.name = "MemoryError"; }
}
/** Map known failures, including raw SQLite ones, to a MemoryError. Anything else stays unclassified. */
export function toMemoryError(error: unknown): MemoryError | undefined {
  if (error instanceof MemoryError) return error;
  const message = error instanceof Error ? error.message : "";
  if (/no such module: fts5/i.test(message)) return new MemoryError("fts5_unavailable");
  if (/database is locked|SQLITE_BUSY/i.test(message)) return new MemoryError("concurrent_sync");
  return undefined;
}

const MAX_BODY_UNITS = 2_000_000;
// Index readable text only. Never render HTML, follow links or load embeds.
// One oversized body is recorded as unavailable (null) instead of aborting its whole page.
async function bodyText(raw: unknown) {
  const html = z.string().nullish().parse(raw);
  if (!html || html.length > MAX_BODY_UNITS) return null;
  const { archiveText, ArchiveLimitError } = await import("./archive-text.js");
  try { return archiveText(html); } catch (error) {
    if (error instanceof ArchiveLimitError) return null;
    throw error;
  }
}

export class PublicationMemory {
  private readonly file: string;
  constructor(private dir: string, private pub: MemoryPublication, private features: Features) {
    const scope = JSON.stringify([pub.key, pub.client.origin, pub.userId]);
    this.file = join(dir, createHash("sha256").update(scope).digest("hex") + ".sqlite");
  }

  private open(write: boolean) {
    if (write) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!write && !existsSync(this.file)) return null;
    const dir = lstatSync(this.dir);
    if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077))) throw new MemoryError("storage_not_private");
    if (write && !existsSync(this.file)) closeSync(openSync(this.file, "wx", 0o600));
    const file = lstatSync(this.file);
    if (!file.isFile() || (process.platform !== "win32" && (file.mode & 0o077))) throw new MemoryError("storage_not_private");
    return new DatabaseSync(this.file, { readOnly: !write });
  }

  async sync({ offset, limit, include_bodies }: Page) {
    if (include_bodies && (!this.features.archive || limit > 10)) throw new Error("Invalid body request");
    const client = this.pub.client;
    const publication = (await client.getPublication()).data.id;
    const feed = await client.getPublishedPosts(offset, limit);
    const captured = new Date().toISOString();
    const posts: Post[] = z.array(published).max(limit).parse(feed.posts);
    if (feed.reported_total !== null && posts.length && offset + posts.length > feed.reported_total) {
      throw new Error("Inconsistent feed total");
    }
    const ids = new Set<number>();
    for (const post of posts) {
      const id = validateIdentity(post, publication);
      if (ids.has(id)) throw new Error("Duplicate post");
      ids.add(id);
      if (include_bodies) {
        const detail = await client.getPost(id);
        if (validateIdentity(detail, publication) !== id) throw new Error("Post mismatch");
        post.body = await bodyText(detail.body_html);
      }
    }
    // Finish network reads before opening a transaction. An invalid page writes nothing.
    const db = this.open(true)!;
    try {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS scope (id INTEGER PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS observations (
          post_id INTEGER, captured TEXT, views INTEGER, sent INTEGER, opened INTEGER,
          signups INTEGER, subscribes INTEGER, PRIMARY KEY(post_id,captured));
      `);
      const scope = db.prepare("SELECT id FROM scope").get();
      if (!scope) db.prepare("INSERT INTO scope VALUES (?)").run(publication);
      else if (scope.id !== publication) throw new MemoryError("publication_changed");
      if (this.features.archive) db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS posts USING fts5(
        title, subtitle, description, body, url UNINDEXED, published UNINDEXED, captured UNINDEXED, body_captured UNINDEXED)`);
      for (const post of posts) {
        if (this.features.archive) this.index(db, post, captured);
        if (this.features.history) {
          // Same post and millisecond as a committed sync: name the collision instead of a raw constraint error.
          // The check runs inside BEGIN IMMEDIATE, so no other writer can slip in between it and the insert.
          if (db.prepare("SELECT 1 FROM observations WHERE post_id=? AND captured=?").get(post.id, captured)) {
            throw new MemoryError("concurrent_sync");
          }
          db.prepare("INSERT INTO observations VALUES (?,?,?,?,?,?,?)")
            .run(post.id, captured, ...metrics.map(k => post.stats?.[k] ?? null));
        }
      }
      db.exec("COMMIT");
    } finally { db.close(); } // SQLite rolls back an outstanding transaction on close.
    const next = offset + posts.length;
    const more = feed.reported_total === null ? posts.length === limit : next < feed.reported_total;
    return {
      publication: this.pub.key, captured_at: captured, post_ids: [...ids],
      indexed: this.features.archive ? posts.length : 0, bodies_indexed: posts.filter(p => p.body).length,
      snapshots: this.features.history ? posts.length : 0,
      reported_total: feed.reported_total, feed_capped: feed.capped,
      next_offset: more && posts.length ? next : null,
      incomplete_page: posts.length < limit && more,
    };
  }

  private index(db: DatabaseSync, post: Post, captured: string) {
    const old = db.prepare("SELECT captured,body,body_captured FROM posts WHERE rowid=?").get(post.id);
    if (old && String(old.captured) > captured) throw new MemoryError("newer_sync_committed");
    db.prepare("INSERT OR REPLACE INTO posts(rowid,title,subtitle,description,body,url,published,captured,body_captured) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(post.id, post.title ?? null, post.subtitle ?? null, post.description ?? null,
        post.body === undefined ? old?.body ?? null : post.body, post.canonical_url ?? null, post.post_date, captured,
        post.body === undefined ? old?.body_captured ?? null : post.body ? captured : null);
  }

  search(query: string, limit: number, options: z.input<typeof archiveFilters> = {}) {
    const filter = archiveFilters.parse(options);
    const { offset, order, metadata_only, published_from: from, published_before: before } = filter;
    if (from && before && from >= before) throw new Error("Use an increasing date range");
    const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length || words.length > 16) throw new Error("Use 1–16 words");
    const match = words.map(word => '"' + word + '"').join(" AND ");
    const db = this.open(false);
    try {
      // Keep coverage, count and the requested page on one read snapshot.
      db?.exec("BEGIN");
      const ready = db?.prepare("SELECT 1 FROM sqlite_master WHERE name='posts'").get();
      const coverage = ready ? db!.prepare("SELECT count(*) AS posts, count(body_captured) AS bodies, max(captured) AS last_capture FROM posts").get() : undefined;
      const predicates = ["posts MATCH ?"];
      const values = [metadata_only ? "{title subtitle description} : (" + match + ")" : match];
      if (from) { predicates.push("julianday(published) >= julianday(?)"); values.push(from); }
      if (before) { predicates.push("julianday(published) < julianday(?)"); values.push(before); }
      const where = predicates.join(" AND ");
      const sort = order === "relevance" ? "bm25(posts,5,3,2,1)" :
        order === "newest" ? "julianday(published) DESC" : "julianday(published) ASC";
      // Metadata-only never delegates snippet selection to FTS across all columns.
      const excerpt = metadata_only
        ? "trim(coalesce(title,'') || ' ' || coalesce(subtitle,'') || ' ' || coalesce(description,''))"
        : "snippet(posts,-1,'[',']','…',24)";
      const total = ready ? Number(db!.prepare(`SELECT count(*) AS n FROM posts WHERE ${where}`).get(...values)?.n) : 0;
      const rows = ready ? db!.prepare(`SELECT rowid AS post_id,substr(title,1,500) AS title,url,published,captured,body_captured,
        substr(${excerpt},1,1200) AS excerpt FROM posts WHERE ${where}
        ORDER BY ${sort},rowid LIMIT ? OFFSET ?`)
        .all(...values, limit, offset) : [];
      const next = offset + rows.length;
      return {
        publication: this.pub.key, indexed: Boolean(ready), metadata_only, order, total_matches: total, offset,
        next_offset: next < total ? next : null, coverage: coverage ?? { posts: 0, bodies: 0, last_capture: null }, rows,
      };
    } finally { db?.close(); }
  }

  compare(input: z.input<typeof comparisonInput>) {
    const db = this.open(false);
    try { return compareHistory(db, this.pub.key, input); }
    finally { db?.close(); }
  }

  history(id: number, limit: number) {
    const db = this.open(false);
    try {
      const rows = db?.prepare("SELECT * FROM observations WHERE post_id=? ORDER BY captured DESC LIMIT ?")
        .all(id, limit) ?? [];
      const deltas = Object.fromEntries(metrics.map(key => {
        const latest = rows[0]?.[key], earliest = rows.at(-1)?.[key];
        return [key, rows.length > 1 && typeof latest === "number" && typeof earliest === "number" ? latest - earliest : null];
      }));
      return { publication: this.pub.key, post_id: id, source: "published_feed", newest_minus_oldest: deltas, rows };
    } finally { db?.close(); }
  }
}
