import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../server.js";
import { SubstackClient } from "../api/client.js";
import { registerReaderResearch, READER_TOOL_NAMES } from "../reader-tools.js";
import { readerSession } from "../api/reader-session.js";
import { TOOL_KINDS } from "../annotations.js";

const reader = { sessionToken: "example-reader-session", userId: "7" };
const publicationOrigin = "https://example-pub.substack.com";
type Responder = (url: URL, init: RequestInit) => unknown;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function http(responder: Responder) {
  const fetcher = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const value = await responder(new URL(String(input)), init);
    return value instanceof Response ? value : new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
async function connected(options: { multi?: boolean; research?: boolean } = {}) {
  const pubs = [{ key: "a", label: "A", client: new SubstackClient(publicationOrigin, "example-publication-session", "1") },
    ...(options.multi ? [{ key: "b", label: "B", client: new SubstackClient("https://example-b.substack.com", "example-publication-b", "2") }] : [])];
  const server = createServer(pubs);
  if (options.research !== false) registerReaderResearch(server, { reader, timeoutMs: 1000 });
  const client = new Client({ name: "example-reader-research-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
function data(result: Awaited<ReturnType<Client["callTool"]>>) {
  expect(result.isError).not.toBe(true);
  const value = result.structuredContent as Record<string, any>;
  expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual(value);
  return value;
}
function failure(result: Awaited<ReturnType<Client["callTool"]>>) {
  expect(result.isError).toBe(true);
  const text = (result.content as { text: string }[])[0].text;
  return { text, body: JSON.parse(text) as Record<string, any> };
}
const pub = (id: number, extra = {}) => ({ id, name: `Example ${id}`, subdomain: `example-${id}`, custom_domain: null, ...extra });
const post = (id: number, extra = {}) => ({ id, title: `Post ${id}`, subtitle: null, canonical_url: `https://example-9.substack.com/p/post-${id}`,
  post_date: "2026-12-01T00:00:00.000Z", audience: "everyone", publication_id: 9, wordcount: 100, ...extra });
const note = (id: number, body = "Note text") => ({ entity_key: `c-${id}`, type: "comment", context: { type: "note", timestamp: "2026-12-01" },
  comment: { id, body, user_id: 84, user: { handle: "example_author" }, ancestor_path: "" } });

describe("reader research catalog", () => {
  it("is absent from the default catalog and the side-effect registry", async () => {
    const c = await connected({ research: false });
    try {
      const names = (await c.client.listTools()).tools.map(t => t.name);
      for (const name of READER_TOOL_NAMES) {
        expect(names).not.toContain(name);
        expect(Object.keys(TOOL_KINDS)).not.toContain(name);
      }
    } finally { await c.close(); }
  });

  it("registers four read-only tools with no publication selector, even with multiple publications", async () => {
    const c = await connected({ multi: true });
    try {
      const tools = (await c.client.listTools()).tools.filter(t => (READER_TOOL_NAMES as readonly string[]).includes(t.name));
      expect(tools.map(t => t.name).sort()).toEqual([...READER_TOOL_NAMES].sort());
      for (const tool of tools) {
        expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
        expect(tool.outputSchema).toBeDefined();
        expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("publication");
        expect(tool.description).toMatch(/READER account/);
      }
    } finally { await c.close(); }
  });
});

describe("reader credential routing", () => {
  it("sends only the reader cookie, only to substack.com, only GET, at the known paths", async () => {
    const seen: { url: URL; init: RequestInit }[] = [];
    http((url, init) => {
      seen.push({ url, init });
      if (url.pathname === "/api/v1/subscriptions/all/v2") return { subscriptions: [], publications: [] };
      if (url.pathname === "/api/v1/reader/posts") return { posts: [], publications: [], inboxItems: [] };
      if (url.pathname === "/api/v1/reader/feed") return { items: [], nextCursor: null };
      return { post: post(5), publication: pub(9) };
    });
    const c = await connected();
    try {
      data(await c.client.callTool({ name: "list_reader_subscriptions", arguments: { limit: 10, cursor: "example cursor" } }));
      data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 5, after: "2026-12-01T00:00:00.000Z" } }));
      data(await c.client.callTool({ name: "get_reader_notes_feed", arguments: { cursor: "example-next" } }));
      data(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 5 } }));
      expect(seen.map(({ url }) => `${url.pathname}${url.search}`)).toEqual([
        "/api/v1/subscriptions/all/v2?limit=10&cursor=example+cursor",
        "/api/v1/reader/posts?limit=5&after=2026-12-01T00%3A00%3A00.000Z",
        "/api/v1/reader/feed?tab=for-you&limit=20&cursor=example-next",
        "/api/v1/posts/by-id/5",
      ]);
      for (const { url, init } of seen) {
        expect(url.origin).toBe("https://substack.com");
        expect(init.method).toBe("GET");
        expect(init.redirect).toBe("manual");
        const headers = new Headers(init.headers);
        expect(headers.get("cookie")).toBe("substack.sid=example-reader-session;");
        expect(headers.get("cookie")).not.toContain("example-publication-session");
        expect(headers.has("authorization")).toBe(false);
      }
    } finally { await c.close(); }
  });

  it("never forwards the reader cookie to publication or anonymous public-reader requests", async () => {
    const seen: { url: URL; cookie: string | null }[] = [];
    http((url, init) => {
      seen.push({ url, cookie: new Headers(init.headers).get("cookie") });
      if (url.pathname.endsWith("/public_profile")) return { id: 7, handle: "example_reader", name: null, bio: null, photo_url: null };
      if (url.pathname === "/api/v1/reader/feed") return { items: [], nextCursor: null };
      return [];
    });
    const c = await connected();
    try {
      await c.client.callTool({ name: "get_user_profile", arguments: { handle: "example_reader" } });
      await c.client.callTool({ name: "list_drafts", arguments: {} });
      await c.client.callTool({ name: "get_reader_notes_feed", arguments: {} });
      expect(seen.some(s => s.url.pathname === "/api/v1/reader/feed")).toBe(true);
      for (const { url, cookie } of seen) {
        if (url.pathname === "/api/v1/reader/feed") continue;
        expect(cookie ?? "").not.toContain("example-reader-session");
      }
      expect(seen.find(s => s.url.pathname.endsWith("/public_profile"))!.cookie).toBeNull();
      expect(seen.find(s => s.url.origin === publicationOrigin)!.cookie).toContain("example-publication-session");
    } finally { await c.close(); }
  });

  it("restricts the shared transport to fixed /api/v1 paths and well-formed credentials", async () => {
    const fetcher = http(() => ({}));
    const session = readerSession(reader);
    for (const path of ["https://other.example/api/v1/x", "//other.example/api/v1/x", "/api/v1/../admin", "/api/v2/x", "/api/v1/x#y"]) {
      await expect(session.request(path)).rejects.toThrow("fixed /api/v1 paths");
    }
    expect(fetcher).not.toHaveBeenCalled();
    for (const sessionToken of ["example-reader\r\nX: bad", "example-a=1; example-b=2", ""]) {
      expect(() => readerSession({ sessionToken, userId: "7" })).toThrow("Invalid session token");
    }
    expect(() => readerSession({ sessionToken: "example-reader-session", userId: "0" })).toThrow("SUBSTACK_USER_ID");
  });
});

