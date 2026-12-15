import { SubscriberSearchError, subscriberSearchInput, type SubscriberSearchInput, type SubscriberService } from "./subscribers.js";
import { AuthenticationError, SubstackAPIError, ResponseError } from "../utils/errors.js";

/** Experimental: the export refuses to run unless this is exactly "1". */
export const SUBSCRIBER_EXPORT_FLAG = "SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT";
/** Opt-in: with the export flag also set, a local stdio server adds the export_subscribers tool. Never on HTTP. */
export const SUBSCRIBER_EXPORT_TOOL_FLAG = "SUBSTACK_SUBSCRIBER_EXPORT_TOOL";
export const EXPORT_PAGE_SIZE = 50;
export const EXPORT_MAX_ROWS = 100_000;
export const EXPORT_MAX_MINUTES = 120;
export const EXPORT_INCLUDE = ["activity_rating", "created_at", "flags", "revenue"] as const;
export type ExportInclude = typeof EXPORT_INCLUDE[number];

/** Every column the export can write, all projected by the verified subscriber-stats search. */
export const EXPORT_COLUMNS = ["user_email_address", "subscription_id", "subscription_interval", "activity_rating", "created_at", "revenue",
  "is_comp", "is_founding", "is_gift", "is_free_trial"] as const;
export type ExportColumn = typeof EXPORT_COLUMNS[number];
export const DEFAULT_EXPORT_COLUMNS: readonly ExportColumn[] = ["user_email_address", "subscription_id", "subscription_interval"];

const columnGroup: Partial<Record<ExportColumn, ExportInclude>> = {
  activity_rating: "activity_rating", created_at: "created_at", revenue: "revenue",
  is_comp: "flags", is_founding: "flags", is_gift: "flags", is_free_trial: "flags",
};
/** Columns Substack always returns for a listed subscriber; every other column can be null (a blank cell). */
const neverNull: ReadonlySet<ExportColumn> = new Set(["user_email_address", "subscription_id"]);

export const COLUMN_DESCRIPTIONS: Readonly<Record<ExportColumn, string>> = {
  user_email_address: "Subscriber email address (personal data), lower-cased",
  subscription_id: "Substack subscription ID",
  subscription_interval: "free, or the paid billing interval Substack reports",
  activity_rating: "Engagement: Substack's 0-5 activity rating",
  created_at: "Subscription creation time (ISO 8601, as returned)",
  revenue: "Total revenue Substack attributes to the subscriber",
  is_comp: "Complimentary subscription", is_founding: "Founding member", is_gift: "Gift subscription", is_free_trial: "On a free trial",
};

/**
 * Column names people ask for that this export cannot write, and why. They are refused before any
 * request rather than written as blank columns, so a blank cell always means Substack returned null.
 */
export type UnavailableReason = "not_in_verified_source" | "excluded_by_policy";
export const UNAVAILABLE_COLUMNS: Readonly<Record<string, UnavailableReason>> = {
  name: "excluded_by_policy", user_name: "excluded_by_policy", photo_url: "excluded_by_policy", user_photo_url: "excluded_by_policy",
  user_id: "excluded_by_policy", is_subscribed: "excluded_by_policy",
  emails_received: "not_in_verified_source", opens: "not_in_verified_source", open_rate: "not_in_verified_source",
  clicks: "not_in_verified_source", click_rate: "not_in_verified_source", last_opened_at: "not_in_verified_source",
  last_clicked_at: "not_in_verified_source", country: "not_in_verified_source", source: "not_in_verified_source",
};

export class ColumnSelectionError extends Error {
  constructor(public unknown: string[], public unavailable: { column: string; reason: UnavailableReason }[]) {
    super("Some requested columns cannot be exported.");
    this.name = "ColumnSelectionError";
  }
}

/** Only names shaped like column identifiers are echoed back; anything else is reported as "<invalid>". */
const safeName = (name: string) => /^[a-z][a-z0-9_]{0,63}$/.test(name) ? name : "<invalid>";

