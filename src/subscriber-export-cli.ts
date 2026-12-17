import { setTimeout as delay } from "node:timers/promises";
import { resolvePublications, resolveSelectedPublications } from "./auth/resolve-publications.js";
import { SubstackClient } from "./api/client.js";
import {
  COLUMN_DESCRIPTIONS, ColumnSelectionError, DEFAULT_EXPORT_BUDGET, DEFAULT_EXPORT_COLUMNS, EXPORT_COLUMNS, EXPORT_INCLUDE, EXPORT_MAX_MINUTES, EXPORT_MAX_ROWS,
  SUBSCRIBER_EXPORT_FLAG, UNAVAILABLE_COLUMNS, exportColumns, resolveColumns, validateExportFilters,
  type ExportColumn, type ExportDeps, type ExportFilters, type ExportInclude,
} from "./api/subscriber-export.js";
import { cleanPurpose, exportToFile, failure, preflightOutput, type ExportFailure } from "./subscriber-export-run.js";

const command = "subscribers export";
export const usage = `Usage: ${SUBSCRIBER_EXPORT_FLAG}=1 substack-mcp subscribers export --output <file.csv> --purpose <text> --confirm-subscriber-pii
         [--types free,paid,comp] [--activity-min 0-5] [--activity-max 0-5] [--created-on-or-after YYYY-MM-DD] [--created-before YYYY-MM-DD] [--search <text>]
         [--columns <list> | --include activity_rating,created_at,flags,revenue] [--max-rows 1-${EXPORT_MAX_ROWS}] [--max-minutes 1-${EXPORT_MAX_MINUTES}] [--force] [--publication key]
       substack-mcp subscribers export --list-columns
Experimental. Writes subscriber email addresses (personal data) to one local CSV file (owner-only on POSIX; on Windows it inherits the folder's access rules); nothing is printed or sent anywhere else.
Network destinations (\\\\host\\share, \\\\?\\UNC\\..., //host/share) are refused; mapped drives and network mounts cannot be detected, so pick a local disk.
Filters match search_subscribers. --columns picks and orders columns (default ${DEFAULT_EXPORT_COLUMNS.join(",")}); --list-columns shows what is available and what is not, offline.
Reads matching rows oldest-first through the subscriber-stats search, one overlapping page of 50 per second by default. Completeness is best effort:
it writes nothing if any page fails, it detects the list changing during the read, the time budget runs out, or more rows match than --max-rows
(default ${DEFAULT_EXPORT_BUDGET.maxRows}). The summary on stdout includes the file path, purpose, columns and counts. Subscriber rows stay in the CSV.
See docs/subscriber-export.md.`;

interface Options { output: string; purpose: string; force: boolean; publication?: string; maxRows: number; maxMinutes: number; filters: ExportFilters; columns: ExportColumn[] }

class ArgumentError extends Error {
  constructor(public extra: Partial<ExportFailure> = {}, public code = "invalid_arguments") { super(code); }
}

function list<T extends string>(value: string, allowed: readonly T[]): T[] {
  const items = value.split(",");
  if (items.some(item => !(allowed as readonly string[]).includes(item)) || new Set(items).size !== items.length) throw new ArgumentError();
  return items as T[];
}
function bounded(value: string, min: number, max: number): number {
  if (!/^\d{1,9}$/.test(value) || Number(value) < min || Number(value) > max) throw new ArgumentError();
  return Number(value);
}

function parse(args: string[]): Options {
  const options: Partial<Options> = { force: false, maxRows: DEFAULT_EXPORT_BUDGET.maxRows, maxMinutes: DEFAULT_EXPORT_BUDGET.maxDurationMs / 60_000 };
  const filters: ExportFilters = {};
  let confirmed = false, include: ExportInclude[] | undefined, columns: string[] | undefined, purpose: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new ArgumentError();
    seen.add(flag);
    if (flag === "--force") { options.force = true; continue; }
    if (flag === "--confirm-subscriber-pii") { confirmed = true; continue; }
    const value = args[++i];
    if (value === undefined || value.startsWith("--")) throw new ArgumentError();
    if (flag === "--output") options.output = value;
    else if (flag === "--purpose") purpose = value;
    else if (flag === "--publication" && value.length <= 128) options.publication = value;
    else if (flag === "--types") filters.subscription_types = list(value, ["free", "paid", "comp"] as const);
    else if (flag === "--activity-min") filters.activity_rating_min = bounded(value, 0, 5);
    else if (flag === "--activity-max") filters.activity_rating_max = bounded(value, 0, 5);
    else if (flag === "--created-on-or-after") filters.created_on_or_after = value;
    else if (flag === "--created-before") filters.created_before = value;
    else if (flag === "--search") filters.search = value;
    else if (flag === "--include") include = list<ExportInclude>(value, EXPORT_INCLUDE);
    else if (flag === "--columns") columns = value.split(",");
    else if (flag === "--max-rows") options.maxRows = bounded(value, 1, EXPORT_MAX_ROWS);
    else if (flag === "--max-minutes") options.maxMinutes = bounded(value, 1, EXPORT_MAX_MINUTES);
    else throw new ArgumentError();
  }
  if (include && columns) throw new ArgumentError({ fields: ["columns", "include"] });
  if (!confirmed) throw new ArgumentError({ fields: ["confirm-subscriber-pii"] });
  if (!options.output || options.output === "-") throw new ArgumentError({ fields: ["output"] });
  options.purpose = cleanPurpose(purpose);
  if (!options.purpose) throw new ArgumentError({ fields: ["purpose"] });
  const validated = validateExportFilters(filters);
  if (!validated.ok) throw new ArgumentError({ fields: validated.fields });
  options.filters = validated.filters;
  try { options.columns = columns ? resolveColumns(columns) : exportColumns(include ?? []); }
  catch (error) {
    if (!(error instanceof ColumnSelectionError)) throw error;
    throw new ArgumentError({ unknown_columns: error.unknown, unavailable_columns: error.unavailable },
      error.unknown.length ? "invalid_arguments" : "column_unavailable");
  }
  return options as Options;
}