describe("list_reader_subscriptions", () => {
  it("reads subscription cards and ignores section labels", async () => {
    http(() => ({ items: [{ type: "label" }, { type: "subscription", pub: pub(4), subscription: { id: 1 } }, { type: "add_more" }] }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_subscriptions", arguments: {} }));
      expect(page).toMatchObject({ returned: 1, skipped_rows: 0, subscriptions: [{ publication: { id: 4 } }] });
    } finally { await c.close(); }
  });

  it("accepts a card identified by its matching publication", async () => {
    http(() => ({ items: [{ type: "subscription", pub: pub(4), subscription: { publication_id: 4 } }] }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_subscriptions", arguments: {} }));
      expect(page).toMatchObject({ returned: 1, skipped_rows: 0, subscriptions: [{ publication: { id: 4 } }] });
    } finally { await c.close(); }
  });
  it("joins publications, counts unmatched rows and marks local truncation", async () => {
    http(() => ({
      subscriptions: [
        { publication_id: 1, membership_state: "subscribed", created_at: "2026-01-01" },
        { publication: pub(2, { custom_domain: "www.example.org" }), membership_state: "paid" },
        { publication_id: 3 },
        { publication_id: 99 },
        { publication_id: "bad" },
      ],
      publications: [pub(1), pub(3), { id: -1 }],
      nextCursor: "example-next",
    }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_subscriptions", arguments: { limit: 2 } }));
      expect(page.subscriptions).toEqual([
        { publication: { id: 1, name: "Example 1", url: "https://example-1.substack.com" }, membership_state: "subscribed", subscribed_at: "2026-01-01" },
        { publication: { id: 2, name: "Example 2", url: "https://www.example.org" }, membership_state: "paid", subscribed_at: null },
      ]);
      expect(page).toMatchObject({ limit: 2, returned: 2, truncated: true, omitted_rows: 1, skipped_rows: 2, next_cursor: "example-next", has_more: true });
    } finally { await c.close(); }
  });

  it("reports unknown continuation when upstream omits it, and fails closed on an unexpected shape", async () => {
    http(url => url.searchParams.get("limit") === "1" ? { publications: [pub(4)] } : { subscriptions: [{ publication_id: 4 }], publications: [pub(4)] });
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_subscriptions", arguments: {} }));
      expect(page).toMatchObject({ returned: 1, truncated: false, next_cursor: null, has_more: null,
        subscriptions: [{ publication: { id: 4 }, membership_state: null, subscribed_at: null }] });
      expect(failure(await c.client.callTool({ name: "list_reader_subscriptions", arguments: { limit: 1 } })).body.code).toBe("invalid_upstream_response");
    } finally { await c.close(); }
  });
});

describe("list_reader_inbox", () => {
  it("projects read, saved and archived state without bodies", async () => {
    http(() => ({
      posts: [post(1, { body_html: "<p>Example private body</p>" }), post(2), post(3, { publication_id: 8 })],
      publications: [pub(9)],
      inboxItems: [
        { post_id: 1, publication_id: 9, content_date: "2026-12-03", seen_at: "2026-12-04", saved_at: null, archived_at: null },
        { post_id: 2, content_date: "2026-12-02", seen_at: null, saved_at: "2026-12-02" },
        { post_id: 3, content_date: "2026-12-01" },
        { post_id: 0 },
      ],
    }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 20 } }));
      expect(JSON.stringify(page)).not.toContain("Example private body");
      expect(page.items[0]).toEqual({ post_id: 1, title: "Post 1", subtitle: null, url: "https://example-9.substack.com/p/post-1",
        post_date: "2026-12-01T00:00:00.000Z", audience: "everyone", publication: { id: 9, name: "Example 9", url: "https://example-9.substack.com" },
        inbox_date: "2026-12-03", read_progress: null, read: true, saved: false, archived: false, read_at: "2026-12-04", saved_at: null });
      expect(page.items[1]).toMatchObject({ read: false, saved: true, archived: null, saved_at: "2026-12-02" });
      expect(page.items[2]).toMatchObject({ read: null, saved: null, archived: null, publication: null });
      expect(page).toMatchObject({ returned: 3, skipped_rows: 1, truncated: false, next_after: null, continuation: "none", has_more: null });
    } finally { await c.close(); }
  });

  it("derives an unverified continuation from the last returned row of a full page", async () => {
    http(() => ({ posts: [post(1), post(2), post(3)], inboxItems: [
      { post_id: 1, content_date: "2026-12-03" }, { post_id: 2, content_date: "2026-12-02" }, { post_id: 3, content_date: "2026-12-01" }] }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 2 } }));
      expect(page).toMatchObject({ returned: 2, truncated: true, omitted_rows: 1, next_after: "2026-12-02",
        continuation: "last_item_date_unverified", has_more: null });
    } finally { await c.close(); }
  });

  it("keeps posts omitted from inbox metadata and accounts for malformed entries", async () => {
    http(() => ({ posts: [post(1), post(2)], inboxItems: [{ post_id: 1 }, { post_id: 0 }] }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: {} }));
      expect(page).toMatchObject({ returned: 2, skipped_rows: 1 });
      expect(page.items[1]).toMatchObject({ post_id: 2, saved: null });
    } finally { await c.close(); }
  });

  it("prefers explicit post state over older timestamps", async () => {
    http(() => ({ posts: [post(1, { is_saved: false, is_viewed: false })],
      inboxItems: [{ post_id: 1, seen_at: "2026-12-01", saved_at: "2026-12-01" }] }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: {} }));
      expect(page.items[0]).toMatchObject({ saved: false, read: false, saved_at: null, read_at: null });
      expect(page.has_more).toBeNull();
    } finally { await c.close(); }
  });
  it("never substitutes the publication date for an inbox cursor", async () => {
    http(() => ({ posts: [post(1, { post_date: "2026-12-01" })], more: true }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 1 } }));
      expect(page).toMatchObject({ next_after: null, has_more: true, continuation: "none", items: [{ inbox_date: null }] });
    } finally { await c.close(); }
  });
  it("preserves post order without guessing a cursor across partial metadata", async () => {
    http(() => ({ posts: [post(1), post(2), post(3)], inboxItems: [{ post_id: 2 }] }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 2 } }));
      expect(page).toMatchObject({ items: [{ post_id: 1 }, { post_id: 2 }], truncated: true, next_after: null });
    } finally { await c.close(); }
  });
  it.each([[{ post_id: 1 }, { post_id: 1 }], [{ post_id: 1, publication_id: 8 }]].map(inboxItems => ({ inboxItems })))("rejects inconsistent metadata %j", async ({ inboxItems }) => {
    http(() => ({ posts: [post(1, { publication_id: 9 })], inboxItems }));
    const c = await connected();
    try {
      expect(failure(await c.client.callTool({ name: "list_reader_inbox", arguments: {} })).body.code).toBe("invalid_upstream_response");
    } finally { await c.close(); }
  });
  it("retains explicit pagination even when local rows are omitted or skipped", async () => {
    http(() => ({ posts: [post(1), post(2)], inboxItems: [{ post_id: 99 }],
      nextCursor: "example-next", more: true }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 1 } }));
      expect(page).toMatchObject({ next_after: "example-next", has_more: true, skipped_rows: 1, omitted_rows: 1 });
    } finally { await c.close(); }
  });
  it("prefers the upstream cursor when more rows are available", async () => {
    http(() => ({ posts: [post(1)], nextCursor: "example-after", more: true }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: {} }));
      expect(page).toMatchObject({ next_after: "example-after", continuation: "upstream_cursor", has_more: true });
    } finally { await c.close(); }
  });
  it("honors more false even with an upstream cursor", async () => {
    http(() => ({ posts: [post(1)], nextCursor: "example-after", more: false }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 1 } }));
      expect(page).toMatchObject({ next_after: null, continuation: "none", has_more: false });
      expect(page.items[0]).toMatchObject({ post_id: 1, read: null, saved: null });
    } finally { await c.close(); }
  });
});