/** Resolve a requested column list in the caller's order. Throws ColumnSelectionError for unknown, unavailable or duplicate names. */
export function resolveColumns(names: readonly string[]): ExportColumn[] {
  const unknown: string[] = [], unavailable: { column: string; reason: UnavailableReason }[] = [];
  if (names.length === 0 || new Set(names).size !== names.length) throw new ColumnSelectionError(["<duplicate or empty>"], []);
  for (const name of names) {
    if ((EXPORT_COLUMNS as readonly string[]).includes(name)) continue;
    const reason = Object.hasOwn(UNAVAILABLE_COLUMNS, name) ? UNAVAILABLE_COLUMNS[name] : undefined;
    if (reason) unavailable.push({ column: name, reason });
    else unknown.push(safeName(name));
  }
  if (unknown.length || unavailable.length) throw new ColumnSelectionError(unknown, unavailable);
  return [...names] as ExportColumn[];
}

/** The fixed column order used by the `--include` group shorthand. */
export function exportColumns(include: readonly ExportInclude[]): ExportColumn[] {
  return EXPORT_COLUMNS.filter(column => !columnGroup[column] || include.includes(columnGroup[column]));
}

/** The search projection groups a column list needs. */
export function includeFor(columns: readonly ExportColumn[]): ExportInclude[] {
  return EXPORT_INCLUDE.filter(group => columns.some(column => columnGroup[column] === group));
}

export const EXPORT_FILTER_KEYS = ["subscription_types", "activity_rating_min", "activity_rating_max", "created_on_or_after", "created_before", "search"] as const;
export type ExportFilters = Pick<SubscriberSearchInput, typeof EXPORT_FILTER_KEYS[number]>;

/** Validate filters with the search_subscribers schema before any request. Returns field names only on failure. */
export function validateExportFilters(filters: ExportFilters): { ok: true; filters: ExportFilters } | { ok: false; fields: string[] } {
  const parsed = subscriberSearchInput.safeParse({ ...filters, sort: "created_asc", limit: EXPORT_PAGE_SIZE, offset: 0, include: [] });
  if (!parsed.success) return { ok: false, fields: [...new Set(parsed.error.issues.map(issue => String(issue.path[0] ?? "filters")))] };
  const clean: Record<string, unknown> = {};
  for (const key of EXPORT_FILTER_KEYS) if (parsed.data[key] !== undefined) clean[key] = parsed.data[key];
  return { ok: true, filters: clean as ExportFilters };
}

/** Filters as echoed in summaries: the free-text search term can be an address, so only its presence is reported. */
export function redactFilters(filters: ExportFilters): Record<string, unknown> {
  return { ...filters, ...(filters.search !== undefined ? { search: "redacted" } : {}) };
}

export interface ExportBudget { maxRows: number; pageDelayMs: number; maxRetries: number; maxRetryAfterMs: number; maxDurationMs: number }
export const DEFAULT_EXPORT_BUDGET: ExportBudget = { maxRows: 10_000, pageDelayMs: 1_000, maxRetries: 3, maxRetryAfterMs: 120_000, maxDurationMs: 30 * 60_000 };

export type ExportFailureCode = "row_limit_exceeded" | "rate_limited" | "authentication" | "reauthentication_required" | "deadline_exceeded" | "cancelled"
  | "inconsistent_snapshot" | "filter_rejected" | "filter_not_honored" | "invalid_subscriber_response" | "upstream_unavailable" | "unknown";

const failureMessages: Record<ExportFailureCode, string> = {
  row_limit_exceeded: "More subscribers match than the row limit allows. Narrow the filters or raise the row limit; nothing was truncated.",
  rate_limited: "Substack rate limited the export beyond its retry budget, or asked for a longer wait than allowed. Try again later.",
  authentication: "Substack rejected the session. Refresh it with substack-mcp login and check with doctor --json --check-auth.",
  reauthentication_required: "Substack wants a confirm-it's-you code before subscriber reads. Run substack-mcp login --subscriber-access, then run the export again.",
  deadline_exceeded: "The export exceeded its time budget before every page was read and written.",
  cancelled: "The export was cancelled before it finished.",
  inconsistent_snapshot: "The subscriber list changed while it was being read (count drift, or rows shifting between pages). Run the export again.",
  filter_rejected: "Substack rejected the export filters.",
  filter_not_honored: "Returned rows contradicted the requested filters.",
  invalid_subscriber_response: "A subscriber page was malformed or outside the response contract.",
  upstream_unavailable: "Substack returned server errors or timed out beyond the retry budget.",
  unknown: "The export failed for an unclassified reason.",
};

