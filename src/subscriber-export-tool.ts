import { basename, dirname, resolve, isAbsolute } from "node:path";
import { lstatSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { PublicationConfig } from "./server.js";
import { subscriberSearchInput } from "./api/subscribers.js";
import {
  ColumnSelectionError, DEFAULT_EXPORT_BUDGET, DEFAULT_EXPORT_COLUMNS, EXPORT_COLUMNS, EXPORT_MAX_MINUTES, EXPORT_MAX_ROWS,
  SUBSCRIBER_EXPORT_FLAG, SUBSCRIBER_EXPORT_TOOL_FLAG, resolveColumns, validateExportFilters,
  type ExportColumn, type ExportDeps, type ExportProgress,
} from "./api/subscriber-export.js";
import { directoryChangedFailure, cleanPurpose, exportToFile, failure, preflightOutput, type ExportFailure } from "./subscriber-export-run.js";

/**
 * Opt-in, local stdio only: registered when SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1 and
 * SUBSTACK_SUBSCRIBER_EXPORT_TOOL=1 are both set and the transport is stdio. The HTTP transport never
 * registers it. Subscriber rows go to one local CSV file; the tool result, progress notifications and
 * agent-feedback call log carry counts, codes, the chosen path and the stated purpose only.
 */
export const EXPORT_TOOL_NAME = "export_subscribers";

/** Writes a local file, never changes Substack, and sends nothing to outside parties. */
export const exportToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

export function subscriberExportToolEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[SUBSCRIBER_EXPORT_FLAG] === "1" && env[SUBSCRIBER_EXPORT_TOOL_FLAG] === "1";
}

const description = "Opt-in, local only. Writes every subscriber of the selected publication that matches the filters, including email addresses "
  + "(personal data), to ONE NEW CSV FILE ON THIS COMPUTER. Call only when the publication owner explicitly asked for a subscriber export in this "
  + "conversation and gave the purpose and an absolute local file path; never on your own initiative and never to answer a question that "
  + "search_subscribers or get_subscriber_count can answer. Reads Substack page by page (about one page of 50 per second, so large lists take "
  + "minutes) and changes nothing on Substack. Returns counts, columns, the file path and per-column blank-cell counts only, never subscriber "
  + "rows; do not open or read the file afterwards. Writes nothing if any page fails, the list changes during the read, the time or row limit "
  + "is reached, or the call is cancelled. Completeness is best effort. Unavailable columns (names, photos, user IDs, per-subscriber opens or "
  + "clicks) are refused before any request.";

const integer = z.number().int();
const outputShape = {
  publication: z.string(), purpose: z.string(), file: z.string(), columns: z.array(z.string()),
  subscription_types: z.union([z.literal("all"), z.array(z.string())]), filters: z.record(z.string(), z.unknown()),
  rows: integer, total_matching: integer, completeness: z.literal("best_effort"),
  verification: z.object({ overlap_checks: integer, total_matching_stable: z.boolean(), duplicate_ids: integer, rows_equal_total: z.boolean() }),
  null_cells: z.record(z.string(), integer), pages: integer, retries: integer, started_at: z.string(), finished_at: z.string(), note: z.string(),
};

// A cancelled wait rejects here too; abortable() has already settled with `cancelled`, so that rejection is handled.
const defaultDeps: ExportDeps = { sleep: (ms, signal) => delay(ms, undefined, signal ? { signal } : {}), now: () => Date.now() };

/** Parsed tool arguments (the schema applies defaults before the handler runs). */
interface Input {
  publication?: string; output: string; purpose: string; confirm_subscriber_pii: true;
  subscription_types?: ("free" | "paid" | "comp")[]; activity_rating_min?: number; activity_rating_max?: number;
  created_on_or_after?: string; created_before?: string; search?: string;
  columns: string[]; max_rows: number; max_minutes: number;
}

interface Extra {
  signal?: AbortSignal;
  _meta?: { progressToken?: string | number };
  sendNotification?: (notification: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total?: number; message?: string } }) => Promise<void>;
}

