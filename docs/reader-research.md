# Reader research (#248)

Optional, read-only tools for the Substack account you **read** with, as opposed
to the publication you manage. They answer "what do I subscribe to?", "what is
in my inbox, and what have I read or saved?", "what is in my Notes feed?" and
"what does this post say?". They are off by default, local stdio only, and request no mutations.

| Tool | Upstream read (relative to `https://substack.com/api/v1`) | Returns |
| --- | --- | --- |
| `list_reader_subscriptions` | `GET /subscriptions/all/v2?limit&cursor` | Publication ID, name and URL, membership state and subscription date when Substack returns them |
| `list_reader_inbox` | `GET /reader/posts?limit&after` | Inbox posts as title, link, dates and publication, with `read`, `saved` and `archived` state. Never bodies |
| `get_reader_notes_feed` | `GET /reader/feed?tab=for-you&cursor&limit` | One page of the "for-you" feed, projected exactly like `get_profile_feed` |
| `get_reader_post` | `GET /posts/by-id/{id}` | Post metadata; plain body text only with `include_body=true` |

Partial inbox metadata preserves post order and disables date-based continuation. Duplicate or conflicting inbox identities fail the read. Subscription rows require membership data. A publications array alone cannot establish membership. The upstream has_more flag describes later pages, while truncated describes omitted rows on this page.

Each call makes one upstream GET. The tool does not request a read or save mutation. Substack may record the view. A missing continuation flag leaves has_more unknown.

## Setup

Reader research reuses the separate reader credential introduced for
[community writes](community-writes.md). It never uses, or falls back to, a
publication session.

```json
{
  "env": {
    "SUBSTACK_READER_RESEARCH": "1",
    "SUBSTACK_READER_SESSION_TOKEN": "<value of your substack.com substack.sid cookie>",
    "SUBSTACK_READER_USER_ID": "<your numeric account ID>"
  }
}
```

- `SUBSTACK_READER_RESEARCH=1` without both reader variables stops startup with
  an error before the server connects.
- The tools register only on the stdio transport. With `MCP_TRANSPORT=http` the
  flag is ignored and a warning is printed.
- Enabling reader research does **not** enable live community writes; those
  still need `SUBSTACK_EXPERIMENTAL_COMMUNITY_WRITES=1` and per-call consent.
- The user ID is format-checked only. Results reflect whichever account the
  cookie belongs to.

Remove the variables and restart to turn the tools off. Revoke the session in
Substack to invalidate the cookie upstream.

## Credential separation

All four tools use one shared reader transport (`src/api/reader-session.ts`),
also used by `restack`:

- it sends only `substack.sid`, only to `https://substack.com`, only to fixed
  `/api/v1` paths, with no caller-supplied headers;
- JSON redirects are rejected, so the cookie cannot follow one to another host;
- the reader tools hold no publication client, and publication tools and the
  anonymous public-reader tools never receive the reader cookie. Tests in
  `src/__tests__/reader-research.test.ts` assert each direction.

The reader tools have no `publication` parameter, even with several
publications configured. They are not part of the default catalog, the
side-effect registry or the output-contract snapshots.

## Bounds and truncation

- `limit` is 1–50 (subscriptions default 25, inbox and feed default 20).
  Substack controls the real page size and may return fewer rows.
- Upstream responses are capped at 2 MB (lists) and 4 MB (single post) and fail
  with `response_too_large` instead of returning a partial result. Pages with more
  than 200 rows fail with `invalid_upstream_response`.
- If Substack returns more rows than `limit`, the extra rows are dropped and
  reported as `truncated: true` and `omitted_rows`. When continuing with an
  upstream `next_cursor` or `next_after`, those rows may be skipped. If they matter, re-read the
  page with a larger `limit` (at most 50).
- Rows that do not match the expected shape are not guessed at; they are counted
  in `skipped_rows`.
- Note bodies are capped at 4000 characters per item (`body_truncated`).
- `get_reader_post` returns body text only with `include_body=true`. It converts
  the HTML to plain text without fetching anything and caps it at
  `max_body_chars` (500–100000, default 20000), with `body_truncated`. A body too
  complex to convert safely reports `body_status: "too_complex"`.

## Continuation

- Subscriptions and the Notes feed return `next_cursor`. `has_more: null` means
  Substack omitted continuation metadata.
- The inbox returns `next_after` and a `continuation` label:
  - `upstream_cursor`: Substack returned a cursor;
  - `last_item_date_unverified`: no cursor was returned and the page was full or indicated more items,
    so `next_after` is the last returned row's inbox date. This derivation is not
    live-verified and may repeat or skip rows;
  - `none`: no continuation is known. Substack may indicate more rows without providing a usable cursor or inbox date. Stop here even if has_more is true.

## Read and saved state

The post flags `is_viewed` and `is_saved` take priority when returned. Otherwise `read`, `saved` and `archived` come from the inbox item's `seen_at`, `saved_at`
and `archived_at` fields: a timestamp is `true`, an explicit `null` is `false`,
and a missing field is `null` (unknown). `read_at` and `saved_at` carry the
timestamps.

## Access limits and paid content

`get_reader_post` returns only what Substack serves to the reader account. There
is no paywall bypass and no second endpoint. `body_status` is:

- `not_requested`: `include_body` was false;
- `absent`: no body was served;
- `public`: the post's audience is `everyone`;
- `restricted_as_served`: a non-public post. The text may be a preview, or paid
  content this account can access. Keep it for private research and follow the
  publication's terms; do not republish it.

Inbox rows never include bodies.

## Privacy

Subscription lists, inbox state and reading history are sensitive personal
data. Tool results reach your MCP client and, through it, its model provider.
The server stores nothing from these tools. Errors carry static text only:
upstream bodies, URLs and credentials are never echoed.

| Code | Meaning |
| --- | --- |
| `authentication` | Substack rejected the reader session; sign in again and update the token |
| `rate_limited` | Substack returned 429; `retry_after` when provided. No automatic retry |
| `not_found` | 404 for this reader read |
| `invalid_upstream_response` | The response did not match the expected shape, or a post ID did not match |
| `response_too_large`, `redirect_rejected`, `unexpected_html`, `malformed_json`, `timeout` | Transport limits, as for other reads |

## Evidence and limitations

The four paths and the inbox's `posts`, `publications` and `inboxItems` and the
post's `post` and `publication` keys are inferred from source and fixtures. No reader calls were verified live. The other field names
(`items`, `is_saved`, `is_viewed`, `read_progress`, `membership_state`, `seen_at`, `saved_at`, `archived_at`, `nextCursor`,
`more`) are source-inferred and **not live-verified**. Missing fields degrade to
`null` and unmatched rows to `skipped_rows`. A maintainer-approved read-only
probe should confirm the shapes before this leaves the opt-in surface. See the
[reader-session evaluation](reader-sessions.md) for the original risk analysis.

There is no reader login or stored reader profile: the credential comes from
environment variables only, as for `restack`.
