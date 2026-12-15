import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SubstackClient } from "../api/client.js";
import type { SubstackPost } from "../api/types.js";
import { MemoryError, PublicationMemory, memoryFeatures, toMemoryError } from "../publication-memory.js";
import { archiveText } from "../archive-text.js";
import { registerMemory } from "../memory-tools.js";
import { createServer } from "../server.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "example-memory-")); });
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });
const both = { archive: true, history: true };
const page = { offset: 0, limit: 10 };
function fixture(key = "alpha", userId = "1") {
  const client = new SubstackClient("https://" + key + ".substack.com", "example-session", userId);
  const pub = { client, key, label: key, userId };
  const publication = { data: { id: 71, name: key, subdomain: key }, publication_url: client.origin,
    fields_not_returned_by_api: [], identity_scope: "Publication host matched; account identity and role are not verified." as const };
  vi.spyOn(client, "getPublication").mockResolvedValue(publication);
  const post = { id: 42, title: "Coffee brewing", subtitle: "Precision", post_date: "2026-01-01", stats: { views: 100, subscribes: 0 } } as SubstackPost;
  const feed = { posts: [post], total: 5, reported_total: 5, capped: null };
  vi.spyOn(client, "getPublishedPosts").mockResolvedValue(feed);
  vi.spyOn(client, "getPost").mockResolvedValue({ ...post, body_html: '<p class="hiddenword">Café grinders</p>' });
  return { pub, client, post, feed, publication };
}

it("persists searchable text only on request and timestamps older body text separately", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-01"));
  const { pub, post, client } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  expect(store.search("coffee", 5).indexed).toBe(false);
  expect(store.history(42, 10).rows).toEqual([]);
  expect(readdirSync(dir)).toEqual([]);
  const first = await store.sync(page);
  expect(first).toMatchObject({ next_offset: 1, incomplete_page: true, bodies_indexed: 0 });
  expect(client.getPost).not.toHaveBeenCalled();
  expect(store.search("grinders", 5).rows).toEqual([]);
  vi.advanceTimersByTime(1000);
  const second = await store.sync({ ...page, include_bodies: true });
  vi.advanceTimersByTime(1000);
  post.title = "Beans";
  await store.sync(page);
  const reopened = new PublicationMemory(dir, pub, both);
  expect(reopened.search("beans grinders", 5).coverage).toMatchObject({ posts: 1, bodies: 1 });
  expect(reopened.search("beans grinders", 5).rows[0]).toMatchObject({ post_id: 42, body_captured: second.captured_at });
  expect(reopened.search("coffee", 5).rows).toEqual([]);
  expect(reopened.search("hiddenword", 5).rows).toEqual([]);
  expect(reopened.search("coffee OR beans", 5).rows).toEqual([]);
  if (process.platform !== "win32") expect(statSync(join(dir, readdirSync(dir)[0])).mode & 0o777).toBe(0o600);
});

it("compares real captures and leaves missing values unknown", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-01"));
  const { pub, post } = fixture();
  const store = new PublicationMemory(dir, pub, { archive: false, history: true });
  await store.sync(page);
  expect(store.history(42, 10).newest_minus_oldest.views).toBeNull();
  vi.advanceTimersByTime(86400000);
  post.stats = { views: 98, subscribes: 3, opened: 5 };
  await store.sync(page);
  expect(store.history(42, 10).newest_minus_oldest).toMatchObject({ views: -2, subscribes: 3, opened: null });
  expect(store.history(42, 1).newest_minus_oldest.views).toBeNull();
  expect(store.search("coffee", 5).indexed).toBe(false);
});

it("separates keys, users and origins and rejects a changed publication ID", async () => {
  const { pub, publication } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  await store.sync(page);
  for (const other of [{ ...pub, key: "beta" }, { ...pub, userId: "2" }, { ...pub, client: fixture("beta").client }]) {
    expect(new PublicationMemory(dir, other, both).history(42, 10).rows).toHaveLength(0);
  }
  publication.data.id++;
  await expect(store.sync(page)).rejects.toMatchObject({ code: "publication_changed" });
  expect(store.history(42, 10).rows).toHaveLength(1);
});