describe("get_reader_notes_feed", () => {
  it("honors a terminal feed page even when it carries a cursor", async () => {
    http(() => ({ items: [], more: false, nextCursor: "example-terminal" }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "get_reader_notes_feed", arguments: {} }));
      expect(page).toMatchObject({ next_cursor: null, has_more: false });
    } finally { await c.close(); }
  });
  it("reuses the feed projection, caps Note bodies and counts skipped items", async () => {
    http(() => ({ items: [note(1, "x".repeat(5000)), { entity_key: "broken" }, note(2), note(3)], nextCursor: "example-next" }));
    const c = await connected();
    try {
      const page = data(await c.client.callTool({ name: "get_reader_notes_feed", arguments: { limit: 2 } }));
      expect(page).toMatchObject({ tab: "for-you", returned: 2, truncated: true, omitted_rows: 1, skipped_rows: 1, next_cursor: "example-next", has_more: true });
      expect(page.items[0].note).toMatchObject({ id: 1, body_truncated: true, author_handle: "example_author", is_reply: false });
      expect(page.items[0].note.body_text).toHaveLength(4000);
      expect(page.items[1]).toMatchObject({ kind: "note", note: { id: 2, body_text: "Note text", body_truncated: false } });
    } finally { await c.close(); }
  });

  it("rejects control characters in cursors before any request", async () => {
    const fetcher = http(() => ({ items: [] }));
    const c = await connected();
    try {
      expect((await c.client.callTool({ name: "get_reader_notes_feed", arguments: { cursor: "example\u0000" } })).isError).toBe(true);
      expect((await c.client.callTool({ name: "list_reader_inbox", arguments: { limit: 51 } })).isError).toBe(true);
      expect(fetcher).not.toHaveBeenCalled();
    } finally { await c.close(); }
  });
});

