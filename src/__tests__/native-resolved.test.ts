import { afterEach, describe, expect, it, vi } from "vitest";
import { applyDraftUpdate, planDraftUpdate, type DraftChangesInput } from "../api/draft-changes.js";
import { mentionInserts } from "../api/native-mentions.js";
import { nativeResolver, postEmbedFrom } from "../api/native-resolved.js";
import { PublicReader } from "../api/public-reader.js";
import type { DraftUpdatePayload } from "../api/types.js";

// Synthetic public data in the shape Substack's public endpoints return.
const url = "https://example.substack.com/p/example-post";
const nodeId = "11111111-1111-4111-8111-111111111111";
const uuid = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const post = {
  id: 501, title: "Example post", type: "newsletter", slug: "example-post", canonical_url: url, publication_id: 7, post_date: "2026-01-02T03:04:05.678Z",
  cover_image: "https://substack-post-media.s3.amazonaws.com/public/images/example.png", section_name: "Guides", video_upload_id: null,
  truncated_body_text: "Opening words", description: "A description", reaction_count: 3, comment_count: 2, audience: "everyone", body_html: "<p>private-body</p>",
  publishedBylines: [{ id: 9, name: "Example Author", handle: "example", bio: "Writes examples", photo_url: null, is_guest: false, bestseller_tier: null,
    publicationUsers: [{ publication_id: 6, publication: { id: 6, name: "Other", logo_url: null } }, { publication_id: 7, publication: { id: 7, name: "Example Letter", subdomain: "example", custom_domain: "letter.example.org", logo_url: "https://substackcdn.com/logo.png" } }] }],
};
const embedAttrs = {
  nodeId, caption: "Opening words", cta: null, showBylines: true, showDescription: true, showImage: true, size: "sm", isEditorNode: true, title: "Example post",
  publishedBylines: [{ id: 9, name: "Example Author", bio: "Writes examples", photo_url: null, is_guest: false, bestseller_tier: null }],
  post_date: "2026-01-02T03:04:05.678Z", cover_image: "https://substack-post-media.s3.amazonaws.com/public/images/example.png", cover_image_alt: null,
  canonical_url: url, section_name: "Guides", video_upload_id: null, id: 501, type: "newsletter", reaction_count: 3, comment_count: 2,
  publication_id: 7, publication_name: "Example Letter", publication_logo_url: "https://substackcdn.com/logo.png",
  belowTheFold: false, youtube_url: null, show_links: null, feed_url: null,
};
const profile = { id: 77, name: "Jane Example", handle: "janeexample", bio: null, photo_url: "https://substackcdn.com/jane.png" };
const mentionAttrs = { name: "Jane Example", id: 77, type: "user", url: null, photo_url: "https://substackcdn.com/jane.png", uuid };

const text = '{"type":"text","text":"Thanks to @jane and @joe \\ud83d\\udc4b"}';
const linked = '{"type":"text","marks":[{"type":"link","attrs":{"href":"https://example.com"}}],"text":"see @linked"}';
const body = `{"type":"doc","content":[{"type":"paragraph","content":[${text},${linked}]}, {"type":"paywall"},{"type":"opaque","attrs":{"big":9999999999999999999}},{"type":"code_block","content":[{"type":"text","text":"@code"}]}]}`;

