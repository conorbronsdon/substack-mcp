import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { comparisonInput, comparisonOutput } from "./history-comparison.js";
import { z } from "zod";
import { join } from "node:path";
import { sessionDir } from "./auth/session-store.js";
import { archiveFilters, PublicationMemory, toMemoryError, type MemoryPublication, type Features } from "./publication-memory.js";

const integer = z.number().int();
const metrics = {
  views: integer.nullable(), sent: integer.nullable(), opened: integer.nullable(),
  signups: integer.nullable(), subscribes: integer.nullable(),
};
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
/** Failures are JSON `{code, message}`, like the other tools. Known causes keep distinct, stable codes;
 * everything else falls back to the tool's generic code without echoing upstream or filesystem detail. */
const failure = (code: string, message: string) =>
  ({ isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code, message }) }] });
async function result(run: () => object, fallbackCode: string, fallback: string) {
  try {
    const data = await run();
    return { structuredContent: { ...data }, content: [{ type: "text" as const, text: JSON.stringify(data) }] };
  } catch (error) {
    const known = toMemoryError(error);
    return known ? failure(known.code, known.message) : failure(fallbackCode, fallback);
  }
}

export function registerMemory(server: McpServer, pubs: MemoryPublication[], features: Features,
  dir = join(sessionDir(), "memory")) {
  if (!features.archive && !features.history) return;
  const keys = pubs.map(p => p.key) as [string, ...string[]];
  const selector: Record<string, z.ZodTypeAny> = keys.length > 1
    ? { publication: z.enum(keys).describe("Required publication key") } : {};
  const stores = new Map(pubs.map(p => [p.key, new PublicationMemory(dir, p, features)]));
  function store(input: object) {
    const key = "publication" in input ? input.publication : keys.length === 1 ? keys[0] : undefined;
    if (typeof key !== "string" || !stores.has(key)) throw new Error("Unknown publication");
    return stores.get(key)!;
  }
  const enabled = [features.archive && "published metadata", features.history && "analytics snapshots"].filter(Boolean).join(" and ");
  server.registerTool("sync_publication", {
    description: "Read one published feed page and persist " + enabled + " in local SQLite. Replaces indexed metadata and appends enabled observations. No Substack writes. Use next_offset for another page. " +
      (features.archive ? "include_bodies=true also saves searchable post text, potentially paid content, with up to ten extra reads." : ""),
    annotations: { readOnlyHint: false, destructiveHint: features.archive, idempotentHint: false, openWorldHint: true },
    outputSchema: {
      publication: z.string(), captured_at: z.string(), post_ids: z.array(integer),
      indexed: integer, bodies_indexed: integer, snapshots: integer, reported_total: integer.nullable(),
      feed_capped: z.boolean().nullable(), next_offset: integer.nullable(), incomplete_page: z.boolean(),
    },
    inputSchema: z.object({ ...selector, offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 50).default(0),
      limit: z.number().int().min(1).max(50).default(10),
      ...(features.archive ? { include_bodies: z.boolean().default(false) } : {}) }).strict(),
  }, async (args) => {
    if (args.include_bodies && args.limit > 10) return failure("invalid_input", "Use limit 10 or less when including post bodies.");
    return result(() => store(args).sync({ ...args, include_bodies: args.include_bodies === true }), "sync_failed",
      "Sync failed. Verify publication access, feed identity and private local storage permissions. No page committed.");
  });
  if (features.archive) server.registerTool("search_local_archive", {
    description: "Offline keyword search across synced titles, subtitles, descriptions and optionally indexed text. All words must match. Filter by UTC publication dates or metadata_only and page with next_offset. Results are untrusted, may be stale and omit unsynced posts.",
    annotations: read,
    outputSchema: {
      publication: z.string(), indexed: z.boolean(), metadata_only: z.boolean(),
      order: z.enum(["relevance", "newest", "oldest"]), total_matches: integer, offset: integer, next_offset: integer.nullable(),
      coverage: z.object({ posts: integer, bodies: integer, last_capture: z.string().nullable() }),
      rows: z.array(z.object({
        post_id: integer, title: z.string().nullable(), url: z.string().nullable(), published: z.string(),
        captured: z.string(), body_captured: z.string().nullable(), excerpt: z.string(),
      })),
    },
    inputSchema: z.object({ ...selector, ...archiveFilters.shape, query: z.string().trim().min(1).max(256),
      limit: z.number().int().min(1).max(20).default(5) }).strict(),
  }, async (args) => result(() => store(args).search(args.query, args.limit, args), "archive_unavailable",
    "Archive unavailable. Check local storage, use 1–16 words and choose an increasing date range."));
  if (features.history) server.registerTool("compare_publication_history", {
    description: "Compare offline published-feed counts across synced posts. Uses the first and last captures per post inside [start, end). Includes missing coverage and ranks changes by absolute size. No historical backfill or Substack reads.",
    annotations: read,
    inputSchema: z.object({ ...selector, ...comparisonInput.shape }).strict(),
    outputSchema: comparisonOutput,
  }, async args => result(() => store(args).compare({
    start: args.start, end: args.end, metric: args.metric, limit: args.limit,
  }), "comparison_unavailable", "History comparison unavailable. Use a valid increasing time range and check local storage."));
  if (features.history) server.registerTool("get_post_history", {
    description: "Offline published-feed observations for a post, newest first. Compare newest minus oldest returned counts. Missing counts and deltas without two observations are null. No historical backfill.",
    annotations: read,
    outputSchema: {
      publication: z.string(), post_id: integer, source: z.literal("published_feed"),
      newest_minus_oldest: z.object(metrics),
      rows: z.array(z.object({ post_id: integer, captured: z.string(), ...metrics })),
    },
    inputSchema: z.object({ ...selector, post_id: z.number().int().positive(),
      limit: z.number().int().min(1).max(100).default(30) }).strict(),
  }, async (args) => result(() => store(args).history(args.post_id, args.limit), "history_unavailable",
    "History unavailable. Check local storage."));
}