/** Offline column catalog: what the export can write, and named columns it refuses and why. */
export function columnCatalog() {
  return {
    default: DEFAULT_EXPORT_COLUMNS,
    available: EXPORT_COLUMNS.map(column => ({ column, description: COLUMN_DESCRIPTIONS[column], can_be_blank: !["user_email_address", "subscription_id"].includes(column) })),
    unavailable: Object.entries(UNAVAILABLE_COLUMNS).map(([column, reason]) => ({ column, reason })),
  };
}

const defaultDeps: ExportDeps = { sleep: ms => delay(ms), now: () => Date.now() };

/**
 * Local CLI: subscriber rows go to one local file and never to stdout, stderr or logs.
 * The opt-in stdio tool in subscriber-export-tool.ts shares the same run (subscriber-export-run.ts).
 */
export async function runSubscriberExport(
  args: string[], load: () => ReturnType<typeof resolvePublications> | Promise<ReturnType<typeof resolvePublications>> = resolveSelectedPublications,
  io = { out: (text: string) => console.log(text), error: (text: string) => console.error(text) },
  env: NodeJS.ProcessEnv = process.env, deps: ExportDeps = defaultDeps,
): Promise<number> {
  const reject = ({ ok: _ok, exit, message, ...rest }: ExportFailure) => {
    io.error(JSON.stringify({ format_version: 1, ok: false, command, ...rest, message })); return exit;
  };
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) { io.out(usage); return 0; }
  if (args.length === 1 && args[0] === "--list-columns") { io.out(JSON.stringify({ format_version: 1, ok: true, command, ...columnCatalog() })); return 0; }
  if (env[SUBSCRIBER_EXPORT_FLAG] !== "1") return reject(failure("export_disabled", 2, `Subscriber export is experimental. Set ${SUBSCRIBER_EXPORT_FLAG}=1 to enable it. No request was made.`));
  let options: Options;
  try { options = parse(args); }
  catch (error) {
    const { code, extra } = error instanceof ArgumentError ? error : new ArgumentError();
    const message = code === "column_unavailable"
      ? "Some requested columns cannot be exported; see unavailable_columns and run --list-columns. No request was made."
      : usage;
    return reject(failure(code, 2, message, extra));
  }
  const target = await preflightOutput(options.output, options.force);
  if (!target.ok) return reject(target);
  let publications;
  try { publications = await load(); } catch { return reject(failure("configuration", 1, "Credential or publication configuration could not be loaded. No request was made.")); }
  const selected = options.publication ? publications.find(p => p.key === options.publication) : publications.length === 1 ? publications[0] : undefined;
  if (!selected) return reject(failure("publication_required", 2, "Select a configured --publication key; required when multiple publications are configured."));
  let client: SubstackClient;
  try { client = new SubstackClient(selected.publicationUrl, selected.sessionToken, selected.userId, env.SUBSTACK_USER_AGENT, Number(env.SUBSTACK_REQUEST_TIMEOUT_MS) || undefined); }
  catch { return reject(failure("configuration", 1, "The selected publication's configuration is invalid. Run substack-mcp doctor --json. No request was made.")); }
  const outcome = await exportToFile({ ...options, output: target.path }, selected.key, (input, request) => client.subscribers.search(input, request), deps);
  if (!outcome.ok) return reject(outcome);
  io.out(JSON.stringify({ format_version: 1, ok: true, command, ...outcome.summary }));
  return 0;
}