function draft(draft_body = body) {
  let state: Record<string, unknown> = { id: 42, publication_id: 7, is_published: false, draft_title: "Draft", draft_subtitle: null, draft_body, audience: "everyone" };
  return {
    origin: "https://example.substack.com",
    getPublication: vi.fn(async () => ({ data: { id: 7 } })),
    getDraft: vi.fn(async (): Promise<unknown> => structuredClone(state)),
    writeDraft: vi.fn(async (_id: number, changes: DraftUpdatePayload): Promise<unknown> => { state = { ...state, ...changes }; return structuredClone(state); }),
  };
}
function publicServer(overrides: { post?: unknown; profile?: unknown; status?: number } = {}) {
  const fetcher = vi.fn(async (input: string | URL, _init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const value = path.startsWith("/api/v1/posts/") ? overrides.post ?? post : overrides.profile ?? profile;
    return new Response(JSON.stringify(value), { status: overrides.status ?? 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
const resolver = () => nativeResolver(new PublicReader({ allowedOrigins: ["https://example.substack.com"], userAgent: "example-agent", timeoutMs: 1000 }));
const embedChange: DraftChangesInput = { draft_id: 42, insert_blocks: [{ index: 1, block: { type: "post", url } }, { index: 4, block: { type: "youtube", video_id: "exampleVid1" } }] };
const mentionChange: DraftChangesInput = { draft_id: 42, insert_mentions: [{ find: "@jane", handle: "JaneExample" }] };
afterEach(() => { vi.unstubAllGlobals(); });

describe("post embeds", () => {
  it("copies public card data into the exact node", () => {
    expect(postEmbedFrom(post, url, nodeId)).toEqual({ type: "digestPostEmbed", attrs: embedAttrs });
    expect(Object.keys(postEmbedFrom(post, url).attrs)).toEqual(Object.keys(embedAttrs));
  });
  it("falls back to the description, then an empty caption, and shortens long text", () => {
    const caption = (changes: object) => postEmbedFrom({ ...post, ...changes }, url).attrs.caption;
    expect(caption({ truncated_body_text: null })).toBe("A description");
    expect(caption({ truncated_body_text: null, description: null })).toBe("");
    expect(caption({ truncated_body_text: "\u{1f44b}".repeat(1200) })).toBe("\u{1f44b}".repeat(1000));
  });
  it.each([
    { canonical_url: "https://example.substack.com/p/another" }, { type: "thread" }, { type: "restack" }, { title: null }, { id: "501" }, { publication_id: 8 },
    { publishedBylines: [] }, { cover_image: "javascript:alert(1)" }, { cover_image: "http://example.com/a.png" }, { post_date: "yesterday" }, { video_upload_id: "not-a-uuid" },
    { audience: "only_paid" }, { audience: undefined }, { reaction_count: undefined }, { comment_count: null }, { publishedBylines: [{ ...post.publishedBylines[0], is_guest: undefined }] },
    { canonical_url: "https://other.substack.com/p/example-post" }, { canonical_url: "https://other.example.org/p/example-post" },
  ])("refuses missing or unfamiliar data %j", changes => {
    expect(() => postEmbedFrom({ ...post, ...changes }, url)).toThrow();
  });
  it("accepts another address of the same publication only", () => {
    const custom = { ...post, canonical_url: "https://letter.example.org/p/example-post" };
    expect(postEmbedFrom(custom, url).attrs.canonical_url).toBe("https://letter.example.org/p/example-post");
    expect(() => postEmbedFrom(custom, "https://other.substack.com/p/example-post")).toThrow();
  });
  it("plans, applies the reviewed snapshot without a second lookup, and sends no credentials", async () => {
    const fetcher = publicServer(), client = draft();
    const plan = await planDraftUpdate(client, embedChange, "example", resolver());
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toBe("https://example.substack.com/api/v1/posts/example-post");
    const sent = fetcher.mock.calls[0][1]!;
    expect(sent.credentials).toBe("omit");
    expect([...new Headers(sent.headers).keys()].sort()).toEqual(["accept", "user-agent"]);
    const node = { type: "digestPostEmbed", attrs: { ...embedAttrs, nodeId: uuid } };
    expect(plan.receipt.resolved_nodes).toEqual([node]);
    expect(plan.block_insert_previews![0]).toMatchObject({ index: 1, node, paywall: "before_paywall" });
    expect(JSON.stringify(plan)).not.toContain("private-body");
    const result = await applyDraftUpdate(client, { ...embedChange, receipt: plan.receipt } as never, "example");
    expect(result).toMatchObject({ status: "verified", write_attempts: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const embed = JSON.stringify(plan.receipt.resolved_nodes![0]);
    expect(client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: body
      .replace(', {"type":"paywall"}', `, ${embed},{"type":"paywall"}`).replace(/\]\}$/, ',{"type":"youtube2","attrs":{"videoId":"exampleVid1"}}]}') });
  });
  it("rejects a receipt whose looked-up node was altered, removed or belongs to another post", async () => {
    publicServer();
    const client = draft();
    const { receipt } = await planDraftUpdate(client, embedChange, "example", resolver());
    const [node] = receipt.resolved_nodes as [{ type: "digestPostEmbed"; attrs: typeof embedAttrs }];
    const attempt = (resolved_nodes: unknown) => applyDraftUpdate(client, { ...embedChange, receipt: { ...receipt, resolved_nodes } } as never, "example");
    await expect(attempt([{ ...node, attrs: { ...node.attrs, title: "Changed" } }])).rejects.toMatchObject({ code: "payload_changed" });
    await expect(attempt([{ ...node, attrs: { ...node.attrs, canonical_url: "https://example.substack.com/p/another" } }])).rejects.toMatchObject({ code: "invalid_receipt" });
    await expect(attempt([{ ...node, attrs: { ...node.attrs, extra: 1 } }])).rejects.toMatchObject({ code: "invalid_receipt" });
    await expect(attempt(undefined)).rejects.toMatchObject({ code: "invalid_receipt" });
    await expect(attempt([node, node])).rejects.toMatchObject({ code: "invalid_receipt" });
    await expect(applyDraftUpdate(client, { draft_id: 42, title: "New", receipt } as never, "example")).rejects.toMatchObject({ code: "invalid_receipt" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("names the input that failed to resolve and writes nothing", async () => {
    const client = draft();
    publicServer({ status: 404 });
    await expect(planDraftUpdate(client, embedChange, "example", resolver())).rejects.toMatchObject({ code: "lookup_failed", invalid_fields: ["/insert_blocks/0/block/url"] });
    const fetcher = publicServer();
    const elsewhere: DraftChangesInput = { draft_id: 42, insert_blocks: [{ index: 0, block: { type: "post", url: "https://blog.example.org/p/example-post" } }] };
    await expect(planDraftUpdate(client, elsewhere, "example", resolver())).rejects.toMatchObject({ code: "lookup_host_not_allowed", invalid_fields: ["/insert_blocks/0/block/url"] });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(planDraftUpdate(client, embedChange, "example")).rejects.toMatchObject({ code: "lookup_failed" });
    const five = { draft_id: 42, insert_blocks: Array.from({ length: 5 }, () => ({ index: 0, block: { type: "post" as const, url } })) };
    await expect(planDraftUpdate(client, five, "example", resolver())).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
});

describe("mentions", () => {
  it("replaces unique plain text, keeps every other byte and applies the reviewed profile", async () => {
    const fetcher = publicServer(), client = draft();
    const change: DraftChangesInput = { draft_id: 42, insert_mentions: [{ find: "@joe", handle: "janeexample" }, { find: "@jane", handle: "JaneExample" }] };
    const plan = await planDraftUpdate(client, change, "example", resolver());
    const node = { type: "substack_mentions", attrs: mentionAttrs };
    expect(plan.receipt.resolved_nodes).toEqual([node, node]);
    expect(plan.mention_previews![1]).toEqual({ path: [0, 0], left_context: "Thanks to ", find: "@jane", handle: "JaneExample", node, right_context: " and @joe \u{1f44b}" });
    const result = await applyDraftUpdate(client, { ...change, receipt: plan.receipt } as never, "example");
    expect(result.status).toBe("verified");
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [joe, jane] = plan.receipt.resolved_nodes!.map(value => JSON.stringify(value));
    expect(client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: body.replace(text,
      `{"type":"text","text":"Thanks to "},${jane},{"type":"text","text":" and "},${joe},{"type":"text","text":" \\ud83d\\udc4b"}`) });
  });
  it("replaces a whole text node and several runs in one paragraph", async () => {
    publicServer();
    const source = '{"type":"doc","content":[{"type":"paragraph","content":[{"text":"@a1", "type":"text"},{"type":"hard_break"},{"type":"text","text":"@b2 end"}]}]}';
    const plan = await planDraftUpdate(draft(source), { draft_id: 42, insert_mentions: [{ find: "@a1", handle: "janeexample" }, { find: "@b2", handle: "janeexample" }] }, "example", resolver());
    const client = draft(source);
    await applyDraftUpdate(client, { draft_id: 42, insert_mentions: [{ find: "@a1", handle: "janeexample" }, { find: "@b2", handle: "janeexample" }], receipt: plan.receipt }, "example");
    const [a, b] = plan.receipt.resolved_nodes!.map(value => JSON.stringify(value));
    expect(client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: `{"type":"doc","content":[{"type":"paragraph","content":[${a},{"type":"hard_break"},${b},{"type":"text","text":" end"}]}]}` });
  });
  it.each(["@linked", "@code", "@missing", "a"])("refuses formatted, unsupported, missing or repeated text %s", async find => {
    publicServer();
    const client = draft();
    await expect(planDraftUpdate(client, { draft_id: 42, insert_mentions: [{ find, handle: "janeexample" }] }, "example", resolver())).rejects.toMatchObject({ code: "unsafe_mention" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("keeps escapes, spacing and key order when it splits a text node", async () => {
    publicServer();
    const escaped = String.raw`\u0041\"\\\/\n `;
    const source = `{"type":"doc","content":[{"type":"paragraph","content":[{ "text" : "${escaped}@jane${escaped}", "type":"text" }]}]}`;
    const client = draft(source), { receipt } = await planDraftUpdate(client, mentionChange, "example", resolver());
    await applyDraftUpdate(client, { ...mentionChange, receipt } as never, "example");
    const part = `{ "text" : "${escaped}", "type":"text" }`;
    expect(client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: `{"type":"doc","content":[{"type":"paragraph","content":[${part},${JSON.stringify(receipt.resolved_nodes![0])},${part}]}]}` });
  });
  it("is not confused by the same string in keys, attributes or inserted nodes", async () => {
    publicServer();
    const paragraph = (value: string) => `{"type":"paragraph","content":[{"type":"text","text":"${value}"}]}`;
    const source = `{"type":"doc","content":[{"type":"opaque","attrs":{"label":"Jane Example"}},${paragraph("Jane Example")},${paragraph("content")}]}`;
    const change = { draft_id: 42, insert_mentions: [{ find: "Jane Example", handle: "janeexample" }, { find: "content", handle: "janeexample" }] };
    const client = draft(source), { receipt } = await planDraftUpdate(client, change, "example", resolver());
    await applyDraftUpdate(client, { ...change, receipt }, "example");
    const [a, b] = receipt.resolved_nodes!.map(value => JSON.stringify(value));
    expect(client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: `{"type":"doc","content":[{"type":"opaque","attrs":{"label":"Jane Example"}},{"type":"paragraph","content":[${a}]},{"type":"paragraph","content":[${b}]}]}` });
  });
  it.each([
    ["repeated across formatting", '{"type":"text","text":"@jane"},{"type":"hard_break"},{"type":"text","text":"@ja"},{"type":"text","marks":[{"type":"strong"}],"text":"ne"}'],
    ["only split by formatting", '{"type":"text","text":"@ja"},{"type":"text","marks":[{"type":"strong"}],"text":"ne"}'],
    ["repeated in one run", '{"type":"text","text":"@jane@jane"}'],
  ])("refuses visible text that is %s", async (_name, content) => {
    publicServer();
    const source = `{"type":"doc","content":[{"type":"paragraph","content":[${content}]}]}`;
    await expect(planDraftUpdate(draft(source), mentionChange, "example", resolver())).rejects.toMatchObject({ code: "unsafe_mention" });
  });
  it("does not join text across a line break", async () => {
    publicServer();
    const source = '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"@jane"},{"type":"hard_break"},{"type":"text","text":"@ja"},{"type":"hard_break"},{"type":"text","text":"ne"}]}]}';
    expect((await planDraftUpdate(draft(source), mentionChange, "example", resolver())).receipt.resolved_nodes).toHaveLength(1);
  });
  it("refuses overlap", async () => {
    publicServer();
    const overlap = [{ find: "@jane", handle: "janeexample" }, { find: "jane and", handle: "janeexample" }];
    await expect(planDraftUpdate(draft(), { draft_id: 42, insert_mentions: overlap }, "example", resolver())).rejects.toMatchObject({ code: "unsafe_mention" });
  });
  it.each(['"extra":1', '"marks":[{"type":"strong"}]', '"marks":[]'])("refuses a text node that carries more than text: %s", async extra => {
    publicServer();
    const source = `{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"@jane",${extra}}]}]}`;
    await expect(planDraftUpdate(draft(source), mentionChange, "example", resolver())).rejects.toMatchObject({ code: "unsafe_mention" });
  });
  it.each([{ handle: "someoneelse" }, { name: null }, { name: "Two\nlines" }, { photo_url: "http://example.com/a.png" }])("refuses a profile that does not match or lacks data %j", async changes => {
    publicServer({ profile: { ...profile, ...changes } });
    await expect(planDraftUpdate(draft(), mentionChange, "example", resolver())).rejects.toMatchObject({ code: "lookup_failed", invalid_fields: ["/insert_mentions/0/handle"] });
  });
  it("binds the person: a changed ID or handle needs a new plan", async () => {
    publicServer();
    const client = draft();
    const { receipt } = await planDraftUpdate(client, mentionChange, "example", resolver());
    const [node] = receipt.resolved_nodes as [{ type: "substack_mentions"; attrs: object }];
    const other = { ...receipt, resolved_nodes: [{ ...node, attrs: { ...node.attrs, id: 78 } }] };
    await expect(applyDraftUpdate(client, { ...mentionChange, receipt: other } as never, "example")).rejects.toMatchObject({ code: "payload_changed" });
    await expect(applyDraftUpdate(client, { draft_id: 42, insert_mentions: [{ find: "@jane", handle: "other" }], receipt }, "example")).rejects.toMatchObject({ code: "payload_changed" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([{ body: "x" }, { text_edits: [{ find: "a", replace: "b" }] }, { insert_blocks: [{ index: 0, block: { type: "youtube", video_id: "exampleVid1" } }] }, { allow_unsupported: true }])("is the only body change in a plan (%#)", async extra => {
    const fetcher = publicServer(), client = draft();
    await expect(planDraftUpdate(client, { ...mentionChange, ...extra } as never, "example", resolver())).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.getDraft).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([[[]], [[{ find: "@jane", handle: "@jane" }]], [[{ find: "", handle: "jane" }]], [[{ find: "@jane", handle: "jane", id: 5 }]], [Array.from({ length: 9 }, () => ({ find: "@jane", handle: "jane" }))]])("rejects malformed input (%#)", value => {
    expect(mentionInserts.safeParse(value).success).toBe(false);
  });
});