it("rejects duplicates and mismatched detail without committing partial pages", async () => {
  const { pub, feed, post } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  feed.posts.push(post);
  await expect(store.sync(page)).rejects.toThrow("Duplicate");
  feed.posts[1] = { ...post, id: 43 };
  await expect(store.sync({ ...page, include_bodies: true })).rejects.toThrow("mismatch");
  expect(readdirSync(dir)).toEqual([]);
});

it.each([["1", "0"], ["0", "1"], ["1", "1"], ["0", "0"]])("registers only enabled tools (%s,%s) and respects publication selection", async (archive, history) => {
  const features = memoryFeatures({ SUBSTACK_ARCHIVE: archive, SUBSTACK_HISTORY: history });
  const a = fixture(), b = fixture("beta");
  const pubs = [a.pub, b.pub];
  const server = createServer(pubs);
  registerMemory(server, pubs, features, dir);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "example-memory", version: "1" });
  await Promise.all([client.connect(ct), server.connect(st)]);
  try {
    const tools = (await client.listTools()).tools;
    expect(tools.some(t => t.name === "get_post_history")).toBe(features.history);
    expect(tools.some(t => t.name === "search_local_archive")).toBe(features.archive);
    expect(tools.some(t => t.name === "compare_publication_history")).toBe(features.history);
    const sync = tools.find(t => t.name === "sync_publication");
    if (!features.archive && !features.history) { expect(sync).toBeUndefined(); return; }
    expect(sync?.annotations?.readOnlyHint).toBe(false);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    expect((await call("sync_publication", {})).isError).toBe(true);
    expect((await call("sync_publication", { publication: "beta", include_bodies: true, limit: 11 })).isError).toBe(true);
    expect(b.client.getPublication).not.toHaveBeenCalled();
    const synced = await call("sync_publication", { publication: "beta" });
    expect(synced.structuredContent).toMatchObject({ publication: "beta", indexed: Number(archive), snapshots: Number(history) });
    if (features.archive) expect((await call("search_local_archive", { publication: "beta", query: "coffee" })).structuredContent).toMatchObject({ rows: [{ post_id: 42 }] });
    if (features.history) expect((await call("get_post_history", { publication: "beta", post_id: 42 })).structuredContent).toMatchObject({ rows: [{ views: 100 }] });
    if (features.history) {
      const range = { start: "2025-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" };
      expect((await call("compare_publication_history", range)).isError).toBe(true);
      expect((await call("compare_publication_history", { ...range, publication: "alpha" })).structuredContent)
        .toMatchObject({ observed_posts: 0, total_change: null });
      expect((await call("compare_publication_history", { ...range, publication: "beta" })).structuredContent)
        .toMatchObject({ observed_posts: 1, single_observation_posts: 1, total_change: null });
    }
    expect(a.client.getPublication).not.toHaveBeenCalled();
    expect(b.client.getPublishedPosts).toHaveBeenCalledOnce();
  } finally { await client.close(); await server.close(); }
});

it("compares exact endpoints per post and separates missing coverage from zero and decreases", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-01"));
  const { pub, post, feed, client } = fixture();
  const store = new PublicationMemory(dir, pub, { archive: false, history: true });
  const range = { start: "2025-12-31T19:00:00-05:00", end: "2026-01-04T00:00:00Z" };
  expect(store.compare(range).total_change).toBeNull();
  expect(readdirSync(dir)).toEqual([]);
  const capture = async (values: (number | null)[]) => {
    feed.posts = values.map((views, index) => ({
      ...post, id: index + 1, stats: views === null ? undefined : { views },
    } as SubstackPost));
    feed.reported_total = values.length;
    await store.sync(page);
    vi.advanceTimersByTime(86_400_000);
  };
  await capture([12, 7, 1, null, 3, 9]);
  await capture([9, 9, 1, 10, 10]);
  await capture([0, 12, 1, 12, null]);
  await capture([100, 100, 100, 100, 100, 100]);
  expect(store.compare({ ...range, limit: 1 })).toMatchObject({
    observed_posts: 6, eligible_posts: 3, single_observation_posts: 1, missing_endpoint_posts: 2,
    increased: 1, decreased: 1, unchanged: 1, total_change: -7, truncated: true,
    rows: [{ post_id: 1, first_count: 12, last_count: 0, change: -12,
      first_capture: "2026-01-01T00:00:00.000Z", last_capture: "2026-01-03T00:00:00.000Z" }],
  });
  expect(store.compare({ ...range, metric: "sent" })).toMatchObject({ eligible_posts: 0, total_change: null });
  expect(store.compare(range).rows.map(row => row.change)).toEqual([-12, 5, 0]);
  expect(() => store.compare({ ...range, end: range.start })).toThrow();
  expect(client.getPublishedPosts).toHaveBeenCalledTimes(4);
});

