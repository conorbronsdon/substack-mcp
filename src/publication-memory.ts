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

// Index readable text only. Never render HTML, follow links or load embeds.
async function bodyText(raw: unknown) {
  const html = z.string().max(2_000_000).nullish().parse(raw);
  if (!html) return null;
  const { archiveText } = await import("./archive-text.js");
  return archiveText(html);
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
    if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077))) throw new Error("Private directory required");
    if (write && !existsSync(this.file)) closeSync(openSync(this.file, "wx", 0o600));
    const file = lstatSync(this.file);
    if (!file.isFile() || (process.platform !== "win32" && (file.mode & 0o077))) throw new Error("Private file required");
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
      else if (scope.id !== publication) throw new Error("Publication changed");
      if (this.features.archive) db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS posts USING fts5(
        title, subtitle, description, body, url UNINDEXED, published UNINDEXED, captured UNINDEXED, body_captured UNINDEXED)`);
      for (const post of posts) {
        if (this.features.archive) this.index(db, post, captured);
        if (this.features.history) {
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
    if (old && String(old.captured) > captured) throw new Error("Newer sync already committed");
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
