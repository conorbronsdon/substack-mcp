# Export subscribers to a local CSV

Status: **experimental** (#249, building on the #148 prototype). The export has
only been exercised against synthetic fixtures. It reads the same live-verified
`subscriber-stats` search as `search_subscribers`, but a full multi-page run has
not been verified against a live publication. The reasoning behind each decision is in
the [design notes](subscriber-export-design.md).

A publication owner can copy every subscriber that matches a set of filters,
including email addresses, into one CSV file on their own computer. The two
entry points share one implementation:

- the local CLI command `substack-mcp subscribers export`;
- the opt-in `export_subscribers` tool, available only on a **local stdio** MCP
  server. The HTTP transport never offers it.

Neither entry point prints subscriber rows, returns them to an assistant or
writes them to a log. The only output is a summary with counts, the columns,
the file path and the stated purpose.

## Before you export: consent and purpose

The file contains personal data you are responsible for under Substack's terms
and the law that applies to you and your subscribers. Export only what the
purpose needs: use filters to narrow the rows and `--columns` to limit the
fields. Delete the file when the purpose is complete.

Every run needs three explicit acts:

1. The operator enables the feature: `SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1`
   (exactly `1`). The MCP tool additionally needs both `SUBSTACK_SUBSCRIBER_EXPORT_TOOL=1` and a private `SUBSTACK_SUBSCRIBER_EXPORT_DIR`. On Windows check the folder permissions yourself. Keep the directory and its parents under your control throughout the export.
2. Per run, the owner confirms that the file will contain subscriber personal
   data: `--confirm-subscriber-pii` (CLI) or `confirm_subscriber_pii: true` (MCP).
3. Per run, the owner states the purpose: `--purpose` / `purpose`, 1–200
   printable characters. It is echoed in the summary for your own records and is
   not written into the CSV.

Missing any one stops the run before any request. An assistant can fill in the
MCP arguments itself. The tool description tells it to call only on the owner's
explicit request, but you are the real gate: enable the tool only on clients
that ask before running a tool, and review each call.

Subscriber reads need a session that has passed Substack's "Confirm it's you"
step-up. If a run fails with `reauthentication_required`, run
`substack-mcp login --subscriber-access` and try again
([details](subscriber-step-up.md)).

## CLI

```bash
SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1 substack-mcp subscribers export \
  --output ~/private/exports/paid-2026.csv \
  --purpose "Reconcile paid list with accounting" \
  --confirm-subscriber-pii \
  --types paid --created-on-or-after 2026-01-01 \
  --columns user_email_address,subscription_interval,created_at,revenue
```

| Option | Meaning |
| --- | --- |
| `--output <file.csv>` | Required. The CSV to create (never stdout) |
| `--purpose <text>` | Required. Why the file exists |
| `--confirm-subscriber-pii` | Required consent flag |
| `--types free,paid,comp` | Subscription types (any combination) |
| `--activity-min 0-5`, `--activity-max 0-5` | Activity rating bounds, inclusive |
| `--created-on-or-after YYYY-MM-DD` | Created on or after this date |
| `--created-before YYYY-MM-DD` | Created before the start of this date (exclusive; Substack's day-boundary timezone is not verified) |
| `--search <text>` | Substack's name/email search. Only its presence is echoed in the summary, never the term |
| `--columns <list>` | Columns to write, in this order (see below) |
| `--include <groups>` | Shorthand that adds `activity_rating`, `created_at`, `flags` or `revenue` to the default columns. Use either this or `--columns` |
| `--max-rows 1-100000` | Default 10,000. If more rows match, the run fails; it never truncates |
| `--max-minutes 1-120` | Default 30. Time budget for the whole run |
| `--force` | Replace an existing file at `--output` |
| `--publication <key>` | Required when several publications are configured |
| `--list-columns` | Use alone to print the column catalog offline (no flag or credentials needed) |

Filters behave exactly like `search_subscribers` ([subscriber contract](subscribers.md#segmentation)),
including the checks that fail a run as `filter_not_honored` when returned rows
contradict a filter.

## MCP tool (local stdio only)

Add all three variables to the server's environment and restart it:

```json
{
  "env": {
    "SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT": "1",
    "SUBSTACK_SUBSCRIBER_EXPORT_TOOL": "1",
    "SUBSTACK_SUBSCRIBER_EXPORT_DIR": "/example/private/exports"
  }
}
```

`export_subscribers` takes the same filters as `search_subscribers`
(`subscription_types`, `activity_rating_min`/`max`, `created_on_or_after`,
`created_before`, `search`) plus `output`, `purpose`, `confirm_subscriber_pii`,
`columns`, `max_rows` and `max_minutes`. With several publications a
`publication` key is required. Its differences from the CLI:

- A `directory_changed` error means the directory identity or access check failed. Check the original folder for temporary files and verify its permissions before restarting the server.
- Set `SUBSTACK_SUBSCRIBER_EXPORT_DIR` to an existing private directory with its full normalized path, no trailing separator. Use mode 0700 on macOS and Linux. On Windows, restrict inherited access to yourself. Use a local folder outside synced storage.
- `output` must be an **absolute** path to a new .csv file directly in that directory. The server's working directory is not
  something the owner can see, so relative paths are refused.
- The result is the summary as structured content. It never contains rows, and
  the assistant should not open the file afterwards.
- If the client sends a progress token, the server reports progress after each
  verified page: rows read so far and the total count, nothing else.
- Cancelling the call aborts the in-flight request. Nothing is written.
- One export runs at a time per server. A second call returns `export_in_progress`.
- Large lists take minutes (under 50 rows per second). Some clients time out
  long tool calls. A client that resets its timeout on progress copes best. Otherwise, use the CLI.

The tool's annotations are `readOnlyHint: false` (it writes a file),
`destructiveHint: true` (treat private exports as sensitive), `idempotentHint: false`
and `openWorldHint: true` (the tool reads Substack).
With [agent feedback](agent-feedback.md) enabled, the call log records only the tool name,
optional intent, outcome and duration, as for every tool.

## Columns

Default: `user_email_address`, `subscription_id`, `subscription_interval`.

| Column | Contents | Can be blank |
| --- | --- | --- |
| `user_email_address` | Email address, lower-cased | No |
| `subscription_id` | Substack subscription ID | No |
| `subscription_interval` | `free`, or the paid billing interval Substack reports | Yes |
| `activity_rating` | **Engagement**: Substack's 0–5 activity rating | Yes |
| `created_at` | Subscription creation time, ISO 8601 as returned | Yes |
| `revenue` | Total revenue Substack attributes to the subscriber | Yes |
| `is_comp`, `is_founding`, `is_gift`, `is_free_trial` | Subscription flags (`true`/`false`) | Yes |

`activity_rating` and `revenue` are the per-subscriber engagement and value
metrics this source returns. Any subset, in any order, is allowed, including
leaving the email column out. Rows are still verified by subscription ID.

**Unavailable and blank are different.**

- A **blank cell** means Substack returned no value for that subscriber. The
  summary's `null_cells` reports how many rows were blank in each selected
  column, so you can tell "unknown" from zero or false without opening the file.
- An **unavailable column** is refused before any request with
  `column_unavailable`, and each name is listed with a reason. A column is never
  written as an empty placeholder.
  - `excluded_by_policy`: `name`, `user_name`, `photo_url`, `user_photo_url`,
    `user_id`, `is_subscribed`. Substack returns some of these, but this project
    never projects them. `is_subscribed` means paid-content access, not membership.
  - `not_in_verified_source`: `emails_received`, `opens`, `open_rate`, `clicks`,
    `click_rate`, `last_opened_at`, `last_clicked_at`, `country`, `source`. Per-subscriber
    email engagement and attribution are not part of the verified subscriber-stats
    search. Use Substack's dashboard export for those.

Any other unrecognized name fails as `invalid_arguments`. Unrecognized names are
echoed in `unknown_columns` only if they look like column identifiers.

## Where the file goes

- **Local disk only.** UNC shares (`\\host\share`), extended and device paths
  (`\\?\UNC\…`, `\\.\…`) and `//host/share` are refused before any request.
  Mapped drive letters, network mounts and synced folders (OneDrive, Dropbox,
  iCloud Drive, Google Drive) look like ordinary local paths and cannot be
  detected. Choose a private folder that is not synced or shared. Otherwise
  the subscriber list is copied to that service.
- **Permissions.** On POSIX systems the file and its temporary copy are owner-only
  (mode `0600`). On Windows both inherit the folder's access rules, so pick a folder
  only your account can read.
- **No overwrite by default.** An existing file is never replaced without
  `--force` on the CLI (MCP always requires a new file), and directories and symbolic links are never replaced.
  The destination is checked before any request.
- **All or nothing.** The CSV is written to a same-directory temporary file and
  published atomically only after every page has been read and verified. The
  only failure that can leave a file is `write_failed`, and it reports
  `file_written`. If cleanup fails, a temporary file can remain in the output folder. Check for it.
- The CLI creates missing parent folders. MCP requires an existing configured folder.

## Opening the file in a spreadsheet

- The file is UTF-8 CSV with a header row and CRLF line endings (RFC 4180 quoting).
- **Formula injection guard.** A text cell that starts with `=`, `+`, `-`, `@`, a
  tab, CR or LF, or with whitespace followed by one of `= + - @`, gets a leading
  `'`, so spreadsheet apps show it as text instead of running it. Email addresses
  can legitimately start with `+` or `-`, so such an address appears as
  `'+name@example.org`. Strip the leading apostrophe before importing the file
  into another email provider. Numbers and `true`/`false` are written unchanged.
- Import the file instead of double-clicking it when you can (for example, Excel's
  Data › From Text/CSV, choosing UTF-8). Double-clicking can mangle non-ASCII
  characters and turn `created_at` into the app's own date format.
- A spreadsheet app can write autosave or recovery copies elsewhere on disk.
  Delete those too when you delete the export.

## Completeness and verification

Rows are read oldest-first, 50 per page, about one page per second. Each page
after the first starts one row early. That row (the anchor) must match the last
row of the previous page. The run fails as `inconsistent_snapshot`, writing
nothing, when:

- an anchor moved (rows shifted between pages);
- Substack's matching count changed during the run;
- a subscription ID appeared twice;
- the final row count differs from the count Substack reported.

The summary's `verification` records the passed checks (`overlap_checks`,
`total_matching_stable`, `duplicate_ids`, `rows_equal_total`). Completeness
is still **best effort** (`completeness: "best_effort"`): a removal and an
older insertion between two page reads can cancel out and go undetected.
Export during a quiet period, and compare `rows` with the dashboard count when
completeness matters. Dashboard data can also lag recent signups.

## Failed or delayed exports

The CLI reports export failures as JSON on stderr. The MCP SDK can reject
invalid inputs before starting the tool, including missing consent or publication,
out-of-range values, and unknown arguments. These validation errors follow
the client protocol and may contain input details. No export starts in that case.

After validation, the MCP handler returns an error result with JSON text.
Both interfaces report `code`, `file_written` and `message`. `pages_read` and HTTP status are
optional. Directory and filesystem failures can omit the page count even after
reads. CLI metadata and exit codes do not apply to MCP errors. The MCP tool
also reports `export_in_progress` if another export is active. The table covers
both interfaces. Exit codes apply only to the CLI.

| Code | What happened | What to do |
| --- | --- | --- |
| `export_disabled` | Feature flag not set | Set `SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1` |
| `invalid_arguments` | Missing consent, purpose or output; bad filter (`fields` names it); unknown column; MCP path that is relative, outside the configured folder, or missing the .csv extension | Fix the arguments |
| `column_unavailable` | A requested column cannot be exported | See `unavailable_columns` |
| `output_unavailable` / `network_output` | Destination exists, isn't a regular file, or is a network path | Choose another local path, or `--force` (CLI only) |
| `publication_required` / `configuration` | No publication selected, or credentials could not load | `substack-mcp doctor --json` |
| `authentication` | Session rejected | `substack-mcp login` |
| `reauthentication_required` | Substack wants a confirm-it's-you code | `substack-mcp login --subscriber-access` |
| `rate_limited` / `upstream_unavailable` | 429s or server errors beyond 3 retries, or a `Retry-After` over 120 s | Try again later |
| `deadline_exceeded` | The time budget ran out, including a page that arrived late or a slow write | Narrow filters or raise `--max-minutes` |
| `cancelled` | The MCP call was cancelled | Run again |
| `row_limit_exceeded` | More rows match than the row limit | Narrow filters or raise the limit |
| `inconsistent_snapshot` | The list changed during the read | Run again during a quiet period |
| `filter_rejected` / `filter_not_honored` / `invalid_subscriber_response` | Substack refused the filters or answered outside the contract | Simplify filters; report persistent cases |
| `export_in_progress` | Another MCP export is running in this server | Wait for it |
| `directory_changed` | MCP directory check failed before a page or write | Check the original folder for temporary files and verify access before restarting |
| `unknown` | Unexpected failure | Check configuration before retrying |
| `write_failed` | Writing or cleaning up the CSV failed | Check `file_written` and the folder for a temporary file |

Retries only cover reads (429, 5xx, timeouts) and follow the budgets above. An
authentication or step-up failure is never retried. Rows already read are
discarded with process memory on any failure.

## Limitations

- Experimental: the flag, column names and summary fields can still change.
- A large multi-page run against a live publication has not been verified yet.
  Neither has Substack's sort stability for subscribers with equal creation timestamps.
- Per-subscriber opens, clicks and attribution are unavailable from this source.
- Substack's asynchronous dashboard export is not used (see the design notes).