/** Returns whether the tool was registered. */
export function registerSubscriberExport(server: McpServer, publications: PublicationConfig[],
  options: { transport: "stdio" | "http"; env?: NodeJS.ProcessEnv; deps?: ExportDeps }): boolean {
  if (options.transport !== "stdio" || !subscriberExportToolEnabled(options.env ?? process.env)) return false;
  const directory = (options.env ?? process.env).SUBSTACK_SUBSCRIBER_EXPORT_DIR;
  if (!directory || !isAbsolute(directory) || directory !== resolve(directory) || /^[\\/]{2}/.test(directory)) return false;
  const directoryIdentity = () => {
    try {
      const stat = lstatSync(directory, { bigint: true });
      if (!stat.isDirectory() || (process.platform !== "win32" && (stat.mode & 0o077n))) return null;
      return [stat.dev, stat.ino].join(":");
    } catch { return null; }
  };
  const original = directoryIdentity();
  if (!original) return false;
  const directoryUnchanged = () => directoryIdentity() === original;
  const deps = options.deps ?? defaultDeps;
  const multi = publications.length > 1;
  const keys = publications.map(p => p.key) as [string, ...string[]];
  const selector: Record<string, z.ZodTypeAny> = multi
    ? { publication: z.enum(keys).describe(`Required. Which publication to export. One of: ${publications.map(p => `${p.key} (${p.label})`).join(", ")}.`) } : {};
  const { subscription_types, activity_rating_min, activity_rating_max, created_on_or_after, created_before, search } = subscriberSearchInput.shape;
  const inputSchema = z.object({
    ...selector,
    output: z.string().min(1).max(4096).describe("Absolute path directly inside SUBSTACK_SUBSCRIBER_EXPORT_DIR for the CSV file to create on a local disk, as named by the owner. Relative, network (UNC, //host/share) and device paths are refused; choose a private folder outside synced or shared folders."),
    purpose: z.string().min(1).max(200).describe("Why the owner wants this export, in their words (1-200 printable characters). Echoed in the result, not written to the file."),
    confirm_subscriber_pii: z.literal(true).describe("Set true only after the owner explicitly asked for a file containing subscriber email addresses."),
    subscription_types, activity_rating_min, activity_rating_max, created_on_or_after, created_before, search,
    columns: z.array(z.string().min(1).max(64)).min(1).max(EXPORT_COLUMNS.length).default([...DEFAULT_EXPORT_COLUMNS])
      .describe(`Columns in file order (default ${DEFAULT_EXPORT_COLUMNS.join(", ")}). Available: ${EXPORT_COLUMNS.join(", ")}. activity_rating is the engagement metric Substack returns here.`),
    max_rows: z.number().int().min(1).max(EXPORT_MAX_ROWS).default(DEFAULT_EXPORT_BUDGET.maxRows).describe("Fail instead of truncating when more subscribers match."),
    max_minutes: z.number().int().min(1).max(EXPORT_MAX_MINUTES).default(DEFAULT_EXPORT_BUDGET.maxDurationMs / 60_000).describe("Time budget; on expiry nothing is written."),

  }).strict();

  let running = false;
  const fail = ({ ok: _ok, exit: _exit, ...rest }: ExportFailure) => ({ isError: true, content: [{ type: "text" as const, text: JSON.stringify(rest) }] });

  server.registerTool(EXPORT_TOOL_NAME, { description, annotations: exportToolAnnotations, inputSchema, outputSchema: outputShape }, (async (args: Input, extra: Extra = {}) => {
    if (running) return fail(failure("export_in_progress", 2, "Another subscriber export is running in this server. Wait for it to finish. No request was made."));
    const purpose = cleanPurpose(args.purpose);
    if (!purpose) return fail(failure("invalid_arguments", 2, "purpose must be 1-200 printable characters. No request was made.", { fields: ["purpose"] }));
    const filters = validateExportFilters({ subscription_types: args.subscription_types, activity_rating_min: args.activity_rating_min, activity_rating_max: args.activity_rating_max,
      created_on_or_after: args.created_on_or_after, created_before: args.created_before, search: args.search });
    if (!filters.ok) return fail(failure("invalid_arguments", 2, `Invalid export filters: ${filters.fields.join(", ")}. No request was made.`, { fields: filters.fields }));
    let columns: ExportColumn[];
    try { columns = resolveColumns(args.columns); }
    catch (error) {
      if (!(error instanceof ColumnSelectionError)) throw error;
      return fail(failure(error.unknown.length ? "invalid_arguments" : "column_unavailable", 2,
        `Some requested columns cannot be exported. Available: ${EXPORT_COLUMNS.join(", ")}. No request was made.`,
        { unknown_columns: error.unknown, unavailable_columns: error.unavailable }));
    }
    const publication = multi ? publications.find(p => p.key === args.publication) : publications[0];
    if (!publication) return fail(failure("publication_required", 2, "Select a configured publication. No request was made."));
    running = true;
    try {
      if (/^[\\/]{2}/.test(args.output)) return fail(failure("network_output", 2, "Network destinations are not supported."));
      if (!directoryUnchanged()) return fail(directoryChangedFailure());
      if (!isAbsolute(args.output) || args.output !== resolve(args.output) || dirname(args.output) !== directory ||
          !/^[^:/\\\x00-\x1f]+\.csv$/i.test(basename(args.output))) {
        return fail(failure("invalid_arguments", 2, "Choose a new CSV file directly inside the configured export directory."));
      }
      const target = await preflightOutput(args.output, false, true);
      if (!target.ok) return fail(target);
      const token = extra._meta?.progressToken;
      const onPage = token === undefined || !extra.sendNotification ? undefined : (progress: ExportProgress) => {
        extra.sendNotification!({ method: "notifications/progress", params: { progressToken: token, progress: progress.rows, total: progress.total_matching,
          message: `${progress.pages} subscriber pages verified` } }).catch(() => {});
      };
      const outcome = await exportToFile({ output: target.path, purpose, force: false, filters: filters.filters, columns, maxRows: args.max_rows, maxMinutes: args.max_minutes },
        publication.key, (input, request) => publication.client.subscribers.search(input, request), deps, { signal: extra.signal, onPage, directoryUnchanged });
      if (!outcome.ok) return fail(outcome);
      return { structuredContent: outcome.summary, content: [{ type: "text" as const, text: JSON.stringify(outcome.summary) }] };
    } catch {
      return fail(failure("unknown", 1, "The export failed; no subscriber data was returned. Check configuration with substack-mcp doctor --json --check-auth."));
    } finally { running = false; }
  }) as never);
  return true;
}
