import { appendFileSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionDir } from "./auth/session-store.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Opt-in, stdio only: SUBSTACK_AGENT_FEEDBACK=1. Nothing here touches the network. */
export const feedbackDir = () => join(sessionDir(), "feedback");

const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_FILE = "feedback.jsonl";
export const CALLS_FILE = "calls.jsonl";

// Deliberately lenient: an empty or long intent must never fail the call it rides on.
export const intentField = z.string().optional().catch(undefined)
  .describe("Optional. A short phrase (up to 200 characters) naming the high-level goal of this call, not the user's words, names or content. Stored only in this server's local log; it never changes what the tool does.");
const cleanIntent = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;

export const feedbackInput = {
  message: z.string().trim().min(1).max(2000)
    .describe("What you expected, what happened, and any workaround. Use placeholders such as <draft>, <person> or <post> instead of user content, names, IDs or draft text."),
  tool_name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).optional().describe("The tool the report is about, if any."),
  category: z.enum(["tool_error", "missing_capability", "confusing_output", "documentation", "other"]).default("other"),
  severity: z.enum(["blocked", "worked_around", "friction"]).default("friction"),
};

/** Owner-only JSONL files under one private directory, each capped in size. */
export class FeedbackLog {
  constructor(readonly dir: string) {}

  private file(name: string, create: boolean) {
    if (create) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!existsSync(this.dir)) return null;
    const dir = lstatSync(this.dir);
    if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077))) throw new Error("Private directory required");
    const path = join(this.dir, name);
    if (!existsSync(path)) {
      if (!create) return null;
      closeSync(openSync(path, "wx", 0o600));
    }
    const file = lstatSync(path);
    if (!file.isFile() || (process.platform !== "win32" && (file.mode & 0o077))) throw new Error("Private file required");
    return { path, file };
  }

  /** Returns false when the file is full; the caller decides whether that is an error. */
  append(name: string, record: object): boolean {
    const { path, file: expected } = this.file(name, true)!;
    const line = JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n";
    const fd = openSync(path, "a", 0o600);
    try {
      const file = fstatSync(fd);
      if (file.dev !== expected.dev || file.ino !== expected.ino) throw new Error("Feedback file changed");
      if (!file.isFile() || (process.platform !== "win32" && (file.mode & 0o077))) throw new Error("Private file required");
      if (file.size + Buffer.byteLength(line) > MAX_FILE_BYTES) return false;
      appendFileSync(fd, line);
      return true;
    } finally {
      closeSync(fd);
    }
  }

  read(name: string, limit: number): object[] {
    const entry = this.file(name, false);
    if (!entry) return [];
    // Skip a truncated or interleaved line instead of hiding every good record.
    const fd = openSync(entry.path, "r");
    let text: string;
    try {
      const file = fstatSync(fd);
      if (file.dev !== entry.file.dev || file.ino !== entry.file.ino) throw new Error("Feedback file changed");
      if (!file.isFile() || (process.platform !== "win32" && (file.mode & 0o077))) throw new Error("Private file required");
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    return text.split("\n").filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }).slice(-limit);
  }
}

type Registrar = McpServer["registerTool"];
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function withIntent(schema: unknown): unknown {
  if (schema === undefined) return { intent: intentField };
  if (schema instanceof z.ZodObject) {
    try { return schema.extend({ intent: intentField }); } catch { return schema; } // Never block startup.
  }
  if (schema instanceof z.ZodType) return schema; // Not an object schema: leave it unchanged.
  return { ...(schema as Record<string, z.ZodTypeAny>), intent: intentField };
}

/**
 * Wrap tool registration before any tool is registered. Every object-shaped input schema gains an
 * optional `intent`, and `intent` is stripped from every tool's arguments before the handler runs, so it never reaches a payload,
 * receipt hash or Substack request. Each call appends tool, intent, outcome and duration to
 * calls.jsonl: never arguments or results. Then registers send_feedback.
 */
export function enableAgentFeedback(server: McpServer, log: FeedbackLog): void {
  const register: Registrar = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: any, callback: (...args: any[]) => any) => {
    const hadInput = config.inputSchema !== undefined;
    const inputSchema = withIntent(config.inputSchema);
    const accepts = inputSchema !== config.inputSchema;
    return register(name, { ...config, inputSchema }, async (...args: any[]) => {
      let intent: string | undefined;
      let forward = args;
      if (accepts && !hadInput) {
        intent = cleanIntent((args[0] as { intent?: unknown } | undefined)?.intent);
        forward = args.slice(1);
      } else if (isPlainObject(args[0]) && "intent" in args[0]) {
        // `intent` is reserved while this is on: strip it whatever the schema, so a handler never sees it.
        const { intent: given, ...clean } = args[0];
        intent = cleanIntent(given);
        forward = [clean, ...args.slice(1)];
      }
      const started = Date.now();
      let outcome = "error";
      try {
        const result = await callback(...forward);
        outcome = result?.isError ? "tool_error" : "ok";
        return result;
      } finally {
        try { log.append(CALLS_FILE, { tool: name, ...(intent ? { intent } : {}), outcome, ms: Date.now() - started }); }
        catch { /* Logging never changes a tool's result. */ }
      }
    });
  }) as Registrar;

  register("send_feedback", {
    description: "Report a problem with this Substack MCP server: a tool error, a missing capability, or confusing output or documentation. Call once per distinct problem, only when one occurred; if this call fails, do not retry. Saved to a local file on this computer for the server's operator; nothing is sent to Substack or anywhere else. Use placeholders instead of user content.",
    inputSchema: feedbackInput,
    outputSchema: { recorded: z.boolean() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (input: { message: string; tool_name?: string; category: string; severity: string }) => {
    let recorded = false;
    try { recorded = log.append(FEEDBACK_FILE, input); } catch { recorded = false; }
    const data = { recorded };
    return recorded
      ? { structuredContent: data, content: [{ type: "text" as const, text: "Feedback recorded locally. Thank you." }] }
      : { isError: true, structuredContent: data, content: [{ type: "text" as const, text: "Feedback could not be recorded (local log unavailable or full). Do not retry." }] };
  });
}

const usage = "Usage: substack-mcp feedback list [--calls] [--limit <1-500>]\nOffline. Prints the most recent local send_feedback reports (or, with --calls, the tool-call log) as JSON lines. Enable collection with SUBSTACK_AGENT_FEEDBACK=1 on a stdio server.";

export async function runFeedback(args: string[], io = {
  out: (text: string) => console.log(text), error: (text: string) => console.error(text),
}, dir = feedbackDir()): Promise<number> {
  if (["--help", "-h", "list --help", "list -h"].includes(args.join(" "))) { io.out(usage); return 0; }
  const [action, ...flags] = args;
  let calls = false; let limit = 50;
  if (action !== "list") { io.error(usage); return 2; }
  while (flags.length) {
    const flag = flags.shift();
    if (flag === "--calls" && !calls) calls = true;
    else if (flag === "--limit") {
      const value = Number(flags.shift());
      if (!Number.isInteger(value) || value < 1 || value > 500) { io.error(usage); return 2; }
      limit = value;
    } else { io.error(usage); return 2; }
  }
  try {
    for (const record of new FeedbackLog(dir).read(calls ? CALLS_FILE : FEEDBACK_FILE, limit)) io.out(JSON.stringify(record));
    return 0;
  } catch {
    io.error("Cannot read the local feedback log. It must be a private directory and file.");
    return 1;
  }
}
