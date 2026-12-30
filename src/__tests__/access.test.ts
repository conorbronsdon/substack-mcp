import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCESS_LEVELS, resolveAccessLevel, toolAllowed, type AccessLevel } from "../access.js";
import { enableAgentFeedback, FeedbackLog } from "../agent-feedback.js";
import { TOOL_KINDS } from "../annotations.js";
import { SubstackClient } from "../api/client.js";
import { registerReaderResearch } from "../reader-tools.js";
import { createServer } from "../server.js";

afterEach(() => vi.unstubAllGlobals());

const PUBLIC_OR_AUDIENCE = ["create_note", "create_note_with_link", "create_post_comment", "restack", "add_free_subscriber"];
const DRAFTS = ["create_draft", "update_draft", "update_draft_tags", "upload_image"];
const READS = Object.keys(TOOL_KINDS).filter(name => ![...PUBLIC_OR_AUDIENCE, ...DRAFTS].includes(name));
const EXPECTED: Record<AccessLevel, string[]> = { read: READS, drafts: [...READS, ...DRAFTS], full: Object.keys(TOOL_KINDS) };

async function connect(access: AccessLevel | undefined, extra: Partial<Parameters<typeof createServer>[1]> = {}, after?: (server: ReturnType<typeof createServer>) => void) {
  const fetchMock = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchMock);
  const server = createServer([{ key: "a", label: "A", client: new SubstackClient("https://example.substack.com", "example-token", "1") }], { access, ...extra });
  after?.(server);
  const client = new Client({ name: "example-access-test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(near), server.connect(far)]);
  return { client, fetchMock, names: async () => (await client.listTools()).tools.map(tool => tool.name).sort(), close: async () => { await client.close(); await server.close(); } };
}

describe("SUBSTACK_ACCESS", () => {
  it("defaults to full and rejects anything unrecognized, including blank", () => {
    expect(resolveAccessLevel(undefined)).toBe("full");
    for (const level of ACCESS_LEVELS) expect(resolveAccessLevel(level)).toBe(level);
    for (const bad of ["", " ", "READ", "readonly", "draft", "0", "constructor"]) expect(() => resolveAccessLevel(bad), bad).toThrow("SUBSTACK_ACCESS must be one of");
  });

  it.each(ACCESS_LEVELS)("registers exactly the expected tools at %s", async level => {
    const c = await connect(level);
    try { expect(await c.names()).toEqual([...EXPECTED[level]].sort()); } finally { await c.close(); }
  });

  it("keeps the full catalog when no level is passed", async () => {
    const c = await connect(undefined);
    try { expect(await c.names()).toEqual([...EXPECTED.full].sort()); } finally { await c.close(); }
  });

  it.each([["read", "create_draft"], ["read", "create_note"], ["drafts", "create_note"], ["drafts", "add_free_subscriber"]] as const)("at %s, calling %s fails without a request", async (level, name) => {
    const c = await connect(level);
    try {
      const outcome = await c.client.callTool({ name, arguments: { title: "Example", body: "Example", email: "reader@example.com", consent_confirmed: true } }).catch(error => ({ isError: true, error }));
      expect(outcome.isError).toBe(true);
      expect(c.fetchMock).not.toHaveBeenCalled();
    } finally { await c.close(); }
  });

  it("still limits tools when agent feedback wraps registration, and keeps opt-in reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "example-access-"));
    const c = await connect("read", { beforeRegistration: server => enableAgentFeedback(server, new FeedbackLog(join(dir, "feedback"))) },
      server => registerReaderResearch(server, { reader: { sessionToken: "example-reader", userId: "2" } }));
    try {
      expect(await c.names()).toEqual([...READS, "send_feedback", "get_reader_notes_feed", "get_reader_post", "list_reader_inbox", "list_reader_subscriptions"].sort());
    } finally { await c.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("limits a tool registered after createServer until it is classified", async () => {
    const add = (server: ReturnType<typeof createServer>) => { server.registerTool("example_new_write", { annotations: { readOnlyHint: false } }, async () => ({ content: [] })); };
    const limited = await connect("drafts", {}, add);
    try { expect(await limited.names()).not.toContain("example_new_write"); } finally { await limited.close(); }
    const full = await connect("full", {}, add);
    try { expect(await full.names()).toContain("example_new_write"); } finally { await full.close(); }
    expect(toolAllowed("read", "example_unannotated")).toBe(false);
  });

  it("offers only prompts whose tools exist at read access", async () => {
    const c = await connect("read");
    try {
      expect((await c.client.listPrompts()).prompts.map(prompt => prompt.name).sort()).toEqual(["plan_notes", "review_draft", "what_worked"]);
      const review = JSON.stringify(await c.client.getPrompt({ name: "review_draft", arguments: { draft_id: "42" } }));
      expect(review).not.toContain("update_draft");
      expect(review).toContain("read access only");
    } finally { await c.close(); }
  });
});
