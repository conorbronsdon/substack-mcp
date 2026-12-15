import { isAbsolute, resolve } from "node:path";
import { checkTarget, writeAtomic } from "./export-cli.js";
import {
  collectSubscriberExport, DEFAULT_EXPORT_BUDGET, includeFor, nullCells, redactFilters, SubscriberExportError, toCsv,
  type ExportColumn, type ExportDeps, type ExportFilters, type ExportProgress, type UnavailableReason,
} from "./api/subscriber-export.js";
import type { SubscriberSearchInput, SubscriberService } from "./api/subscribers.js";

/**
 * Shared by the `subscribers export` CLI and the opt-in stdio `export_subscribers` tool.
 * Every outcome carries counts, codes and static messages only: never subscriber values,
 * upstream error text or the free-text search term.
 */

export interface ExportFailure {
  ok: false; code: string; exit: 1 | 2; message: string; file_written: boolean;
  pages_read?: number; status?: number; fields?: string[];
  unknown_columns?: string[]; unavailable_columns?: { column: string; reason: UnavailableReason }[];
}

export interface ExportPlan {
  /** Resolved by preflightOutput. */
  output: string;
  purpose: string;
  force: boolean;
  filters: ExportFilters;
  columns: ExportColumn[];
  maxRows: number;
  maxMinutes: number;
}

export type ExportSummary = {
  publication: string; purpose: string; file: string; columns: ExportColumn[];
  subscription_types: string[] | "all"; filters: Record<string, unknown>;
  rows: number; total_matching: number; completeness: "best_effort";
  verification: { overlap_checks: number; total_matching_stable: true; duplicate_ids: 0; rows_equal_total: true };
  null_cells: Partial<Record<ExportColumn, number>>;
  pages: number; retries: number; started_at: string; finished_at: string; note: string;
};

export const EXPORT_NOTE = "The file contains subscriber personal data. Keep it private and delete it when the stated purpose is complete. "
  + "A blank cell means Substack returned no value for that subscriber (see null_cells). "
  + "Rows come from paged reads; a list change the overlap check cannot see can still omit a row.";

export const failure = (code: string, exit: 1 | 2, message: string, extra: Partial<ExportFailure> = {}): ExportFailure =>
  ({ ok: false, code, exit, message, file_written: false, ...extra });

/** 1-200 printable characters after trimming. */
class DirectoryChanged extends Error {}
export function directoryChangedFailure() {
  return failure("directory_changed", 1, "The configured export directory changed or is no longer private. Check the original folder for temporary files, verify its permissions, and restart the server before trying again.");
}

export function cleanPurpose(value: string | undefined): string | undefined {
  const purpose = value?.trim();
  return purpose && purpose.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(purpose) ? purpose : undefined;
}

/** UNC (\\host\share), extended (\\?\UNC\...), device (\\.\...) and //host/share paths; checked on input and after resolution. */
export function isNetworkDestination(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

/** Checks the destination before any credential load or request. */
export async function preflightOutput(output: string, force: boolean, requireAbsolute = false): Promise<{ ok: true; path: string } | ExportFailure> {
  // Network first: on POSIX a UNC string is not absolute, and it should still be named as a network path.
  const path = resolve(output);
  if (isNetworkDestination(output) || isNetworkDestination(path)) {
    return failure("network_output", 2, "The output must be a file on a local disk; network and device paths are refused. No request was made.");
  }
  if (requireAbsolute && !isAbsolute(output)) {
    return failure("invalid_arguments", 2, "The output must be an absolute path to a file on a local disk. No request was made.", { fields: ["output"] });
  }
  try { await checkTarget(path, force); }
  catch { return failure("output_unavailable", 2, "The output path exists or is not a regular file; choose a new local file. No request was made."); }
  return { ok: true, path };
}

type Search = (input: SubscriberSearchInput, request: { signal: AbortSignal }) => ReturnType<SubscriberService["search"]>;

/** Read every matching subscriber, then publish the CSV atomically. Writes nothing unless every page verified. */
export async function exportToFile(plan: ExportPlan, publication: string, search: Search, deps: ExportDeps,
  hooks: { directoryUnchanged?: () => boolean; signal?: AbortSignal; onPage?: (progress: ExportProgress) => void } = {}): Promise<{ ok: true; summary: ExportSummary } | ExportFailure> {
  const startedAt = new Date(deps.now()).toISOString();
  try {
    const beforeRequest = () => {
      if (hooks.directoryUnchanged && !hooks.directoryUnchanged()) throw new DirectoryChanged();
    };
    const result = await collectSubscriberExport(search, { filters: plan.filters, include: includeFor(plan.columns), signal: hooks.signal, onPage: hooks.onPage, beforeRequest },
      { ...DEFAULT_EXPORT_BUDGET, maxRows: plan.maxRows, maxDurationMs: plan.maxMinutes * 60_000 }, deps);
    const csv = toCsv(result.rows, plan.columns);
    const stillWanted = () => {
      beforeRequest();
      if (hooks.signal?.aborted) throw new SubscriberExportError("cancelled", result.pages, result.rows.length);
      if (deps.now() > result.deadline_at) throw new SubscriberExportError("deadline_exceeded", result.pages, result.rows.length);
    };
    // writeAtomic can publish and then fail removing its temporary copy, so report what it says it published.
    const written = { published: false };
    try { stillWanted(); await writeAtomic(plan.output, csv, plan.force, written, stillWanted); }
    catch (error) {
      if (error instanceof DirectoryChanged) return directoryChangedFailure();
      if (error instanceof SubscriberExportError) throw error;
      return failure("write_failed", 1, "Writing the CSV failed. Check the output path and the output directory for a leftover temporary file, and delete any copy you should not keep. No subscriber data was printed.",
        { file_written: written.published });
    }
    return { ok: true, summary: {
      publication, purpose: plan.purpose, file: plan.output, columns: plan.columns,
      subscription_types: plan.filters.subscription_types ?? "all", filters: redactFilters(plan.filters),
      rows: result.rows.length, total_matching: result.total_matching, completeness: "best_effort", verification: result.verification,
      null_cells: nullCells(result.rows, plan.columns), pages: result.pages, retries: result.retries,
      started_at: startedAt, finished_at: new Date(deps.now()).toISOString(), note: EXPORT_NOTE,
    } };
  } catch (error) {
    if (error instanceof DirectoryChanged) return directoryChangedFailure();
    if (error instanceof SubscriberExportError) {
      return failure(error.code, 1, `${error.message} No file was written.`, { pages_read: error.pagesRead, ...(error.status ? { status: error.status } : {}) });
    }
    return failure("unknown", 1, "The export failed; no subscriber data was printed. Check configuration with doctor --json --check-auth.");
  }
}
