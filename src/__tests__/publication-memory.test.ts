import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SubstackClient } from "../api/client.js";
import type { SubstackPost } from "../api/types.js";
import { PublicationMemory, memoryFeatures } from "../publication-memory.js";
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
  await expect(store.sync(page)).rejects.toThrow("Publication changed");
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
    expect(a.client.getPublication).not.toHaveBeenCalled();
    expect(b.client.getPublishedPosts).toHaveBeenCalledOnce();
  } finally { await client.close(); await server.close(); }
});
