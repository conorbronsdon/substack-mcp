# Operator CLI and diagnostics

Configuration, credentials and client setup are in the [README](../README.md#setup).

Use `profiles` for named publication sessions. For a Write Like Me writing
profile, use `substack-mcp voice list` and
`substack-mcp voice config --register newsletter`. Both work offline.
See [voice setup](editorial.md) for project files and multiple publications.

The examples call the `substack-mcp` command directly. A local
`npm install @conorbronsdon/substack-mcp` does not put it on your `PATH`, so
either install it globally (`npm install -g @conorbronsdon/substack-mcp`) or
prefix each command with `npx @conorbronsdon/substack-mcp`, for example
`npx @conorbronsdon/substack-mcp status --json`. Use the scoped name: the
unscoped `substack-mcp` package on npm is a different project, and
`npx substack-mcp` downloads and runs it when this package is not installed in
the current directory, a parent directory or globally.

## Preview a Note offline

```sh
substack-mcp notes preview note.md
substack-mcp notes preview note.md --url https://example.com/story --html > preview.html
```

Run the installed command without publication credentials. The default
JSON contains the converted body and optional attachment URL. Add `--html`
for a local reading copy. Links and image references appear as text and
no link card is fetched. Check the exit status before opening redirected
output. Keep both formats private. This operation never saves a draft or
publishes. The separate MCP tools `create_note` and `create_note_with_link`
publish immediately.

## Publication commands

The CLI also exposes workflows through the same MCP handlers. Every command
below is read-only except `drafts create`, which writes one private draft, and
`images upload`, which uploads one image and returns a publicly fetchable URL:

```sh
substack-mcp status --json
substack-mcp drafts list --limit 10 --offset 0
substack-mcp drafts get 42
substack-mcp images upload ./chart.png
substack-mcp drafts create post.md --title "Post title"
substack-mcp posts search "Post title" --status drafts --limit 10
substack-mcp drafts preflight 42
substack-mcp drafts check post.md --strict
substack-mcp drafts export 42 --format json
substack-mcp analytics post 42
substack-mcp analytics rank --metric subscribes --limit 10
substack-mcp subscribers count
substack-mcp subscribers get reader@example.com
```

Add `--publication key` when multiple publications are configured. Read commands
return `{format_version: 1, ok, command, publication, data}` as JSON; `--json` is
accepted explicitly. Exit 0 means a completed read or draft creation, 1 means a configuration,
upstream or output failure, and 2 means invalid arguments or selection. A missing
analytics result or subscriber is still a completed read; inspect `data`. `analytics rank`
uses the same `rank_posts` handler: one page of at most 20 rows, Substack's order, and
`reported`/`null`/`absent` value states (see [post rankings](analytics-rankings.md)). Statistics
Substack does not provide fail with `upstream_code: "analytics_unavailable"`. Counts
retain their exact/approximate/unavailable precision. Output is capped at 4 MiB
without partial printing. Draft and subscriber output is private.

Failed reads still print `code: "read_failed"` to stderr with exit 1, and add a
`category`: `authentication`, `rate_limited`, `timeout`, `not_found`,
`invalid_request`, `upstream_unavailable`, `response_invalid`,
`response_too_large`, `cancelled`, `output_limit`, `configuration`,
`statistics_unavailable` (for `analytics_unavailable`; a new login will not help) or `unknown`.
When the MCP boundary reported them, `upstream_code`, `status`, `status_source`
and a validated `retry_after` are included. A 401 or 403 adds `auth_reason`, and
a 403 that is not JSON adds `edge_signal`; see [authentication reasons](errors.md#authentication-reasons).
Upstream messages, response bodies
and exception text are never printed, and nothing is retried automatically.

`drafts create` reads a UTF-8 Markdown file of at most 1 MiB, converts it with
the same rules as `create_draft` and writes one unpublished draft; it never
publishes, schedules or deletes. The path must name the file itself: symbolic
links and directories are refused with `invalid_input_file` before credentials
load. Unsupported Markdown stops before any request
with `unsupported_markdown` and `unsupported_nodes`; add `--allow-unsupported`
only after reviewing them. Success data includes the draft `id` and
`editor_url`. A configuration failure reports `write_not_attempted`. Any later
failure reports `write_unverified` with a category, because the draft may
exist: check `drafts list` or `posts search <title> --status drafts` before an
explicit retry. The exception is a failure with `auth_reason`: Substack refused
the request, so no draft was created. `posts search` returns one bounded page with the continuation
fields of `search_posts`, and `drafts preflight` runs the static checks of
`preflight_draft`; neither approves publication. `drafts check <post.md>` runs
the same static checks on a local Markdown file with no login, publication or
network call. It exits 1 when the Markdown converts but has unsupported nodes
or failing checks (errors, or any finding with `--strict`), and 2 for bad
arguments, an unreadable or blank file, or Markdown that cannot be converted.

`images upload <image-file>` reads one local image (`.png`, `.jpg`, `.jpeg`,
`.gif`, `.webp`, `.svg`, `.bmp`, `.avif`, `.tif` or `.tiff`, at most 25 MB) and
sends it through the same `upload_image` handler as the MCP tool. Local type is
inferred from the filename extension; the file's contents are not inspected.
Verify that you selected the intended file before uploading.
`images upload --url <https-url>` downloads a public HTTPS image first, under the
[remote image rules](remote-images.md), without Substack cookies. Success data is
`image_url`, a `markdown` line (`![](image_url)`) to paste into the file given to
`drafts create`, and `visibility: "public_unlisted"`: anyone with the URL can
fetch the image, it is not added to your feed, and this CLI cannot delete it.
A missing or unsupported file, a refused remote image or a configuration
failure reports `upload_not_attempted` with `upload_attempts: 0`. Any later
failure reports `upload_unverified` with a category, because the image may have
been uploaded, unless `auth_reason` shows that the upload was refused. Nothing is retried automatically.

`status` reports installed version, Node/platform and the same offline
configuration diagnostics as doctor. It never opens a browser or claims a
verified user identity. `drafts export` is an alias of the existing `export`
command and retains its bundle/overwrite contract. Draft plan/apply also retain
their existing output and exit codes; these aliases do not rewrap saved plans.

```sh
substack-mcp doctor --json
substack-mcp doctor --json --check-auth
```

`doctor` uses the same environment/stored-session resolution as the server.
`doctor --json` reports `credential_store` (`file` or `keychain`) and
`keychain_cli` (`reachable`, `unavailable`, or `not_selected`). Reachable means
the CLI answered a probe; it does not prove the keyring is unlocked. Set
`SUBSTACK_CREDENTIAL_STORE=keychain` for login,
doctor and the server to use the OS keychain; the default remains the
machine-bound encrypted file, not a vault. macOS uses `/usr/bin/security`
(round trip verified in CI on a temporary unlocked keychain). The
write command sends hexadecimal password data through `security -i` stdin;
readback normally prints decoded JSON, and the reader also accepts hex output.
Linux requires libsecret/`secret-tool` and an unlocked Secret Service (round
trip verified in CI with gnome-keyring). A `secret-tool lookup` exit 1 with empty stderr can mean a
locked keyring or an absent entry; a named write without `--force` runs
`secret-tool search --unlock` to check for an existing item. Windows uses
Windows uses Credential Manager through PowerShell. To copy file credentials
without deleting them, run `profiles migrate --to keychain` for the legacy
session or add `--name key` for a named file profile. Keychain storage protects
against other users and copied disks, but code running as your OS user can
usually read it. Explicit keychain selection never falls back to file storage.
Both validate an HTTPS publication origin, a positive safe-integer user ID
containing only digits, and an unquoted cookie value without whitespace or
cookie separators. Invalid configuration stops server startup before requests.
Percent-encoded cookie values are preserved exactly. Configuration checks do
not prove that the supplied host belongs to Substack or that credentials work.

Upgrading: missing or malformed credentials now stop startup instead of
starting tools that fail later. Correct all configured publications; invalid
entries are never silently dropped. `doctor` and `--help` still run without a
working session. Use `substack-mcp-login` to set up a first session.

By default, `doctor` checks configuration without network requests. `--check-auth`
adds one draft-list GET per valid publication, with a five-second request
deadline and redirects disabled. It sends the same headers as the server,
including `SUBSTACK_USER_AGENT`. Use an HTTPS publication origin (no path,
query, credentials, or custom port); a redirect or custom-domain block may
require switching to the publication's canonical `name.substack.com` origin.
All API requests reject redirects, including same-origin redirects, without
following the destination or replaying a write. The publish-page Referer is
retained for direct custom-domain requests. Configure the origin that serves
the API directly; a redirect response is reported as `redirect_rejected`.

Each request has one deadline through headers and body consumption (30 seconds
by default, five seconds for `doctor --check-auth`). Streamed response limits
are 10 MiB for API JSON, 1 MiB for doctor, 2 MiB for the public-page count
fallback, and 64 KiB for error bodies. Limits apply to bytes delivered by fetch,
including decompressed bytes. Oversized responses fail without partial results.
For an oversized HTTP error body, the HTTP error classification is preserved
and diagnostic details are discarded.
JSON parsing is synchronous and bounded by input bytes, so it cannot be
interrupted mid-parse; a complete parsed result is retained if parsing finishes
after the I/O deadline.
The public count fallback permits at most three HTTPS redirects within the same
deadline. It sends no cookies or authorization and rejects destinations with
URL credentials or custom ports. It returns unavailable when its read fails.

Doctor distinguishes `unexpected_html`, `malformed_json`, `response_too_large`,
`redirect_rejected`, `timeout`, `rate_limited`, and `unauthorized_or_blocked`.
For `unauthorized_or_blocked`, `auth_reason` and `edge_signal` say more; see
[authentication reasons](errors.md#authentication-reasons). HTTP 401 and 429
bodies are discarded without waiting, and a 403 body is read for at most two
seconds to classify it; rate-limit errors retain
valid delta-seconds or standard HTTP-date `Retry-After` guidance. Error details
are capped at 500 characters (plus an ellipsis) and matching cookie values are
redacted before truncation. Requests are never automatically retried. A failed
or timed-out write may have succeeded upstream; reconcile its state before
trying again.

`doctor` and `status` also report `access`, the [access level](../README.md#access-levels)
set by `SUBSTACK_ACCESS`. A value the server would refuse to start with is `invalid` and fails the check.

Output includes publication key, origin, credential source, configuration and
authentication status. It omits session tokens, user IDs and upstream error
bodies. A successful read does not establish user-ID binding or write access.

Exit codes: 0 = requested checks passed; 1 = configuration/authentication check
failed; 2 = invalid command arguments. Without `--check-auth`, a 0 exit code
does not mean the session is unexpired. Bare `substack-mcp` still starts the
MCP server; `substack-mcp serve` is an explicit alias. `--help` does not connect
to Substack. Browser login is `substack-mcp login`; `substack-mcp-login` remains an alias.

## Agent feedback log

With `SUBSTACK_AGENT_FEEDBACK=1` set for the stdio server, agents can file
reports with `send_feedback`, and each tool call is logged locally. Read both
logs without connecting to Substack:

```sh
substack-mcp feedback list
substack-mcp feedback list --calls --limit 200
```

Exit 0 means the log was read, 1 means the feedback directory or file could not
be read or failed its ownership checks, and 2 means invalid arguments. See [agent-feedback.md](agent-feedback.md).

## Browser-login identity check

`substack-mcp login <publication-origin> --verify-identity [--user-id id]`
derives the ID from the selected publication session's authenticated self-profile.
An optional supplied ID is an assertion, not a fallback. The existing bounded
draft-list read must still pass before file/keychain storage. A mismatch or
unavailable identity response saves nothing. The default manual-ID login path
remains unverified; see [setup and limits](../README.md#option-a--browser-login-optional-no-manual-cookie-copying).
