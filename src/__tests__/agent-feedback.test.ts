import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { SubstackClient } from "../api/client.js";
import { createServer } from "../server.js";
import { appendFileSync } from "node:fs";
import { registerMemory } from "../memory-tools.js";
import { CALLS_FILE, enableAgentFeedback, FEEDBACK_FILE, FeedbackLog, runFeedback } from "../agent-feedback.js";

const dirs: string[] = [];
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tempDir() { const d = mkdtempSync(join(tmpdir(), "example-feedback-")); dirs.push(d); return join(d, "feedback"); }

async function connected(feedbackDirectory?: string, extra?: (server: ReturnType<typeof createServer>) => void) {
  const pub = new SubstackClient("https://example-a.substack.com", "example-publication-a", "7");
  const log = feedbackDirectory ? new FeedbackLog(feedbackDirectory) : undefined;
  const server = createServer([{ key: "a", label: "A", client: pub }],
    log ? { beforeRegistration: s => enableAgentFeedback(s, log) } : {});
  extra?.(server);
  const client = new Client({ name: "example-feedback-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
const lines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));

describe("agent feedback is opt-in", () => {
  it("leaves the default catalog without intent or send_feedback", async () => {
    const c = await connected();
    try {
      const { tools } = await c.client.listTools();
      expect(tools.map(t => t.name)).not.toContain("send_feedback");
      expect(tools.filter(t => "intent" in ((t.inputSchema.properties ?? {}) as object))).toEqual([]);
    } finally { await c.close(); }
  });
});

describe("agent feedback when enabled", () => {
  it("adds an optional intent to every object-shaped tool and registers send_feedback", async () => {
    const c = await connected(tempDir());
    try {
      const { tools } = await c.client.listTools();
      const feedback = tools.find(t => t.name === "send_feedback")!;
      expect(feedback.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: false });
      for (const tool of tools.filter(t => t.name !== "send_feedback")) {
        expect(tool.inputSchema.properties, tool.name).toHaveProperty("intent");
        expect(tool.inputSchema.required ?? [], tool.name).not.toContain("intent");
      }
    } finally { await c.close(); }
  });

  it("strips intent before a strict handler runs and logs no arguments", async () => {
    const dir = tempDir();
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const c = await connected(dir);
    try {
      const result = await c.client.callTool({ name: "create_post_comment", arguments: {
        post_id: 42, body: "example private comment text", account_user_id: 7, intent: "reply to a reader" } });
      expect(result.isError).not.toBe(true);
      const preview = result.structuredContent as Record<string, any>;
      expect(preview.status).toBe("dry_run");
      expect(JSON.stringify(preview)).not.toContain("reply to a reader");
      expect(fetcher).not.toHaveBeenCalled();
      const [call] = lines(join(dir, CALLS_FILE));
      expect(call).toMatchObject({ tool: "create_post_comment", intent: "reply to a reader", outcome: "ok" });
      expect(JSON.stringify(call)).not.toContain("example private comment text");
      expect(Object.keys(call).sort()).toEqual(["intent", "ms", "outcome", "tool", "ts"]);
    } finally { await c.close(); }
  });

  it("never passes intent to a handler, with or without an input schema", async () => {
    const seen: unknown[] = [];
    const c = await connected(tempDir(), server => {
      server.registerTool("example_probe", { inputSchema: z.object({ value: z.number() }).strict() },
        async (args: unknown) => { seen.push(args); return { content: [{ type: "text" as const, text: "ok" }] }; });
      // Not a ZodObject, and lets unknown keys through: the wrapper cannot extend it but still strips.
      server.registerTool("example_union", { inputSchema: z.union([z.object({ value: z.number() }).passthrough(), z.object({ other: z.string() })]) },
        async (args: unknown) => { seen.push(args); return { content: [{ type: "text" as const, text: "ok" }] }; });
      server.registerTool("example_bare", {}, async (extra: unknown) => {
        seen.push(typeof extra === "object" && extra !== null && "signal" in extra ? "extra" : extra);
        return { content: [{ type: "text" as const, text: "ok" }] };
      });
    });
    try {
      await c.client.callTool({ name: "example_probe", arguments: { value: 1, intent: "check" } });
      await c.client.callTool({ name: "example_union", arguments: { value: 2, intent: "check" } });
      await c.client.callTool({ name: "example_bare", arguments: { intent: "check" } });
      expect(seen).toEqual([{ value: 1 }, { value: 2 }, "extra"]);
    } finally { await c.close(); }
  });

  it("records feedback in an owner-only local file and reads it back", async () => {
    const dir = tempDir();
    const c = await connected(dir);
    try {
      const result = await c.client.callTool({ name: "send_feedback", arguments: {
        message: "Expected <draft> preview; got a generic error. Worked around by retrying with fewer edits.",
        tool_name: "plan_draft_update", category: "confusing_output", severity: "worked_around" } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({ recorded: true });
      expect(JSON.stringify(result)).not.toContain(dir);
      const [report] = lines(join(dir, FEEDBACK_FILE));
      expect(report).toMatchObject({ tool_name: "plan_draft_update", category: "confusing_output", severity: "worked_around" });
      if (process.platform !== "win32") {
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(join(dir, FEEDBACK_FILE)).mode & 0o777).toBe(0o600);
      }
      const out: string[] = [];
      expect(await runFeedback(["list"], { out: t => out.push(t), error: () => {} }, dir)).toBe(0);
      expect(JSON.parse(out[0])).toMatchObject({ category: "confusing_output" });
      expect(await runFeedback(["list", "--limit", "0"], { out: () => {}, error: () => {} }, dir)).toBe(2);
    } finally { await c.close(); }
  });

  it("never fails a call because of its intent, and truncates what it logs", async () => {
    const dir = tempDir();
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const c = await connected(dir);
    try {
      for (const intent of ["", "   ", null, 123, { goal: "x" }, "y".repeat(5000)]) {
        const result = await c.client.callTool({ name: "create_post_comment", arguments: {
          post_id: 42, body: "example comment", account_user_id: 7, intent } });
        expect(result.isError, JSON.stringify(intent).slice(0, 20)).not.toBe(true);
      }
      const calls = lines(join(dir, CALLS_FILE));
      expect(calls.slice(0, 5).every(call => !("intent" in call))).toBe(true);
      expect(calls[5].intent).toHaveLength(200);
    } finally { await c.close(); }
  });

  it("adds intent to optional tools registered after createServer", async () => {
    const memoryDir = mkdtempSync(join(tmpdir(), "example-memory-")); dirs.push(memoryDir);
    const c = await connected(tempDir(), server => registerMemory(server,
      [{ key: "a", label: "A", client: new SubstackClient("https://example-a.substack.com", "example-publication-a", "7"), userId: "7" }],
      { archive: true, history: true }, join(memoryDir, "memory")));
    try {
      const { tools } = await c.client.listTools();
      const optional = tools.filter(t => ["sync_publication", "search_local_archive", "get_post_history", "compare_publication_history"].includes(t.name));
      expect(optional).toHaveLength(4);
      for (const tool of optional) expect(tool.inputSchema.properties, tool.name).toHaveProperty("intent");
    } finally { await c.close(); }
  });

  it("counts UTF-8 bytes and leaves a full file unchanged", () => {
    const dir = tempDir();
    const log = new FeedbackLog(dir);
    const path = join(dir, FEEDBACK_FILE);
    expect(log.append(FEEDBACK_FILE, { message: "first" })).toBe(true);
    const record = { ts: "2026-01-01T00:00:00.000Z", message: "\u754c".repeat(35) };
    const line = JSON.stringify(record) + "\n";
    const remaining = Buffer.byteLength(line) - 1;
    expect(line.length).toBeLessThan(remaining);
    const size = 5 * 1024 * 1024 - remaining;
    appendFileSync(path, " ".repeat(size - statSync(path).size));
    expect(log.append(FEEDBACK_FILE, record)).toBe(false);
    expect(statSync(path).size).toBe(size);
    expect(log.append(FEEDBACK_FILE, { message: "last" })).toBe(true);
  });

  it("skips a corrupt line instead of hiding every record", async () => {
    const dir = tempDir();
    const log = new FeedbackLog(dir);
    log.append(FEEDBACK_FILE, { message: "first" });
    appendFileSync(join(dir, FEEDBACK_FILE), "{\"truncated\n");
    log.append(FEEDBACK_FILE, { message: "second" });
    expect(log.read(FEEDBACK_FILE, 10).map((r: any) => r.message)).toEqual(["first", "second"]);
    expect(log.read(FEEDBACK_FILE, 2).map((r: any) => r.message)).toEqual(["first", "second"]);
  });

  it("rejects empty or oversized reports before writing", async () => {
    const dir = tempDir();
    const c = await connected(dir);
    try {
      for (const message of ["   ", "x".repeat(2001)]) {
        const result = await c.client.callTool({ name: "send_feedback", arguments: { message } });
        expect(result.isError).toBe(true);
      }
      expect(new FeedbackLog(dir).read(FEEDBACK_FILE, 10)).toEqual([]);
    } finally { await c.close(); }
  });
});