describe("get_reader_post", () => {
  it("returns metadata only by default", async () => {
    http(() => ({ post: post(5, { body_html: "<p>Example body</p>" }), publication: pub(9) }));
    const c = await connected();
    try {
      const result = data(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 5 } }));
      expect(result).toMatchObject({ id: 5, title: "Post 5", body_text: null, body_truncated: false, body_status: "not_requested",
        publication: { id: 9, url: "https://example-9.substack.com" } });
      expect(JSON.stringify(result)).not.toContain("Example body");
    } finally { await c.close(); }
  });

  it("returns bounded plain text and labels non-public bodies as served", async () => {
    const body = `<p>Example ${"word ".repeat(400)}</p><script>example()</script>`;
    http(url => url.pathname.endsWith("/6")
      ? { post: post(6, { audience: "only_paid", body_html: "<p>Example preview</p>" }), publication: pub(9) }
      : url.pathname.endsWith("/7") ? { post: post(7, { body_html: null }) }
      : { post: post(5, { body_html: body }), publication: pub(9) });
    const c = await connected();
    try {
      const full = data(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 5, include_body: true, max_body_chars: 500 } }));
      expect(full).toMatchObject({ body_status: "public", body_truncated: true });
      expect(full.body_text).toHaveLength(500);
      expect(full.body_text).not.toMatch(/<p>|example\(\)/);
      const paid = data(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 6, include_body: true } }));
      expect(paid).toMatchObject({ body_status: "restricted_as_served", body_text: "Example preview", body_truncated: false });
      const empty = data(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 7, include_body: true } }));
      expect(empty).toMatchObject({ body_status: "absent", body_text: null, publication: null });
    } finally { await c.close(); }
  });

  it("fails closed on identity mismatch and maps 404 to not_found", async () => {
    http(url => url.pathname.endsWith("/5") ? { post: post(6), publication: pub(9) }
      : url.pathname.endsWith("/8") ? { post: post(8, { publication_id: 9 }), publication: pub(10) }
      : new Response(JSON.stringify({ error: "example upstream detail" }), { status: 404, headers: { "content-type": "application/json" } }));
    const c = await connected();
    try {
      expect(failure(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 5 } })).body.code).toBe("invalid_upstream_response");
      expect(failure(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 8 } })).body.code).toBe("invalid_upstream_response");
      const missing = failure(await c.client.callTool({ name: "get_reader_post", arguments: { post_id: 9 } }));
      expect(missing.body).toMatchObject({ code: "not_found", status: 404 });
      expect(missing.text).not.toContain("example upstream detail");
    } finally { await c.close(); }
  });
});