/** Messages are static: upstream text, filters and subscriber values are never included. */
export class SubscriberExportError extends Error {
  constructor(public code: ExportFailureCode, public pagesRead: number, public rowsRead: number, public status?: number) {
    super(failureMessages[code]);
    this.name = "SubscriberExportError";
  }
}

type SearchResult = Awaited<ReturnType<SubscriberService["search"]>>;
export type ExportRow = SearchResult["subscribers"][number];
/** `sleep` receives the caller's signal when there is one, so a cancelled wait can release its timer. */
export interface ExportDeps { sleep: (ms: number, signal?: AbortSignal) => Promise<void>; now: () => number; pageSize?: number }
export interface ExportProgress { pages: number; rows: number; total_matching: number }
export interface ExportOptions {
  beforeRequest?: () => void;
  filters?: ExportFilters;
  include: ExportInclude[];
  /** Aborts an in-flight request or wait; the run then fails as `cancelled` and returns nothing. */
  signal?: AbortSignal;
  /** Called after each verified page with counts only. Errors it throws are ignored. */
  onPage?: (progress: ExportProgress) => void;
}
export interface ExportVerification { overlap_checks: number; total_matching_stable: true; duplicate_ids: 0; rows_equal_total: true }
export interface ExportResult {
  rows: ExportRow[]; total_matching: number; pages: number; retries: number; duration_ms: number; deadline_at: number; verification: ExportVerification;
}

function retryAfterMs(value: string | undefined, now: number): number | undefined {
  if (value === undefined) return undefined;
  if (/^\d{1,10}$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** Rejects with `onAbort()` as soon as `signal` aborts; the abort listener is always removed. */
async function abortable<T>(operation: Promise<T>, signal: AbortSignal | undefined, onAbort: () => Error): Promise<T> {
  if (!signal) return operation;
  let detach = () => {};
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      const abort = () => reject(onAbort());
      if (signal.aborted) abort();
      else { signal.addEventListener("abort", abort, { once: true }); detach = () => signal.removeEventListener("abort", abort); }
    })]);
  } finally { detach(); }
}

/** Runs `operation` with a signal that aborts, and a result that rejects, once `ms` elapse or `external` aborts. */
async function withinDeadline<T>(operation: (signal: AbortSignal) => Promise<T>, ms: number, onTimeout: () => Error,
  external: AbortSignal | undefined, onCancel: () => Error): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const stop = (error: Error) => { controller.abort(error); return error; };
  try {
    return await abortable(Promise.race([operation(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(stop(onTimeout())), ms);
    })]), external, () => stop(onCancel()));
  } finally { clearTimeout(timer); }
}

/**
 * Read every matching subscriber through the verified subscriber-stats search,
 * oldest first so new signups land after the cursor. Each page after the first
 * re-reads the previous page's last row; if that anchor moved, rows shifted and
 * the read fails. Best effort: offsetting changes before the cursor (one removal
 * plus one older insertion between two page reads) are not detectable. Fails
 * closed: no partial result is returned on any error, detected drift, limit or cancellation.
 */
