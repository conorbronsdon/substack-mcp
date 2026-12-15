import { chmod, mkdir, rename, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SubstackClient } from "../api/client.js";
import { createServer, type PublicationConfig } from "../server.js";
import { CALLS_FILE, enableAgentFeedback, FeedbackLog } from "../agent-feedback.js";
import { SUBSCRIBER_EXPORT_FLAG, SUBSCRIBER_EXPORT_TOOL_FLAG, type ExportDeps } from "../api/subscriber-export.js";
import { EXPORT_TOOL_NAME, exportToolAnnotations, registerSubscriberExport } from "../subscriber-export-tool.js";
import recorded from "./fixtures/subscriber-export-pages.json" with { type: "json" };

type Page = { count: number; subscribers: Record<string, unknown>[] };
const all = Object.values(recorded.pages as Record<string, Page>).flatMap(page => page.subscribers);
const emails = all.map(row => String(row.user_email_address));
const enabled = { [SUBSCRIBER_EXPORT_FLAG]: "1", [SUBSCRIBER_EXPORT_TOOL_FLAG]: "1" };
const deps = (): ExportDeps => ({ sleep: async () => {}, now: () => Date.parse("2026-10-14T00:00:00Z"), pageSize: recorded.page_size });
const purpose = "Migrate the list to a self-hosted provider";
const directories: string[] = [];
const scratch = async () => { const path = await mkdtemp(join(tmpdir(), "substack-subscriber-export-tool-")); directories.push(path); return path; };

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

function replay(override: (call: number, url: string) => Response | Promise<Response | undefined> | undefined = () => undefined) {
  let call = 0;
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const { offset, limit } = JSON.parse(String(init!.body)) as { offset: number; limit: number };
    return (await override(call++, String(url))) ?? Response.json({ count: all.length, subscribers: all.slice(offset, offset + limit) });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

const publication = (key: string, host = `https://example-${key}.substack.com`): PublicationConfig =>
  ({ key, label: key.toUpperCase(), client: new SubstackClient(host, `example-session-${key}`, "1") });

async function connect(pubs: PublicationConfig[] = [publication("a")], env: NodeJS.ProcessEnv = enabled, feedback?: FeedbackLog) {
  const server = createServer(pubs, feedback ? { beforeRegistration: s => enableAgentFeedback(s, feedback) } : {});
  env = { SUBSTACK_SUBSCRIBER_EXPORT_DIR: directories.at(-1) ?? await scratch(), ...env };
  const registered = registerSubscriberExport(server, pubs, { transport: "stdio", env, deps: deps() });
  const client = new Client({ name: "example-export-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  return { client, registered, close: async () => { await client.close(); await server.close(); } };
}
const text = (result: Record<string, unknown>) => (result.content as { text: string }[]).map(block => block.text).join("\n");

describe("export_subscribers is opt-in and stdio-only", () => {
  it.each([
    ["no flags", {}, "stdio"],
    ["only the tool flag", { [SUBSCRIBER_EXPORT_TOOL_FLAG]: "1" }, "stdio"],
    ["only the export flag", { [SUBSCRIBER_EXPORT_FLAG]: "1" }, "stdio"],
    ["a non-1 value", { [SUBSCRIBER_EXPORT_FLAG]: "1", [SUBSCRIBER_EXPORT_TOOL_FLAG]: "true" }, "stdio"],
    ["the HTTP transport", enabled, "http"],
  ] as const)("is not registered with %s", async (_name, env, transport) => {
    const pubs = [publication("a")];
    const server = createServer(pubs);
    expect(registerSubscriberExport(server, pubs, { transport, env: { ...env, SUBSTACK_SUBSCRIBER_EXPORT_DIR: await scratch() } })).toBe(false);
    const client = new Client({ name: "example-export-test", version: "1" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(ct), server.connect(st)]);
    try { expect((await client.listTools()).tools.map(t => t.name)).not.toContain(EXPORT_TOOL_NAME); }
    finally { await client.close(); await server.close(); }
  });

  it("rejects missing, relative, nonexistent, non-directory and shared destinations", async () => {
    const dir = await scratch(), file = join(dir, "file");
    await writeFile(file, "");
    const pubs = [publication("a")];
    const invalid = [undefined, "relative", join(dir, "missing"), file];
    if (process.platform !== "win32") {
      await chmod(dir, 0o750);
      invalid.push(dir);
    }
    for (const path of invalid) {
      const server = createServer(pubs);
      expect(registerSubscriberExport(server, pubs, { transport: "stdio",
        env: { ...enabled, SUBSTACK_SUBSCRIBER_EXPORT_DIR: path } })).toBe(false);
      await server.close();
    }
  });

  it.each(["before", "during"])("refuses a directory swapped %s collection", async when => {
    const backup = await scratch(), dir = await scratch();
    const swap = async () => {
      await rename(dir, join(backup, "original"));
      await mkdir(dir, { mode: 0o700 });
    };
    const fetch = replay(async call => {
      if (when === "during" && call === 0) await swap();
      return undefined;
    });
    const c = await connect();
    try {
      if (when === "before") await swap();
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: {
        output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true } });
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result))).toMatchObject({ code: "directory_changed", file_written: false });
      if (when === "before") expect(fetch).not.toHaveBeenCalled();
      else expect(fetch).toHaveBeenCalledTimes(1);
      expect(await readdir(dir)).toEqual([]);
    } finally { await c.close(); }
  });

  it("declares explicit local-write hints and requires consent, purpose and output", async () => {
    const c = await connect();
    try {
      expect(c.registered).toBe(true);
      const tool = (await c.client.listTools()).tools.find(t => t.name === EXPORT_TOOL_NAME)!;
      expect(tool.annotations).toEqual(exportToolAnnotations);
      expect(exportToolAnnotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
      expect(tool.inputSchema.required).toEqual(expect.arrayContaining(["output", "purpose", "confirm_subscriber_pii"]));
      expect(tool.inputSchema.properties).not.toHaveProperty("publication");
      expect(tool.description).toMatch(/never subscriber\s+rows/i);
    } finally { await c.close(); }
  });

  it("requires a publication key with several publications and reads only the selected host", async () => {
    const fetch = replay();
    const dir = await scratch(), path = join(dir, "b.csv");
    const c = await connect([publication("a"), publication("b")]);
    try {
      const tool = (await c.client.listTools()).tools.find(t => t.name === EXPORT_TOOL_NAME)!;
      expect(tool.inputSchema.required).toContain("publication");
      const missing = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: path, purpose, confirm_subscriber_pii: true } });
      expect(missing.isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { publication: "b", output: path, purpose, confirm_subscriber_pii: true } });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ publication: "b", rows: 7 });
      expect(fetch.mock.calls.every(call => new URL(String(call[0])).origin === "https://example-b.substack.com")).toBe(true);
    } finally { await c.close(); }
  });
});

