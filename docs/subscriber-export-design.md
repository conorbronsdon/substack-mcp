# Design: bulk subscriber export (#148, #249)

Status: **experimental**. The export is off unless
`SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1` is set. #249 added search filters,
column selection, blank-cell counts and an opt-in, stdio-only MCP tool
(`export_subscribers`, which also needs `SUBSTACK_SUBSCRIBER_EXPORT_TOOL=1` and a private `SUBSTACK_SUBSCRIBER_EXPORT_DIR`). It
has only been exercised against synthetic fixtures. Nothing here is a supported
1.x interface until this design is reviewed and live-verified. Usage is in
[Export subscribers to a local CSV](subscriber-export.md).

## Purpose

Creators need a full copy of their list for a few concrete jobs: migrating to
another email provider, a local backup, or a one-off reconciliation (for
example against the calendar-sync consent ledger). `search_subscribers` already
answers segmentation questions one bounded page at a time. Export is a different
operation: it copies the matching subscribers' email addresses onto disk in one
run. Completeness is best effort (see *Pagination and consistency*). The design decisions that #52 deferred are settled below.

## Decisions

| Question (#148) | Decision |
| --- | --- |
| Surface | The local CLI `substack-mcp subscribers export`, and (#249) the opt-in `export_subscribers` tool on a local stdio server only. Both share `src/subscriber-export-run.ts`. The tool returns the same export summary as the CLI, so subscriber rows never enter an assistant's context, transcript or client-side logs. The HTTP transport never registers the tool: a networked server writing files on its host is a different trust model. |
| Explicit consent | Three independent gates: the environment flag, `--confirm-subscriber-pii` / `confirm_subscriber_pii: true` on every run, and a required purpose. The MCP tool needs a second operator flag. Missing any one stops before a request. An assistant can supply the per-call arguments, so the operator flags are the gates the assistant cannot bypass. |
| Stated purpose | `--purpose` / `purpose` (1–200 printable characters) is echoed in the summary so the operator's own audit log records why the file exists. It is not written into the CSV. |
| Projected fields | Default: `user_email_address`, `subscription_id`, `subscription_interval`, the same as `list_subscribers`. `--columns` / `columns` (#249) picks any subset of the `search_subscribers` projection in any order: those three, `activity_rating`, `created_at`, `revenue` and the four flags. `--include` groups stay as a shorthand. Names, photos and user IDs are never projected, even though the upstream rows contain them. |
| Unavailable columns | Known names this export cannot write are refused before any request as `column_unavailable`, each with a reason: `excluded_by_policy` (names, photos, user IDs, `is_subscribed`) or `not_in_verified_source` (per-subscriber opens, clicks, open/click rates, last-open/click times, emails received, country, source). They are never written as blank columns, so a blank cell always means Substack returned null for that row; the summary's `null_cells` counts those per column. |
| Output handling | Local file only, never stdout. The CSV is written with mode `0600` on POSIX (on Windows the file inherits the directory's ACLs, as with draft export) through a same-directory temporary file and published atomically, reusing the draft-export writer. An existing file is never replaced without `--force`; the target is checked before any request. Network destinations (`\\host\share`, `\\?\UNC\…`, `\\.\…` device paths, `//host/share`) are refused before any request as `network_output`. Mapped drive letters and mounted network filesystems (NFS, SMB mounts, synced folders) look like local paths and cannot be detected; the operator must choose a local disk. |
| PII exposure | The CLI success summary on stdout and the MCP result include counts, columns, the destination path and purpose. The client may retain these in its transcript. Keep subscriber details out of paths and purposes. Upstream error text is discarded because it can echo request data. Tests assert that no fixture address appears in any output on success or failure. |
| Bounds | 50 rows per request (the verified maximum); requests overlap by one row, so each later page adds 49. `--max-rows` defaults to 10,000 with a hard cap of 100,000. If more rows match, the run fails as `row_limit_exceeded`; it never truncates silently. |
| Polling budget | See *Upstream surface* below: the prototype does not poll an async job. Its time budget is `--max-minutes` (default 30, maximum 120), checked before every request and every wait. Each request is abandoned when the remaining budget runs out, and the deadline is checked again just before the file is published. The publish itself (one atomic `link` or `rename`) is not interrupted: if that single local call is slow, the export can finish slightly past the budget. The file is still either fully published or absent. |
| Filters | (#249) Every `search_subscribers` filter: types, activity rating bounds, creation-date bounds and the name/email search, validated by the same schema before any request and re-checked against returned rows by the same code. The search term can itself be an address, so summaries echo only `"search": "redacted"`. |
| Cancellation and progress | (#249) Cancelling an MCP call aborts the in-flight request or wait and writes nothing (`cancelled`). With a client progress token, each verified page reports rows read and the total count, and nothing else. One MCP export runs at a time per server (`export_in_progress`). |

## Upstream surface

Two upstream paths exist:

1. **Paged `POST /api/v1/subscriber-stats`.** Live-verified for
   `search_subscribers` in 1.3.0 ([subscriber contract](subscribers.md)): filters,
   `order_by` sorting, offset pagination, 50-row pages, HTTP 400 for unknown
   filters, and rows re-checked against the requested filters.
2. **Substack's dashboard export.** #148 records that the upstream export is
   asynchronous. Its endpoints, job states, CSV columns, download host and
   retention are **not verified** by this project, and it returns whatever columns
   Substack chooses, including fields this server never projects.

The prototype uses path 1. It needs no new endpoint, keeps the projection under
this server's control, and inherits the existing response validation
(`invalid_subscriber_response`, `filter_not_honored`). Path 2 stays a follow-up.
It could be better for very large lists, but it should be adopted only after
read-only live verification of the job lifecycle. It would then need its own
polling budget (interval, maximum polls, overall deadline) and a rule for
dropping columns this server does not project.

## Pagination and consistency

Offset pages are not a snapshot, and the upstream offers no snapshot or cursor
this project has verified. The export sorts `created_asc`
(`order_by: subscription_created_at`), so a new signup normally lands after the
cursor. A removal or unsubscribe before the cursor shifts later rows back, which
would silently skip a subscriber. Counts alone cannot catch it: read A, B, C;
A is removed and H appended; plain offsets then return E, F, G, H and skip D
while the count and unique IDs still check out.

Each request after the first therefore starts one row early and must begin with
the last row of the previous page (the anchor). The prototype fails closed as
`inconsistent_snapshot` when:

- the anchor is not the first row of the next page (rows shifted, as in the
  example above);
- `total_matching` changes on any page compared with the first;
- a `subscription_id` appears on two pages;
- the final row count differs from `total_matching`.

**Completeness is best effort.** Between two page reads, a removal before the
cursor offset by an insertion before the cursor (for example a backdated import
or a row that sorts earlier) leaves the anchor, count and IDs intact, so a row
can still be omitted without detection. The success summary says
`completeness: "best_effort"` and its note repeats this. Read during a quiet
period, and compare the row count with the dashboard, when completeness matters.

Re-running is the remedy for a detected change. Dashboard counts can lag writes
([subscriber contract](subscribers.md)). If lag makes consistent reads rare on
busy lists, revisit this with live evidence; do not weaken it on speculation.

## Rate limits

Substack publishes no rate limits for these unofficial endpoints. The prototype
paces one page per second, so 10,000 rows take about 205 requests and three to
four minutes. Retries are bounded:

- HTTP 429: wait for `Retry-After` (seconds or HTTP date) when present, otherwise
  exponential backoff from the page delay. Up to 3 retries per run, and no single
  wait over 120 seconds. Past either limit the run fails as `rate_limited`.
- HTTP 5xx and client timeouts: the same backoff and budget, then
  `upstream_unavailable`.
- HTTP 401/403: fail immediately as `authentication`. No retry.
- Malformed pages, rejected filters and contradicted filters: fail immediately.

Every request is a read. Retrying cannot cause a side effect.

## Failure modes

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

Only `write_failed` can
leave a file. The writer reports whether it published the CSV, and
`file_written` repeats that: `true` when the CSV was published before the
temporary copy's cleanup failed, `false` otherwise. A file another process
created at the destination after the preflight check makes the exclusive link
fail with `EEXIST` and reports `false`; that file is not this export's. Rows already read are discarded with the process
memory.

| Code | Cause | Exit |
| --- | --- | --- |
| `export_disabled` | Environment flag not set to exactly `1` | 2 |
| `invalid_arguments` | Missing consent, purpose or output; unknown option, group or column; invalid filter (`fields`); `--output -`; MCP path that is relative, outside the configured folder, or missing the .csv extension | 2 |
| `column_unavailable` | A requested column is known but cannot be exported (`unavailable_columns`) | 2 |
| `output_unavailable` | Output exists without `--force` (CLI only), or is a directory or symlink | 2 |
| `network_output` | Output is a UNC, extended-UNC, device or `//host/share` path | 2 |
| `publication_required` | Multiple publications and no `--publication` | 2 |
| `configuration` | Credentials could not be loaded | 1 |
| `row_limit_exceeded` | More matches than `--max-rows` | 1 |
| `rate_limited` / `upstream_unavailable` | Retry budget or maximum wait exceeded | 1 |
| `authentication` | Session rejected | 1 |
| `reauthentication_required` | Substack's step-up 403; run `login --subscriber-access`. Not retried | 1 |
| `deadline_exceeded` | Time budget reached, including a request still pending or a last page that arrived late | 1 |
| `cancelled` | The MCP call was cancelled | 1 |
| `export_in_progress` | Another MCP export is running in this server | 2 |
| `inconsistent_snapshot` | A detected list change during the read | 1 |
| `filter_rejected` / `filter_not_honored` / `invalid_subscriber_response` | Upstream contract violation | 1 |
| `directory_changed` | MCP directory check failed before a page or write. Verify permissions and restart the server. | 1 |
| `write_failed` | Writing or cleaning up the CSV failed; see `file_written` | 1 |
| `unknown` | Anything else | 1 |

A temporary file can remain only if the final cleanup itself fails, as with
draft export; the `write_failed` message tells the operator to check the output
directory.

## Privacy

The file contains personal data the publisher is responsible for under
Substack's terms and applicable law. The prototype:

- never sends subscriber data anywhere except the named file, and refuses network
  paths it can recognize (mapped drives and network mounts cannot be recognized);
- on POSIX, writes the file and its temporary copy owner-only (`0600`); on Windows
  both inherit the folder's ACLs, so the operator should choose a private folder;
- keeps the purpose in the operator's stdout, not in the data file;
- has no telemetry, as with the rest of the package ([PRIVACY.md](../PRIVACY.md)).

The CSV guards spreadsheet formula injection: text cells starting with `=`, `+`,
`-`, `@`, tab, carriage return or line feed, or with whitespace before one of
`= + - @`, get a leading `'`. Valid email addresses can start with `+` or `-`.

## Implementation

- Engine: `src/api/subscriber-export.ts` (`collectSubscriberExport`, column
  catalog, filter validation, CSV encoding), built on `SubscriberService.search`.
- Shared run: `src/subscriber-export-run.ts` (destination preflight, atomic
  write, summary without subscriber rows and failure envelopes).
- CLI: `src/subscriber-export-cli.ts`, routed from `substack-mcp subscribers export`.
- MCP tool: `src/subscriber-export-tool.ts`, registered from `src/index.ts` on
  stdio only.
- Tests: `src/__tests__/subscriber-export.test.ts`, `subscriber-export-write.test.ts`
  and `subscriber-export-tool.test.ts` replay synthetic pages in the
  live-verified response shape from
  `src/__tests__/fixtures/subscriber-export-pages.json`. No live account was
  contacted.

```bash
SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1 substack-mcp subscribers export \
  --output ./free-list.csv --purpose "Migrate free list to new provider" \
  --confirm-subscriber-pii --types free
```

## Before this leaves experimental

1. Maintainer-approved, read-only live run against a test publication. Record only
   counts, page timings and any 429s, never subscriber values. Confirm that
   `order_by: subscription_created_at` is stable for rows with equal timestamps.
2. Decide whether to verify and adopt the async dashboard export for large lists,
   and whether it can supply the `not_in_verified_source` engagement columns.
3. Add the command to `--help` and the operator CLI docs.
4. Revisit the 10,000 default and 100,000 cap with real list sizes.
5. Check how common MCP clients handle long tool calls, progress and cancellation.