export async function collectSubscriberExport(
  search: (input: SubscriberSearchInput, request: { signal: AbortSignal }) => Promise<SearchResult>, options: ExportOptions, budget: ExportBudget, deps: ExportDeps,
): Promise<ExportResult> {
  const pageSize = Math.max(2, deps.pageSize ?? EXPORT_PAGE_SIZE);
  const started = deps.now();
  const rows = new Map<number, ExportRow>();
  let offset = 0, pages = 0, retries = 0, duplicates = 0, overlapChecks = 0;
  let firstTotal: number | undefined, lastTotal = 0, drifted = false, anchor: number | undefined;
  const fail = (code: ExportFailureCode, status?: number) => new SubscriberExportError(code, pages, rows.size, status);
  const cancelled = () => fail("cancelled");
  const wait = async (ms: number) => {
    if (options.signal?.aborted) throw cancelled();
    if (deps.now() - started + ms > budget.maxDurationMs) throw fail("deadline_exceeded");
    // A signal-aware sleep can reject with its own AbortError before abortable() settles; either way it is a cancellation.
    try { await abortable(options.signal ? deps.sleep(ms, options.signal) : deps.sleep(ms), options.signal, cancelled); }
    catch (error) { throw options.signal?.aborted ? cancelled() : error; }
  };
  while (true) {
    if (options.signal?.aborted) throw cancelled();
    options.beforeRequest?.();
    const remaining = budget.maxDurationMs - (deps.now() - started);
    if (remaining <= 0) throw fail("deadline_exceeded");
    let page: SearchResult;
    try {
      page = await withinDeadline(signal => search({ ...options.filters, include: options.include, sort: "created_asc", limit: pageSize, offset }, { signal }),
        remaining, () => fail("deadline_exceeded"), options.signal, cancelled);
    } catch (error) {
      if (options.signal?.aborted) throw cancelled();
      if (error instanceof SubscriberExportError) throw error;
      if (error instanceof SubscriberSearchError) throw fail(error.code);
      if (error instanceof ResponseError) throw fail("invalid_subscriber_response");
      if (!(error instanceof SubstackAPIError)) throw fail("unknown");
      const status = error.statusSource === "http" ? error.statusCode : undefined;
      if (error instanceof AuthenticationError && error.reason === "reauthentication_required") throw fail("reauthentication_required", status);
      if (status === 401 || status === 403) throw fail("authentication", status);
      const transient = status === 429 || (status !== undefined && status >= 500) || error.statusCode === 408;
      if (!transient) throw fail("unknown", status);
      const exhausted = status === 429 ? "rate_limited" : "upstream_unavailable";
      if (retries >= budget.maxRetries) throw fail(exhausted, status);
      const requested = status === 429 ? retryAfterMs(error.retryAfter, deps.now()) : undefined;
      const delay = requested ?? budget.pageDelayMs * 2 ** (retries + 1);
      if (delay > budget.maxRetryAfterMs) throw fail(exhausted, status);
      retries++;
      await wait(delay);
      continue;
    }
    pages++;
    firstTotal ??= page.total_matching;
    lastTotal = page.total_matching;
    if (lastTotal !== firstTotal) drifted = true;
    if (lastTotal > budget.maxRows) throw fail("row_limit_exceeded");
    if (anchor !== undefined) {
      if (page.subscribers[0]?.subscription_id !== anchor) throw fail("inconsistent_snapshot");
      overlapChecks++;
    }
    const fresh = anchor === undefined ? page.subscribers : page.subscribers.slice(1);
    for (const row of fresh) {
      if (rows.has(row.subscription_id)) duplicates++;
      else rows.set(row.subscription_id, row);
    }
    try { options.onPage?.({ pages, rows: rows.size, total_matching: lastTotal }); } catch { /* Progress never changes the export. */ }
    if (!page.has_more) break;
    if (fresh.length === 0) throw fail("invalid_subscriber_response");
    anchor = page.subscribers.at(-1)!.subscription_id;
    offset = page.next_offset! - 1;
    await wait(budget.pageDelayMs);
  }
  if (drifted || duplicates > 0 || rows.size !== lastTotal) throw fail("inconsistent_snapshot");
  return {
    rows: [...rows.values()], total_matching: lastTotal, pages, retries, duration_ms: deps.now() - started, deadline_at: started + budget.maxDurationMs,
    verification: { overlap_checks: overlapChecks, total_matching_stable: true, duplicate_ids: 0, rows_equal_total: true },
  };
}

/** Per selected column that can be null, how many rows had no value (written as a blank cell). Counts only. */
export function nullCells(rows: readonly ExportRow[], columns: readonly ExportColumn[]): Partial<Record<ExportColumn, number>> {
  const counts: Partial<Record<ExportColumn, number>> = {};
  for (const column of columns) {
    if (neverNull.has(column)) continue;
    counts[column] = rows.reduce((n, row) => n + ((row as Record<string, unknown>)[column] == null ? 1 : 0), 0);
  }
  return counts;
}

/**
 * RFC 4180 quoting plus a spreadsheet formula guard for text cells: a text cell
 * starting with = + - @, a tab, CR or LF, or whitespace before one of = + - @,
 * gets a leading apostrophe. Numbers and booleans are written as-is.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (typeof value === "string" && /^(?:[=+\-@\t\r\n]|\s+[=+\-@])/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows: readonly ExportRow[], columns: readonly ExportColumn[]): string {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map(column => csvCell((row as Record<string, unknown>)[column])).join(","));
  return lines.join("\r\n") + "\r\n";
}