describe("reader failures", () => {
  it.each([
    [401, "authentication"], [403, "authentication"], [429, "rate_limited"], [500, "upstream_error"],
  ])("maps HTTP %i to %s with static, credential-free text", async (status, code) => {
    http(() => new Response("private-upstream-body example-reader-session", { status,
      headers: { "content-type": "text/plain", "Retry-After": "60" } }));
    const c = await connected();
    try {
      const { body, text } = failure(await c.client.callTool({ name: "list_reader_inbox", arguments: {} }));
      expect(body).toMatchObject({ code, status });
      if (code === "rate_limited") expect(body.retry_after).toBe("60");
      expect(body.message).toMatch(/No writes were attempted/);
      expect(text).not.toMatch(/private-upstream-body|example-reader-session|substack\.com\/api/);
    } finally { await c.close(); }
  });

  it("says a blocked read was blocked instead of blaming the reader session", async () => {
    http(() => new Response("error code: 1010 private-upstream-body", { status: 403, headers: { "content-type": "text/plain" } }));
    const c = await connected();
    try {
      const { body, text } = failure(await c.client.callTool({ name: "list_reader_inbox", arguments: {} }));
      expect(body).toMatchObject({ code: "authentication", status: 403, auth_reason: "forbidden_non_json", edge_signal: "cloudflare_1010" });
      expect(body.message).toContain("the reader session is probably fine");
      expect(text).not.toContain("private-upstream-body");
    } finally { await c.close(); }
  });

  it("rejects redirects so the reader cookie cannot follow them", async () => {
    const fetcher = http(() => new Response(null, { status: 302, headers: { Location: "https://other.example/steal" } }));
    const c = await connected();
    try {
      expect(failure(await c.client.callTool({ name: "get_reader_notes_feed", arguments: {} })).body.code).toBe("redirect_rejected");
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { await c.close(); }
  });

  it("fails closed on oversized responses without partial results", async () => {
    http(() => ({ items: [], pad: "x".repeat(2_100_000) }));
    const c = await connected();
    try {
      expect(failure(await c.client.callTool({ name: "get_reader_notes_feed", arguments: {} })).body.code).toBe("response_too_large");
    } finally { await c.close(); }
  });
});
