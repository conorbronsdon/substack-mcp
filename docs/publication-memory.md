# Local archive and historical analytics

Use a local stdio server with Node 22.13+ or Node 24 and built-in SQLite
with FTS5. Neither the managing editor nor a voice profile is required.
Set either or both variables in the server environment and restart.

```json
{
  "env": {
    "SUBSTACK_ARCHIVE": "1",
    "SUBSTACK_HISTORY": "1"
  }
}
```

## First sync

Ask your client to run the following MCP calls. Supply the same
`publication` key on each call when multiple publications are configured.
Omit it with one publication.

```text
sync_publication({"limit":20})
search_local_archive({"query":"engineering leadership"})
get_post_history({"post_id":42})
```

Use a returned post ID in place of 42. Sync reads publication context and
one page of the published feed, newest first. It writes only locally. The
default page size is 10 and the maximum is 50. Continue by passing the
returned `next_offset` as `offset` until null. Check `incomplete_page`,
`reported_total` and `feed_capped`. Separate pages can shift during a
sync. Each page commits independently. An upstream failure leaves earlier
pages intact. Repeat from offset zero to refresh recent posts.

## Archive only

`SUBSTACK_ARCHIVE=1` enables `search_local_archive`. By default sync indexes
titles, subtitles and descriptions. To search the text of published posts
too, explicitly request it for each page.

```text
sync_publication({"limit":5,"include_bodies":true})
```

This adds one detail read per post, up to ten. Body extraction parses HTML, decodes entities and skips scripts, styles,
templates, embedded frames and explicitly hidden elements. It does not run
a browser, interpret CSS or follow links. Text may include paywalled material and
may be incomplete. Check `bodies_indexed`. A body over 2,000,000 UTF-16
units, 100,000 HTML nodes or 200 levels of nesting is recorded as unavailable
(null `body_captured`), and the rest of the page is still indexed.
Metadata refreshes retain any
previously indexed text and its original `body_captured` timestamp.
Refreshing bodies replaces that text, including clearing unavailable text.

Search uses SQLite full-text ranking with extra weight on titles. Supply
1–16 words. All words must match. Results include excerpts, links when
available, capture times and index coverage. The default is five hits,
maximum 20. Confirm current details with `get_post` before citing old work.

### Search a publication window

```json
{
  "query": "engineering leadership",
  "published_from": "2026-01-01",
  "published_before": "2026-04-01",
  "order": "newest",
  "metadata_only": true,
  "limit": 5
}
```

Supply either or both UTC dates. The first is inclusive and the second
exclusive. They refer to publication time, independent of capture dates.
Choose `relevance` (default), `newest` or `oldest`. Ties use post ID.
For another page repeat the same query and filters, passing `next_offset`
as `offset`. Stop when it is null. A sync between calls can shift results.

`coverage` describes the whole index. `total_matches` counts only hits for
the active filters. `metadata_only` limits matching and excerpts to titles,
subtitles and descriptions even if post bodies were indexed. It does not
erase stored text or restrict another client's access. Metadata can still
contain sensitive details.

## History only

`SUBSTACK_HISTORY=1` enables `get_post_history`. Each explicit sync appends
one observation per returned post. Run another sync covering the same posts
later to measure changes. No historical data is reconstructed. The tool
returns the newest 30 observations by default, up to 100, with the newest
minus oldest returned values for views, sends, opens, signups and subscribes.
Missing endpoint counts yield null deltas. Zero and negative changes are
preserved. These published-feed totals can differ from email statistics.
History alone stores post IDs, timestamps and counts without titles or text.

### Which posts changed most?

```text
compare_publication_history({"start":"2026-01-01T00:00:00Z","end":"2026-02-01T00:00:00Z","metric":"subscribes","limit":10})
```

Use ISO timestamps with offsets. Start is inclusive, end exclusive. This
reads the local database only. Choose views (default), sent, opened, signups
or subscribes. For each synced post the tool compares the first and last
captures inside the window. A single observation and a missing endpoint are
reported separately. Neither contributes to the sum. With no eligible pairs
the total is null. Negative changes can reflect revised counts.

Rows are ordered by absolute change with post ID breaking ties. The limit
(1–50) applies only to the evidence rows. The total and coverage include all
observed posts in the window. Check each row's actual capture times. Two
posts can have different observation periods. The result cannot establish
publication-wide growth or explain why a count changed.

## Failure codes

A failed call returns JSON `{"code": …, "message": …}` and commits nothing.
Messages never include paths, publication keys or upstream detail.

| Code | Meaning |
|---|---|
| `publication_changed` | The store is bound to a different publication ID than Substack now returns. Use a separate private MCP home, or reset as described below. |
| `newer_sync_committed` | A later sync already committed a post on this page. Run the sync again. |
| `concurrent_sync` | An observation with history enabled already exists for this post and millisecond, or the database is locked. Retry after a brief pause. |
| `storage_not_private` | The memory directory or file isn't owner-only, or isn't a regular directory or file. |
| `fts5_unavailable` | This Node build's SQLite lacks FTS5. Use a supported Node version or unset `SUBSTACK_ARCHIVE`. |
| `invalid_input` | `include_bodies` was requested with a `limit` above 10. |
| `sync_failed`, `archive_unavailable`, `comparison_unavailable`, `history_unavailable` | Any other failure of that tool, such as an upstream read error, an invalid feed or an invalid query. |

## Storage and removal

Both features use the same private SQLite file per configured publication
key, origin and user ID under `~/.substack-mcp/memory/` (or
`$SUBSTACK_MCP_HOME/memory/`). The sync checks the host and binds the
database to the returned publication ID. Configured user IDs do not prove
account identity. Use a different private MCP home for each trust boundary.
Offline reads do not revalidate current access. SQLite files are unencrypted.
The owner-only permission checks (0700 directory, 0600 file) apply on macOS
and Linux; on Windows the files inherit the folder's access rules.
No subscriber list, drafts, comments, credentials or voice files are copied
into this database.

There is no scheduler, automatic pruning or deletion reconciliation.
Disabling either setting hides its tools and leaves its data on disk.
To reset all local archive and analytics data, stop the server and remove
only the `memory` subdirectory. Keep the rest of the MCP home intact.