it("preserves inline words and block boundaries and rejects excessive nesting", () => {
  expect(archiveText("<p>news<em>letter</em></p><p>notes<br>today</p>")).toBe("newsletter notes today");
  expect(archiveText("  <svg><text>label</text></svg><script>ignore</script>")).toBeNull();
  expect(() => archiveText("<div>".repeat(205) + "end" + "</div>".repeat(205))).toThrow("structure limits");
});

it("extracts readable HTML text without attributes, scripts, hidden nodes or markup", async () => {
  const { pub, client, post } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  vi.mocked(client.getPost).mockResolvedValue({
    ...post, body_html: '<p title="a > secretword">R&#233;su<em>m&eacute;</em></p><p>grinders</p>' +
      '<script>secretword</script><style>secretword</style><template>secretword</template>' +
      '<aside hidden>secretword</aside><div aria-hidden="true">secretword</div><!-- secretword -->',
  });
  await store.sync({ ...page, include_bodies: true });
  expect(store.search("resume grinders", 5).rows).toHaveLength(1);
  expect(store.search("secretword", 5).rows).toEqual([]);
  expect(client.getPost).toHaveBeenCalledOnce();
});

it("pages through a UTC date range, including ties and offset timestamps", async () => {
  const { pub, feed, post, client } = fixture();
  feed.posts = ["2026-01-31T23:00:00-02:00", "2026-01-01", "2026-01-01", "2025-12-31", "2026-01-19"]
    .map((post_date, i) => ({ ...post, post_date, id: i + 1 }));
  const store = new PublicationMemory(dir, pub, both);
  await store.sync(page);
  const range = { published_from: "2026-01-01", published_before: "2026-02-01", order: "newest" as const };
  const first = store.search("coffee", 2, range);
  expect(first).toMatchObject({ total_matches: 3, next_offset: 2, coverage: { posts: 5 } });
  expect(first.rows.map(r => r.post_id)).toEqual([5, 2]);
  expect(store.search("coffee", 2, { ...range, offset: 2 })).toMatchObject({
    total_matches: 3, next_offset: null, rows: [{ post_id: 3 }],
  });
  expect(store.search("coffee", 2, { ...range, offset: 4 })).toMatchObject({ rows: [], total_matches: 3, next_offset: null });
  expect(store.search("coffee", 2, { order: "oldest" }).rows[0].post_id).toBe(4);
  expect(() => store.search("coffee", 1, { ...range, published_from: "2026-02-01" })).toThrow();
  expect(() => store.search("coffee", 1, { published_from: "2026-02-30" })).toThrow();
  expect(client.getPublishedPosts).toHaveBeenCalledOnce();
});

it("names a same-millisecond sync collision and commits nothing from the losing call", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-01"));
  const { pub } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  // Both calls finish their reads before either opens the database, so they capture the same instant.
  const results = await Promise.allSettled([store.sync(page), store.sync(page)]);
  expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  const rejected = results.find(r => r.status === "rejected") as PromiseRejectedResult;
  expect(rejected.reason).toBeInstanceOf(MemoryError);
  expect(rejected.reason).toMatchObject({ code: "concurrent_sync" });
  expect(store.history(42, 10).rows).toHaveLength(1);
  expect(store.search("coffee", 5).coverage).toMatchObject({ posts: 1 });
});

it("refuses to overwrite a newer committed sync with a distinct code", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-02"));
  const { pub } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  await store.sync(page);
  vi.setSystemTime(new Date("2026-01-01"));
  await expect(store.sync(page)).rejects.toMatchObject({ code: "newer_sync_committed" });
  expect(store.history(42, 10).rows).toHaveLength(1);
});