describe("export_subscribers", () => {
  it("writes the CSV and returns a summary without subscriber rows, with progress that carries no rows", async () => {
    replay();
    const dir = await scratch(), path = join(dir, "out.csv");
    const c = await connect();
    const progress: { progress: number; total?: number; message?: string }[] = [];
    try {
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: {
        output: path, purpose, confirm_subscriber_pii: true, columns: ["user_email_address", "activity_rating"], search: "example-ada@example.org",
      } }, undefined, { onprogress: p => progress.push(p) });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        rows: 7, total_matching: 7, completeness: "best_effort", file: path, purpose, columns: ["user_email_address", "activity_rating"],
        filters: { search: "redacted" }, null_cells: { activity_rating: 0 }, verification: { overlap_checks: 2 },
      });
      const lines = (await readFile(path, "utf8")).trimEnd().split("\r\n");
      expect(lines[0]).toBe("user_email_address,activity_rating");
      expect(lines).toHaveLength(8);
      expect(progress.map(p => p.progress)).toEqual([3, 5, 7]);
      const visible = text(result) + JSON.stringify(result.structuredContent) + JSON.stringify(progress);
      for (const email of emails) expect(visible).not.toContain(email);
    } finally { await c.close(); }
  });

  it.each([
    ["a relative path", "out.csv", "invalid_arguments"],
    ["a UNC share", "\\\\host\\share\\out.csv", "network_output"],
  ])("refuses %s before any request", async (_name, output, code) => {
    const fetch = replay();
    const c = await connect();
    try {
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output, purpose, confirm_subscriber_pii: true } });
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result))).toMatchObject({ code, file_written: false });
      expect(fetch).not.toHaveBeenCalled();
    } finally { await c.close(); }
  });

  it("rejects destinations outside the configured directory before reads", async () => {
    const dir = await scratch();
    const other = await scratch();
    const fetch = replay();
    const c = await connect();
    try {
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: {
        output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true } });
      expect(result.isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
      expect(JSON.parse(text(result))).toMatchObject({ code: "invalid_arguments", file_written: false });
      expect(await readdir(dir)).toEqual([]);
      expect(await readdir(other)).toEqual([]);
    } finally { await c.close(); }
  });

  it("refuses to replace an existing file even if force is requested", async () => {
    const fetch = replay();
    const dir = await scratch(), path = join(dir, "out.csv");
    await writeFile(path, "keep", "utf8");
    const c = await connect();
    try {
      const refused = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: path, purpose, confirm_subscriber_pii: true } });
      expect(JSON.parse(text(refused))).toMatchObject({ code: "output_unavailable", file_written: false });
      expect(fetch).not.toHaveBeenCalled(); expect(await readFile(path, "utf8")).toBe("keep");
      const replaced = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: path, purpose, confirm_subscriber_pii: true, force: true } });
      expect(replaced.isError).toBe(true);
      expect(await readFile(path, "utf8")).toBe("keep");
    } finally { await c.close(); }
  });

  it("rejects calls without explicit consent", async () => {
    const fetch = replay();
    const dir = await scratch();
    const c = await connect();
    try {
      for (const consent of [false, undefined]) {
        const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "out.csv"), purpose, ...(consent === undefined ? {} : { confirm_subscriber_pii: consent }) } });
        expect(result.isError).toBe(true);
      }
      expect(fetch).not.toHaveBeenCalled(); expect(await readdir(dir)).toEqual([]);
    } finally { await c.close(); }
  });

  it("distinguishes unavailable columns from unknown ones before any request", async () => {
    const fetch = replay();
    const dir = await scratch();
    const c = await connect();
    try {
      const unavailable = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true,
        columns: ["user_email_address", "last_opened_at", "user_id"] } });
      expect(JSON.parse(text(unavailable))).toMatchObject({ code: "column_unavailable", unknown_columns: [],
        unavailable_columns: [{ column: "last_opened_at", reason: "not_in_verified_source" }, { column: "user_id", reason: "excluded_by_policy" }] });
      const unknown = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true,
        columns: ["user_email_address", "shoe_size"] } });
      expect(JSON.parse(text(unknown))).toMatchObject({ code: "invalid_arguments", unknown_columns: ["shoe_size"] });
      const badFilter = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true,
        activity_rating_min: 4, activity_rating_max: 1 } });
      expect(JSON.parse(text(badFilter))).toMatchObject({ code: "invalid_arguments", fields: ["activity_rating_min", "activity_rating_max"] });
      expect(fetch).not.toHaveBeenCalled(); expect(await readdir(dir)).toEqual([]);
    } finally { await c.close(); }
  });

  it.each([
    ["an expired session", () => new Response("", { status: 401 }), "authentication", 1],
    ["a step-up requirement", () => Response.json({ type: "reauthentication_required" }, { status: 403 }), "reauthentication_required", 1],
    ["a server error that echoes an address", () => new Response("{\"error\":\"example-ada@example.org failed\"}", { status: 503 }), "upstream_unavailable", 1],
    // Rows shifted back past the overlap anchor: the second page is counted, then its anchor check fails.
    ["a list change between pages", () => Response.json({ count: 7, subscribers: all.slice(3, 6) }), "inconsistent_snapshot", 2],
  ])("fails closed on %s with no file and no subscriber data", async (_name, response, code, pages) => {
    replay(call => call >= 1 ? response() : undefined);
    const dir = await scratch();
    const c = await connect();
    try {
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true } });
      expect(result.isError).toBe(true);
      expect(JSON.parse(text(result))).toMatchObject({ code, file_written: false, pages_read: pages });
      for (const email of emails) expect(text(result)).not.toContain(email);
      expect(await readdir(dir)).toEqual([]);
    } finally { await c.close(); }
  });

  it("writes nothing when the client cancels the call", async () => {
    const fetch = replay(call => call === 1 ? new Promise<Response>(() => {}) : undefined);
    const dir = await scratch(), controller = new AbortController();
    const c = await connect();
    try {
      const call = c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "out.csv"), purpose, confirm_subscriber_pii: true } }, undefined, { signal: controller.signal });
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      controller.abort();
      await expect(call).rejects.toThrow();
      await vi.waitFor(() => expect((fetch.mock.calls[1][1]!.signal as AbortSignal).aborted).toBe(true));
      expect(await readdir(dir)).toEqual([]);
    } finally { await c.close(); }
  });

  it("runs one export at a time per server", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    replay((call) => call === 0 ? gate.then(() => Response.json({ count: all.length, subscribers: all.slice(0, 3) })) : undefined);
    const dir = await scratch();
    const c = await connect();
    try {
      const first = c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "one.csv"), purpose, confirm_subscriber_pii: true } });
      await vi.waitFor(() => expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1));
      const second = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: join(dir, "two.csv"), purpose, confirm_subscriber_pii: true } });
      expect(JSON.parse(text(second))).toMatchObject({ code: "export_in_progress", file_written: false });
      release();
      expect((await first).isError).toBeFalsy();
      expect(await readdir(dir)).toEqual(["one.csv"]);
    } finally { await c.close(); }
  });

  it("keeps arguments, rows and paths out of the agent-feedback call log", async () => {
    replay();
    const home = await scratch(), dir = await scratch(), path = join(dir, "out.csv");
    const log = new FeedbackLog(join(home, "feedback"));
    const c = await connect([publication("a")], enabled, log);
    try {
      const result = await c.client.callTool({ name: EXPORT_TOOL_NAME, arguments: { output: path, purpose, confirm_subscriber_pii: true, intent: "export list" } });
      expect(result.isError).toBeFalsy();
      const calls = await readFile(join(home, "feedback", CALLS_FILE), "utf8");
      expect(JSON.parse(calls.trim().split("\n").at(-1)!)).toMatchObject({ tool: EXPORT_TOOL_NAME, intent: "export list", outcome: "ok" });
      expect(calls).not.toContain(purpose); expect(calls).not.toContain(JSON.stringify(dir).slice(1, -1));
      for (const email of emails) expect(calls).not.toContain(email);
    } finally { await c.close(); }
  });
});
