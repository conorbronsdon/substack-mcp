import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TOOL_KINDS, type ToolKind } from "./annotations.js";

/** How much of Substack this server may change. Set with SUBSTACK_ACCESS; `full` is the default. */
export const ACCESS_LEVELS = ["read", "drafts", "full"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

const DRAFT_KINDS: readonly ToolKind[] = ["read", "draft-write", "draft-update", "public-upload"];

/** Opt-in tools that write only to this computer. Each already has its own switch. */
const LOCAL_WRITE_TOOLS: readonly string[] = ["send_feedback", "sync_publication", "export_subscribers"];

/** Unset means `full`. Anything else unrecognized, blank included, stops startup: a typo must not grant access. */
export function resolveAccessLevel(raw: string | undefined): AccessLevel {
  if (raw === undefined) return "full";
  const level = ACCESS_LEVELS.find(known => known === raw);
  if (!level) throw new Error(`SUBSTACK_ACCESS must be one of ${ACCESS_LEVELS.join(", ")}. Unset it for full access.`);
  return level;
}

export function toolAllowed(level: AccessLevel, name: string, readOnlyHint?: boolean): boolean {
  if (level === "full") return true;
  const kind = (TOOL_KINDS as Record<string, ToolKind | undefined>)[name];
  if (kind) return level === "read" ? kind === "read" : DRAFT_KINDS.includes(kind);
  // Not in the default catalog: a declared read or a known local-only tool. Anything new stays out until classified.
  return readOnlyHint === true || LOCAL_WRITE_TOOLS.includes(name);
}

/**
 * Wrap registration before any tool registers, so a tool outside the level is never
 * listed or callable, including opt-in tools registered after createServer returns.
 */
export function limitAccess(server: McpServer, level: AccessLevel): void {
  if (level === "full") return;
  const register = server.registerTool.bind(server) as (...args: any[]) => any;
  server.registerTool = ((name: string, config: any, callback: unknown) =>
    toolAllowed(level, name, config.annotations?.readOnlyHint) ? register(name, config, callback) : undefined) as unknown as McpServer["registerTool"];
}