it("records an oversized or over-nested body as unavailable without dropping the rest of its page", async () => {
  const { pub, client, post, feed } = fixture();
  feed.posts = [post, { ...post, id: 43 }, { ...post, id: 44 }];
  const bodies: Record<number, string> = {
    42: "<p>grinders</p>", 43: "<p>" + "oversizedword ".repeat(150_000) + "</p>", 44: "<div>".repeat(205) + "deepword",
  };
  vi.mocked(client.getPost).mockImplementation(async id => ({ ...post, id, body_html: bodies[id] }));
  const store = new PublicationMemory(dir, pub, both);
  expect(await store.sync({ ...page, include_bodies: true })).toMatchObject({ indexed: 3, bodies_indexed: 1, snapshots: 3 });
  expect(store.search("grinders", 5).rows.map(r => r.post_id)).toEqual([42]);
  expect(store.search("oversizedword", 5).rows).toEqual([]);
  expect(store.search("deepword", 5).rows).toEqual([]);
  const all = store.search("coffee", 5);
  expect(all).toMatchObject({ total_matches: 3, coverage: { posts: 3, bodies: 1 } });
  expect(all.rows.filter(r => r.body_captured === null).map(r => r.post_id).sort()).toEqual([43, 44]);
  expect(client.getPost).toHaveBeenCalledTimes(3);
});

it("classifies raw SQLite failures without echoing their detail", () => {
  expect(toMemoryError(new Error("no such module: fts5"))?.code).toBe("fts5_unavailable");
  expect(toMemoryError(new Error("database is locked"))?.code).toBe("concurrent_sync");
  expect(toMemoryError(new MemoryError("storage_not_private"))?.code).toBe("storage_not_private");
  expect(toMemoryError(new Error("example unrelated failure"))).toBeUndefined();
  expect(toMemoryError("database is locked")).toBeUndefined();
  expect(toMemoryError(new Error("no such module: fts5"))?.message).not.toContain("no such module");
});

it.skipIf(process.platform === "win32")("names storage that other users can read", async () => {
  const { pub } = fixture();
  chmodSync(dir, 0o755);
  await expect(new PublicationMemory(dir, pub, both).sync(page)).rejects.toMatchObject({ code: "storage_not_private" });
  expect(readdirSync(dir)).toEqual([]);
});

it("returns stable JSON codes from the tools without leaking upstream or filesystem detail", async () => {
  const { pub, client, publication } = fixture();
  const server = createServer([pub]);
  registerMemory(server, [pub], both, dir);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "example-memory", version: "1" });
  await Promise.all([mcp.connect(ct), server.connect(st)]);
  const failureOf = async (args: Record<string, unknown> = {}) => {
    const reply = await mcp.callTool({ name: "sync_publication", arguments: args });
    expect(reply.isError).toBe(true);
    const text = (reply.content as { type: string; text: string }[])[0].text;
    expect(text).not.toContain(dir);
    expect(text).not.toContain("example upstream detail");
    return JSON.parse(text) as { code: string; message: string };
  };
  try {
    expect((await mcp.callTool({ name: "sync_publication", arguments: {} })).isError).toBeFalsy();
    publication.data.id++;
    expect(await failureOf()).toMatchObject({ code: "publication_changed" });
    publication.data.id--;
    vi.mocked(client.getPublishedPosts).mockRejectedValueOnce(new Error("example upstream detail"));
    expect(await failureOf()).toMatchObject({ code: "sync_failed" });
    expect(await failureOf({ include_bodies: true, limit: 11 })).toMatchObject({ code: "invalid_input" });
    const history = await mcp.callTool({ name: "get_post_history", arguments: { post_id: 42 } });
    expect(history.structuredContent).toMatchObject({ rows: [{ post_id: 42 }] });
  } finally { await mcp.close(); await server.close(); }
});

it("excludes body matches and excerpts in metadata-only searches", async () => {
  const { pub, client } = fixture();
  const store = new PublicationMemory(dir, pub, both);
  await store.sync({ ...page, include_bodies: true });
  expect(store.search("coffee grinders", 2).total_matches).toBe(1);
  expect(store.search("coffee grinders", 2, { metadata_only: true }).total_matches).toBe(0);
  const result = store.search("coffee precision", 2, { metadata_only: true });
  expect(result.total_matches).toBe(1);
  expect(result.rows[0].excerpt).toContain("Precision");
  expect(JSON.stringify(result)).not.toContain("grinders");
  expect(client.getPost).toHaveBeenCalledOnce();
});
