# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Releases before
`0.6.0` are recorded in the [GitHub Releases](https://github.com/conorbronsdon/substack-mcp/releases)
and the git tag history (`v0.1.0`–`v0.5.0`).

## [Unreleased]

### Added
- `plan_draft_update`, `update_draft` and `drafts plan/apply` can add native [post cards](docs/draft-changes.md#post-cards) and [mentions of a person](docs/draft-changes.md#mention-a-person) to an existing draft (#245). `insert_blocks` accepts `{ "type": "post", "url": ... }`, and the new `insert_mentions` replaces unique, unformatted text. The plan looks each one up from public data without credentials and previews the exact node; the receipt carries it in `resolved_nodes`, so apply writes what was reviewed without looking it up again. Mentions of publications are still not created. Editor rendering of these API-written nodes is not yet verified; see [editor verification](docs/draft-changes.md#editor-verification).

- `SUBSTACK_ACCESS` limits which tools the server registers: `read` (no tool that changes Substack), `drafts` (adds draft and image upload tools, still no Notes, comments, restacks or subscriber changes) or `full` (the default, unchanged). It applies on stdio and HTTP. An unrecognized or blank value stops startup. See [Access levels](README.md#access-levels).
- A `forbidden_non_json` tool error also carries `edge_signal`: `cloudflare_challenge`, `cloudflare_` plus Cloudflare's four-digit error code, or `none_detected` (#221). It comes from the `cf-mitigated` header or that code in the body; no other body text is returned. See [Edge signals](docs/errors.md#edge-signals).
- `doctor`, `compatibility report` and failed operator CLI commands report `auth_reason` and `edge_signal` for a refused request. `doctor` and `status` also report `access`, and fail if `SUBSTACK_ACCESS` would stop the server from starting.

### Fixed
- `create_note` and `create_note_with_link` send an `Origin` header naming the publication's own host, as a browser does on every POST (#221). Some accounts get a 403 on Notes while drafts work, and this was a visible difference from the browser's request. It is not yet confirmed to fix that 403. Draft requests are unchanged.
- A tool error with an `auth_reason` (a 401 or 403) now says the request was refused and not applied, with advice for that reason. Before, a refused write said that a write may have occurred. The experimental comment and restack tools keep their cautious wording. Timeouts, 5xx and unreadable results still ask you to reconcile first.
- `doctor --check-auth` and the login check send the same headers as the server, including `SUBSTACK_USER_AGENT`. Before, they sent a bare `Mozilla/5.0`, so they could pass or fail when the server did the opposite.
- The CLI commands `drafts create` and `images upload`, and `update_draft`, say when Substack refused the write instead of calling the outcome unknown. Codes and exit codes are unchanged.
- README commands use `npx @conorbronsdon/substack-mcp`. The unscoped `npx substack-mcp` runs a different npm project when this package is not installed locally or globally. A docs test now rejects the unscoped form.
- A 403 is no longer reported as an expired session (#221). `auth_reason` is now `forbidden` when the response declares a JSON content type and `forbidden_non_json` when it does not, which is often a proxy such as Cloudflare. A 401 is still `invalid_or_expired`, and `reauthentication_required` is unchanged. Calendar sync reports `substack_forbidden` and `substack_forbidden_non_json` to match, so update any alert that matched `substack_invalid_or_expired` for a 403. See [Authentication reasons](docs/errors.md#authentication-reasons). That change did not alter what `create_note` sends.

## [1.7.0] - 2026-12-15

### Added
- `get_audience_report` brings the default catalog to 40 tools. Its [13 dashboard reports](docs/audience.md) cover audience overlap, locations, retention, churn, referrals, network attribution, paid growth and trends (#243, #247). Referral leaderboard rows omit names and email addresses. Nonempty churn, leaderboard and ARR results have only been tested with fixtures.
- `rank_posts` and `analytics rank` support 19 sort keys and 39 per-post metrics (#246). [Compare metrics](docs/analytics-rankings.md) within pages of up to 20 posts. Missing values remain distinct from zero.
- Opt-in [reader research](docs/reader-research.md) for local stdio (#248). `SUBSTACK_READER_RESEARCH=1` with the separate reader credential (`SUBSTACK_READER_SESSION_TOKEN`, `SUBSTACK_READER_USER_ID`) adds four read-only tools: `list_reader_subscriptions`, `list_reader_inbox` (read, saved and archived state), `get_reader_notes_feed` and `get_reader_post`. Each call is one bounded GET to `substack.com`; pages are capped at 50 rows with explicit truncation, and post bodies are opt-in plain text capped at 100000 characters. Reader and publication sessions never mix, there is no `publication` parameter, and these four tools stay out of the default catalog. Reader response shapes have not been verified live.
- Subscriber export (#249, still experimental) gains every `search_subscribers` filter
  (types, activity rating, creation dates, search), `--columns` to choose and order
  columns, `--list-columns`, and per-column `null_cells` counts. Known columns it cannot
  supply (names, user IDs, per-subscriber opens and clicks) are refused before any
  request as `column_unavailable`, each with a reason, instead of being written blank.
  Summaries add page-overlap `verification` and report a search term only as
  `redacted`. A step-up 403 is reported as `reauthentication_required`. On local stdio,
  `SUBSTACK_SUBSCRIBER_EXPORT_TOOL=1` together with the export flag and a private
  `SUBSTACK_SUBSCRIBER_EXPORT_DIR` adds an
  `export_subscribers` tool that writes the same local CSV. It returns only the
  summary with the destination, purpose and counts, omits subscriber rows, supports progress and cancellation, and is never registered on
  HTTP or in the default catalog. Guide: `docs/subscriber-export.md`.
- `plan_draft_update`, `update_draft` and `drafts plan/apply` accept typed `insert_blocks` (#245). Each insert places a native YouTube (`youtube2` with `attrs.videoId`) or button (`button` with `attrs.url` and `attrs.text`) block at a top-level index of an existing draft. No other attributes are invented. The new nodes are spliced into the original JSON, so text, links, marks, paywalls, footnotes and unrecognized nodes keep their exact bytes. The plan previews each node, its side of the paywall and bounded neighboring text. Indexes past the end or inside a footnote run fail closed with `unsafe_block_insert`. The receipt binds the body, the inserts and the payload. Embedded posts and mentions are preserved but not created, because their editor shapes are unverified. Live editor rendering of API-written blocks is not yet verified; see [draft changes](docs/draft-changes.md#editor-verification).
- `plan_draft_update`, `update_draft` and `drafts plan/apply` change [draft settings](docs/draft-changes.md#change-draft-settings) (#244): `slug`, `seo_title`, `seo_description`, `social_title`, `social_description`, `cover_image`, `comment_permissions` and `comment_sort`. They map to the upstream keys `slug`, `search_engine_title`, `search_engine_description`, `social_title`, `description`, `cover_image`, `write_comment_permissions` and `default_comment_sort`. Each requested setting gets a bounded before/after preview, a receipt binding and an exact readback check. `null` clears a text override or the cover; omission leaves it untouched. The PUT carries only the requested keys. `cover_image` must already be a Substack-hosted HTTPS URL (use `upload_image` first); other URLs within the length limit fail with `unhosted_cover_image` before any read. A requested setting the draft does not return fails with `setting_not_returned`.

### Changed
- `restack` and reader research share one reader transport (`substack.sid` only, `https://substack.com` only, fixed `/api/v1` paths). Requests are unchanged.
- The subscriber export CSV formula guard also prefixes text cells that start with a
  line feed, or with whitespace before `=`, `+`, `-` or `@`.
- The receipt baseline now also fingerprints the new draft settings listed above when the draft returns them. A concurrent change to any of them makes apply fail with `stale_draft`. A plan made before upgrading can fail the same way; plan again.
- Local archive and history tools (#227) return failures as JSON `{code, message}` with stable codes: `publication_changed`, `newer_sync_committed`, `concurrent_sync`, `storage_not_private`, `fts5_unavailable`, `invalid_input`, or a per-tool fallback (`sync_failed`, `archive_unavailable`, `comparison_unavailable`, `history_unavailable`). Previously each tool returned one generic message for all of these. See [Failure codes](docs/publication-memory.md#failure-codes).
- `release-state.mjs verify-npm` waits up to four minutes, with backoff, for npm to serve a just-published version. Before, it gave up after about four seconds. Registry and GitHub verification keep the short window.
- `npm test` runs with a suite-wide offline guard (#225). Any unstubbed `fetch` to a host other than loopback is refused and fails the test, even if the code under test swallows the rejection.

### Fixed
- Feedback logging checks the byte limit on the same file handle used for append (#235).
- `text_edit_previews` context (#229) no longer splits a surrogate pair at the 48-unit window edge. Before, strict JSON parsers could reject the lone surrogate. The payload sent to Substack was never affected.
- One post body over 2,000,000 UTF-16 units, 100,000 HTML nodes or 200 levels of nesting is now stored as unavailable text (#227). Before, it aborted body indexing for the whole page.
- Two syncs of the same page in the same millisecond now report `concurrent_sync` instead of a generic failure (#227). The losing call still commits nothing.
- An unknown publication key in `SUBSTACK_VOICE_PROFILES` (#226) now says so. Before, it failed with the misleading "Check the path…" message. The new message doesn't echo the key or path.
- Top-level `--help` lists the `voice` command and `drafts check` (#226).
- A timing-dependent login test that failed intermittently on Windows no longer depends on a 50 ms wall-clock window.

### Security
- Updated the locked Cloudflare development dependencies to resolve four npm advisories. Cloud development now requires Node.js 22.19.0 or newer. The installed server's runtime requirement is unchanged.

## [1.6.0] - 2026-12-13

### Added
- Opt-in [agent feedback](docs/agent-feedback.md) for local stdio. `SUBSTACK_AGENT_FEEDBACK=1` adds a `send_feedback` tool and an optional `intent` field on every tool. The field is stripped before the tool runs. Reports and a call log (tool, intent, outcome, duration; never other arguments or results) stay in a private local folder, read with `substack-mcp feedback list`. Nothing is sent anywhere, and the default catalog is unchanged.

## [1.5.0] - 2026-12-13

### Added
- `plan_draft_update`, `update_draft` and `drafts plan/apply` accept literal `text_edits` (#229). Each edit replaces one unique literal match within a single paragraph or heading text run. Paywalls, embeds and marks stay intact. The plan previews each change with bounded context. Ambiguous, split or overlapping matches fail closed before any write. The receipt binds the body, the edits and the resulting payload. Substack still receives one full-body PUT, so the existing concurrent-edit caveat applies.
- CLI `notes preview <note.md> [--url <https-url>] [--html]` (#230) prints the Note JSON or an inert HTML approximation offline. It needs no credentials and has no send path. Both MCP Note tools still publish immediately and send the same payload as before.
- CLI `drafts check <post.md> [--strict]` (#231) runs the static draft checks on a local Markdown file without a login or network call. `preflight_draft`, exports and draft plans gain bounded findings with block numbers: editorial placeholders, missing image descriptions, questionable link destinations, multiple link marks, unmatched footnotes and nested paywalls. The findings omit draft copy and link targets.
- [Local archive and analytics history](docs/publication-memory.md) (#227): optional SQLite sync, offline search and dated comparisons over stdio, enabled with `SUBSTACK_ARCHIVE=1` or `SUBSTACK_HISTORY=1`. Requires Node 22.13+ or 24. Adds the `parse5` dependency.
- Two independent, opt-in [local editorial workflows](docs/editorial.md). `write_in_my_voice` reads the selected write-like-me Markdown profile. `managing_editor` compares two groups of recent posts and helps plan the next issue. The default MCP catalog is unchanged.

### Fixed
- `login` reports a Chromium launch failure (browser not installed with `npx playwright install chromium`, or no desktop session) with that next step instead of the generic "Login or local saving failed".
- The login Playwright setup hint, `docs/operator-cli.md` and `docs/subscriber-step-up.md` use `npx @conorbronsdon/substack-mcp`. The unscoped `npx substack-mcp` runs an unrelated npm package when this one is not installed in the current directory. The README still has unscoped commands; they change after #206.

## [1.4.0] - 2026-11-17

### Added
- CLI `images upload <image-file>` and `images upload --url <https-url>` (#198) upload one image through the existing `upload_image` handler and print its `image_url` plus a Markdown image line for `drafts create`. The URL is publicly fetchable (unlisted). Pre-upload refusals report `upload_not_attempted`; later failures report `upload_unverified`; nothing is retried. The MCP tool, its `public-upload` classification and its output contract are unchanged.
- `substack-mcp login --subscriber-access` completes Substack's "Confirm it's you" step-up (`/api/v1/reauthenticate/start` and `/complete`, with a one-time code from email or an authenticator app, typed in by a person) and saves the session only once subscriber reads succeed. This aims to address stored sessions failing subscriber reads with 403 `reauthentication_required` (follow-up to #190); live verification is pending. The probe requests a reserved `example.invalid` address; unexpected nonempty results fail closed, but an upstream service that ignores the filter could return subscriber data. Without the flag, login is unchanged. No codes or authenticator secrets are stored. See `docs/subscriber-step-up.md`.
- MCP prompts `review_draft`, `what_worked`, `draft_from_idea` and `plan_notes`, which chain existing tools and add no endpoint or write path (`plan_notes` never calls `create_note`, because Notes publish immediately), and a `substack://publications` resource listing configured publications from local configuration without a request or credentials.
- `preflight_draft` accepts `substack_check: true` to also read Substack's own prepublish validator (`GET /api/v1/drafts/{id}/prepublish`) in one extra read. Its errors and suggestions are returned separately as `substack_check` and never change `checks_passed` or `findings`. The endpoint is undocumented and comes from other open-source clients; a failure or unexpected shape returns `status: "unavailable"`, and live verification is pending. Default behavior and output are unchanged.
- Experimental `create_post_comment` and `restack` tools (#146): offline previews, exact per-call consent, authenticated identity checks, isolated reader credentials, immediate-publication warnings, explicit side-effect hints and bounded readbacks. Live writes require `SUBSTACK_EXPERIMENTAL_COMMUNITY_WRITES=1`; endpoint source evidence and pending live verification are documented in `docs/community-writes.md`. No automatic retries.
- Experimental, CLI-only `subscribers export` writes matching subscribers (best-effort
  completeness) to a local CSV, owner-only (`0600`) on POSIX; on Windows it inherits the
  folder's access rules. Network paths are refused. It needs
  `SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1`, `--confirm-subscriber-pii` and a stated
  `--purpose`, prints counts only and fails closed on rate-limit, time, detected-drift and
  row-limit budgets. Design: `docs/subscriber-export-design.md` (#148).
- `compatibility report` prints allowlisted, shareable local diagnostics (#151), with an offline SDK initialization/catalog probe and an explicitly opted-in read for one selected publication. It excludes account identifiers, credentials, paths and raw upstream data; it does not submit reports or infer client/tier compatibility.
- A synthetic analytics-to-draft example that preserves metric provenance,
  missing-value states and ranking coverage in a private draft for review (#66).
- Opt-in `login --verify-identity` derives the account ID from the selected publication session or checks an explicitly supplied ID (#150). Mismatched/unavailable identity saves nothing; the original manual-ID login remains explicitly unverified. Live browser/publication-host coverage still needs observation.
- `list_incoming_recommendations` reads who recommends a publication, with start date, active
  state and dashboard-attributed subscribers. `list_outgoing_recommendations` and
  `list_outgoing_recommendation_stats` read the outgoing list and its subscriber impact. Every
  result names its direction and source; missing values are `null`, never zero.
- `docs/reader-sessions.md` evaluates reader-account sessions (subscriptions list, inbox):
  auth model, risks and a recommendation to keep them unsupported for now (#147). No code.
- The cloud calendar sync worker has an authenticated `GET /export` that returns its ledger in
  the local state format `/initialize` accepts, so the sync can move back to a local scheduler.
  It refuses while live sync is enabled or a run holds the ledger.

### Changed
- Login explains how to find your Substack account user ID (#160).
- The container image's `node:22-alpine` base is updated to current digests (#170, #188).

### Fixed
- A 403 carrying Substack's `reauthentication_required` body is now reported as an
  authentication error with reason `reauthentication_required` and its own guidance, instead
  of an expired session. Tool error payloads for authentication errors include `auth_reason`.
  The local calendar sync names a stable failure reason (for example `lock_held`,
  `gmail_unreachable`, `scan_cap` or `substack_<code>`) instead of a generic message; the line
  never includes emails or tool messages (#190).
- `export --output` creates a missing parent directory instead of failing with a raw `ENOENT`
  that named the hidden temporary file (#163). Existing-file, directory and symlink refusals
  are unchanged.
- Updated the MCP SDK and Cloudflare development tools, plus compatible transitive
  dependencies, to resolve the October 15 dependency audit findings (#180).
- Browser login waits for the publication dashboard session and checks rotated cookies before saving; custom domains use only their own `connect.sid`, with safe host-specific failure diagnostics.
- The cloud calendar sync records a sanitized `failure_stage` (`google_token`, `gmail_profile`,
  `gmail_scan`, `state_write`, `substack_auth`, `mcp_connect`, `mcp_call`, `deadline` or `unknown`)
  on failed runs and in its error log, so `/status` shows where a scheduled run stopped. Error
  messages, tokens and email addresses are still never stored or logged.
- Empty or whitespace-only `SUBSTACK_PROFILES` now uses the legacy configuration path, as when the variable is unset; empty entries within a profile list remain invalid.
- `export_draft` keeps formatting that spans adjacent text runs. A bold sentence with an
  italic word, or bold text ending in inline code, previously exported as `**a*****b***`
  or `**a ****`, which Markdown reimports with lost or stacked marks, while reporting
  `converted`. Shared marks now open once, and every `converted` export is reimported and
  compared with the source; arrangements Markdown cannot express (adjacent marks that
  meet at a word, or plain-text URLs that GFM would autolink) are reported as `partial`.
- Markdown that nests the same emphasis (`**a **b** c**`) no longer gives text two
  identical marks.
- `preflight_draft` no longer warns that footnotes created by this server are unrecognized.
- `update_draft_tags`, `upload_image` and `get_growth_sources` report invalid argument
  combinations (duplicate or overlapping tags, no or several image sources, a reversed
  date range) as `invalid_input` with zero attempts. They previously said a write may
  have occurred and asked for reconciliation.
- `add_free_subscriber` reports a live add without `consent_evidence` (`invalid_input`) and a
  failed membership lookup before the add (`lookup_failed`) with `write_attempts: 0`, instead
  of saying a write may have occurred (#203).
- `upload_image` with `image_path` refuses devices, FIFOs and directories, which could
  hang the server, and files over 25 MB, returning `local_image_unreadable`. Symlinks to
  regular files still work.
- `profiles migrate --to keychain --name default` no longer silently replaces the legacy
  keychain session, which shares that entry; it requires `--force` like other names.

### Security
- Transitive dependencies refreshed to patched versions (body-parser, hono, @hono/node-server,
  fast-uri, qs).

## [1.3.0] - 2026-09-23

### Added
- `search_subscribers` filters and pages private subscribers with optional activity, creation date, flags and revenue projections (#52).
  Its exclusive `created_before` bound reflects the observed upstream day-boundary behavior;
  nullable projected fields remain explicit nulls, and date, interval and null-dependent filter
  guards reject contradictory rows. Invalid dates and inverted ranges report `invalid_input`.
- `get_publication_stats` reads dashboard summary and trailing-window analytics with per-metric
  unit, window, source and missing-state labels. Dashboard open rate is 0–100; per-post rates stay
  0–1. A failed endpoint group is reported unavailable, never zero-filled (#52).
- `get_growth_sources` returns bounded subscriber and traffic attribution for up to 366 inclusive
  days, with explicit truncation and optional growth events (#52).
- `update_draft_tags` assigns or removes tags on unpublished drafts only: dry-run by default,
  pre-write and post-write draft-state checks, one attempt per write and per-tag readback
  outcomes (#50).
- Five anonymous public reading tools: `get_user_profile`, `get_profile_feed`,
  `get_note_thread`, `list_public_posts` and `get_public_post`. They never send session
  credentials and only read allowlisted HTTPS origins; add custom domains with
  `SUBSTACK_PUBLIC_READ_ORIGINS`. Reader subscriptions and inbox remain unsupported (#51).
- Opt-in OS keychain credential storage via `SUBSTACK_CREDENTIAL_STORE=keychain`, with login,
  doctor diagnostics and non-destructive file-to-keychain migration. Verified on Windows;
  macOS is implemented but not yet verified on real hardware (please report results); Linux is
  verified with mocks only (#53).

### Changed
- `get_post_analytics` reads the exact post detail endpoint first (one read instead of scanning
  up to 500 posts), requires a published row, and reports `source` and
  `detail_fallback_reason` when it falls back to the bounded feed scan (#52).

### Fixed
- Release recovery accepts an npm `dist.integrity` only when it is a canonical base64 sha512
  digest (exactly 64 bytes, 88 characters with `==` padding, re-encoding to the same text).
  The previous check was syntax-only and passed truncated, unpadded or non-canonical values
  (refs #65).
- CLI `analytics rank` reports unavailable email statistics (403/404) as a new
  `statistics_unavailable` failure category instead of the authentication message, which told
  users to refresh a session that was not the problem.
- Draft export reports a footnote anchor followed by `:` at the start of a line (paragraph start
  or after a hard break) and marks the export `partial`. That text exports as `[^1]: …`, which
  Markdown reimport reads as a footnote definition.
- Container run examples in `docs/containers.md` point at the 1.2.1 image; they still pinned
  1.2.0, which has the `get_post` 404 fixed in 1.2.1.

## [1.2.1] - 2026-09-18

### Added
- Link Jonathan Price's Codex and ChatGPT setup walkthrough from the README and
  draft-workflow guide (#126), with the version context for its reported bug.

### Fixed
- `get_post` retrieves published posts using the numeric-ID endpoint and unwraps
  its `post` response (#125). Previously, numeric IDs were sent to the slug endpoint
  and returned 404. The upstream `wordcount` field maps to the existing `word_count`
  output. Missing or mismatched post data fails instead of returning empty success.

## [1.2.0] - 2026-09-14

### Added
- CLI `analytics rank` runs `rank_posts` with `--metric`, `--direction`, `--offset` and `--limit`
  (1–20), validated before any credentials are loaded.
- `rank_posts` (#101) ranks posts by one metric from Substack's dashboard email statistics: views,
  opened, sent, open_rate, click_through_rate, signups, subscribes, estimated_value or post_date, in
  either direction. It makes one read of up to 20 rows, Substack's page limit, and reports total and
  next_offset. Only metrics whose server-side sorting was checked live are accepted. Rows keep
  Substack's order and mark each ranked value as reported, null or absent, and nothing is filled in
  or recomputed. Rate denominators are documented as unknown. See
  [docs/analytics-rankings.md](docs/analytics-rankings.md).
- Native footnotes in long-form drafts (#104). A GFM reference `[^id]` in a top-level paragraph
  becomes a `footnoteAnchor`, and its one-paragraph definition becomes a `footnote` block directly
  after that paragraph. Numbers follow reference order, matching a structure captured from the
  Substack editor. Repeated, nested, formatted and multi-paragraph forms keep their Markdown with
  diagnostics. Draft export maps footnotes back and reports any layout that would not round-trip.
  Notes still reject footnotes.
- `upload_image` accepts `image_url` (#55). The server downloads a PNG, JPEG, GIF, WebP or AVIF image
  over HTTPS, without Substack cookies, and uploads it through the existing path. Destinations are
  checked at connection time and after every redirect, so loopback, private, link-local, metadata and
  reserved addresses (including IPv4-mapped and tunnelled IPv6 forms) are refused and DNS rebinding
  is covered. Downloads are limited to 3 redirects, 5 MB and 15 seconds, and the bytes must match the
  declared type. Failures return a typed `code` with `upload_attempts: 0`. The Cloudflare Worker returns
  `remote_image_unavailable`. See [docs/remote-images.md](docs/remote-images.md).

### Changed
- `get_post_analytics` says why a post was not found (#101): `search_result` is `archive_exhausted`
  when the search reached the end of the published feed with consistent pages (separate reads, so
  concurrent publishing or deletion can still hide a post), `scan_bound_reached` when the 500-post bound was hit
  first, or `feed_incomplete` when the feed's pages were incomplete or inconsistent (fewer posts than
  reported, a changing total, or repeated posts), so an unsearched post's statistics are reported as
  unknown rather than absent. Not-found
  results add `scanned` and `feed_capped` (the feed's `isCapped` flag, uninterpreted), and found
  posts add `stats_available`. Existing fields are unchanged.

### Fixed
- Draft export no longer marks every editor-created draft `partial`: the editor's default
  `textAlign: null` on paragraphs and headings is lossless. Other alignments and attributes are
  still reported.
- Draft export no longer writes a literal backslash for a hard break at the start or end of a
  paragraph, which reimported as text. The break is omitted, the export is marked `partial`, and
  the original remains in `source_prosemirror`.

## [1.1.1] - 2026-09-14

### Fixed
- Container attestation now reads the isolated registry login: `actions/attest` only reads
  `$HOME/.docker/config.json`, so the attest steps use a private `HOME` whose `.docker` is the
  isolated `DOCKER_CONFIG`. The 1.1.0 image was published without attestations because of this.
  A release control and a pre-attestation credential check guard the pairing.

## [1.1.0] - 2026-09-14

### Added
- SSOT CI checks for the documented Node minimum, advisory discovery, and
  mutation controls for registered drift and intentional exclusions.
- CLI read failures add a `category` (authentication, rate limiting, timeout,
  not found, invalid request, upstream error, invalid or oversized response,
  cancellation, output limit, configuration or unknown) with validated
  `upstream_code`, `status`, `status_source` and `retry_after` when available.
  `code: "read_failed"`, exit codes and successful output are unchanged, except that a
  `drafts list --offset` above the MCP schema bound now fails as invalid arguments (exit 2)
  instead of an opaque failure (exit 1).
- CLI `drafts create <markdown-file>`, `posts search <query>` and
  `drafts preflight <id>` through the shared MCP handlers. Creation reads a
  bounded UTF-8 file, writes one unpublished draft, returns its editor link and
  stops before any request on unsupported Markdown; ambiguous failures report
  `write_unverified`. No publish, schedule or delete commands were added.
- Container releases are attested by immutable manifest digest, with recovery that
  can verify but never mint provenance for an existing image.
- HOL plugin security scan in CI.

### Changed
- README leads with installation, a bounded authenticated read and the draft review
  workflow before the tool reference, with a compact contents line. Operator
  diagnostics, the HTTP listener policy, typed errors and tool annotations moved to
  `docs/operator-cli.md`, `docs/http-transport.md`, `docs/errors.md` and
  `docs/tool-contract.md`; existing README anchors still resolve.
- npm keywords describe the CLI and creator workflows.
- The distribution inventory records verified directory identities, versions,
  setup wording and correction routes as of September 14.
- A supported TypeScript library API was evaluated and deferred; see
  `docs/typescript-api.md`.

## [1.0.0] - 2026-09-08

### Added
- Release checklist, named-client compatibility evidence and distribution inventory.
- Versioned container release verification for Linux amd64, with source/version ownership labels, a minimal build context, stdio and authenticated HTTP checks, preserved matching release images on recovery, and explicit anonymous GHCR access verification.
- Claude Code plugin and repository marketplace, sharing the creator workflow skill and exact-version npm launcher with the existing Codex plugin. Manifest versions are synchronized and tested with release metadata. Local plugin support is distinct from hosted ChatGPT or curated-directory admission.
- Opt-in read-only live contract probes with clean source revision, client/transport and credential-safe coverage reports. Doctor includes installed version and runtime; startup authentication reports read access without inferring an account ID from a post byline.
- Typed object results with matching text JSON across all object-returning MCP tools; legacy array outputs remain unchanged. Shared response validation and size limits, schema snapshots, and a documented 1.x compatibility policy. Numeric read IDs and pagination now reject unsafe or invalid values before API requests.
- Explicit named session profiles, exclusive creation and legacy migration with rollback. `substack-mcp login` retains the legacy login binary, captures only publication-scoped cookies and checks authenticated read access before saving. Login requires a supplied account user ID rather than inferring one from a post byline.
- Shared-handler CLI reads: `drafts list/get`, `analytics post` and `subscribers count/get`, with explicit publication selection, versioned JSON envelopes and bounded output. `drafts export` aliases the existing export command. Offline `status` reports installed version, runtime and credential-safe configuration diagnostics.

### Fixed
- Updated the development-only tsx dependency to remove the remaining esbuild advisory; the full dependency audit reports no known vulnerabilities at release preparation.

## [0.9.0] - 2026-09-08

### Changed
- Markdown conversion uses a CommonMark/GFM AST, retaining nested formatting, ordered-list starting numbers, linked images and captions, and explicit draft paywalls. Unsupported constructs produce located diagnostics; draft writes require explicit fallback acknowledgment, and Notes stop before attachment creation or publication. Conversion has documented size and structure limits.
- Authenticated API requests no longer follow redirects. Configure a direct HTTPS API origin; public subscriber-count pages retain up to three cookie-free HTTPS redirect hops.
- Missing or malformed credentials now stop server startup before transport connection. All configured publications must be valid; none are silently dropped. Use `doctor` for diagnostics and `substack-mcp-login` for first-time setup. This replaces the previous missing-credential warning followed by unusable tools.

### Fixed
- Release publication distinguishes failed lookups from absent artifacts, verifies exact identities, and independently recovers missing Registry or GitHub entries using the original npm release commit and manifest. Each publication is followed by verification; existing mismatched tags or incomplete release state require reconciliation.
- HTTP failures retain their actual status and validated Retry-After guidance, including 503 responses with unreadable diagnostic bodies. Error metadata distinguishes upstream status from synthetic client errors and records body-read failures. Cancellation does not replace an already classified failure; requests never retry writes automatically.
- Shared API/doctor/public-count requests now bound streamed response bytes and deadlines through body consumption, reject authenticated redirects, bound cookie-free public-page redirects, classify malformed JSON/HTML, preserve rate-limit guidance and cap/redact error details. Requests never retry automatically; failed write outcomes still require reconciliation.
- The API client and doctor share strict origin, user-ID and cookie-value validation. Invalid configurations fail before requests, with credential-safe errors; valid custom domains and encoded cookie values remain supported.
- Archive search rejects duplicate post IDs, unsafe numeric IDs/totals and nonempty pages that exceed the reported total, while preserving valid final and empty out-of-range pages.

### Added
- `plan_draft_update` and `drafts plan/apply`: bounded review plans, publication/unpublished-state checks, payload and snapshot binding, best-effort stale detection and explicit readback outcomes. **Migration:** `update_draft` now requires the receipt from planning and the same proposed changes. Draft replacement is annotated as destructive. No atomic-write or automatic-retry guarantee.
- `export_draft` and `substack-mcp export`: read-only Markdown/JSON export with original serialized source, explicit conversion losses, source hash, publication identity scope and editor link. CLI files require explicit overwrite and retain a source bundle for Markdown. New output is schema-declared with matching structured/text representations. Preflight also returns an editor link.
- `list_publication_tags` and `get_post_tags`: publication-bound tag reads, hidden-tag handling, unresolved IDs and bounded local snapshot pagination. These tools never assign or remove tags.
- `get_publication`: projected publication metadata with normalized host matching, explicit absent fields, structured MCP output and a text fallback. Does not infer account identity or permissions. Live checks cover one custom-domain publication; malformed responses and publication isolation have fixture coverage.
- A reproducible sample workflow and animated demo covering rich draft creation, search, export, stale-plan rejection and verified readback. Updated setup positioning and social preview artwork.

## [0.8.0] - 2026-09-07

### Added
- `search_posts`: bounded server-side archive queries for published, draft and scheduled posts, projected metadata, explicit continuation and unknown-total handling.
- `preflight_draft`: read-only title, audience, body, image and paywall checks with structure limits and explicit coverage limitations.
- `substack-mcp doctor [--json] [--check-auth]`: offline configuration checks, optional bounded authenticated reads, credential-safe results and stable exit codes. Auth checks disable redirects and do not claim user identity binding.
- Explicit `serve` alias and server `--help`; bare MCP startup and the browser-login binary remain compatible.
- Regression coverage for publication isolation, malformed responses, secret redaction, preflight limits and installed CLI behavior. The MCP catalog now contains 19 tools.

## [0.7.0] - 2026-09-07

### Added
- Three subscriber tools: paginated reads, exact email lookup, and consent-based free additions. Adds default to dry-run, require explicit consent evidence for live writes, and never override suppression or grant paid access. (#44)
- Multiple-publication routing with a required publication selector when two or more publications are configured. (#36)
- Optional stateless Streamable HTTP transport with host/origin checks and optional bearer authentication. (#35)
- Calendar opt-in sync with durable attempt reconciliation, plus an optional Cloudflare deployment with welcome-email requests and weekly health reporting. (#45, #46)
- Clean tarball install test covering both binaries, MCP initialization, version identity, and the complete 17-tool catalog. CI runs it on Node 22 and 24.
- Browser login `--help` without loading Playwright, and a structured, redaction-aware bug report form.

### Changed
- Minimum supported Node.js version is now 22; Node 18 and 20 are end-of-life.
- Updated the MCP SDK lockfile to 1.30.0 and compatible dependency security patches.
- npm package includes runtime output, registry metadata, usage documentation, and changelog; excludes CI, cloud source, tests, and source maps.
- Registry metadata now marks the session token as secret and includes a project URL and configuration placeholders.

### Fixed
- Codex plugin version and pinned launcher now synchronize with releases and are checked for drift.
- CI covers Windows and Linux on Node 22/24 with read-only permissions and bounded jobs; publication runs are serialized.
- MCP initialization reads the version from package.json instead of reporting a stale hard-coded version.
- Release metadata agreement and monotonic release ordering are checked before publication. (#37, #39, #40)

## [0.6.2] - 2026-08-03

### Added
- A 30-second deadline on every request to Substack, overridable with
  `SUBSTACK_REQUEST_TIMEOUT_MS`. Node applies no request timeout by default —
  only undici's 10s *connect* timeout — so a host that accepted the connection
  and then went silent could hang a tool call indefinitely. A request that hits
  the deadline now raises `TimeoutError`, which names the endpoint and the
  limit, instead of surfacing a bare `DOMException`. (#31)
- `SIGTERM`/`SIGINT` handlers that close the transport and exit 0. Node installs
  no handler by default and the kernel ignores default-disposition signals for
  PID 1, so `docker stop` waited out its full 10s grace period and then
  SIGKILLed (exit 137). Measured against the published Dockerfile: 10,334ms and
  exit 137 before, 357ms and exit 0 after. No init process (`tini`) needed. (#31)

### Fixed
- The startup auth check no longer blocks the MCP handshake. It ran *before*
  `server.connect()`, so a host that hangs rather than refuses stalled
  `initialize` for undici's full connect timeout with no output. Measured in a
  container against a blackholed host: `initialize` took 11,182ms before, 822ms
  after; the credential-free path (what the Docker MCP registry check exercises)
  is unchanged at 14 tools and exit 0. The check still runs — it just runs after
  connect, and it only ever warned. (#31)
- `tsconfig.json` now excludes `src/__tests__` from the build. `tsc` was emitting
  the test suite into `dist/`, where its `vitest` imports cannot resolve because
  `npm ci --omit=dev` correctly drops vitest — dead code in the published
  package, and a stale `dist/` also made `vitest run` collect every suite twice.
  The Dockerfile's `RUN rm -rf dist/__tests__` workaround is removed with it.
  Tests are still type-checked: `npm run lint` now uses `tsconfig.lint.json`,
  which covers all of `src/`. (#31)

## [0.6.1] - 2026-08-03

### Fixed
- `get_post_analytics` no longer fails on every call. It paged the published
  feed with a hardcoded `pageSize = 100`, and Substack's `post_management`
  endpoints reject any `limit` above 50 — so the very first page request 400'd
  regardless of which post ID was passed. Page size is now the new exported
  `MAX_PAGE_SIZE` (50) and the page bound rises from 5 to 10, preserving the
  documented 500-post scan depth. Pages are still awaited one at a time, so the
  worst case is 10 sequential requests, and only when the ID is absent from the
  feed entirely. (#28)
- `list_published_posts`, `list_drafts`, and `list_scheduled_posts` clamp
  `limit` to 50 rather than 100. The default of 25 kept this latent, but any
  caller passing a larger value got a 400 from Substack. Over-cap values are
  still clamped rather than rejected, so existing callers passing 100 keep
  working. (#28)

### Changed
- The three `limit` parameters now advertise `1-50` instead of `1-100`. The tool
  description is what tells a model which values are legal, so the wrong number
  there was actively producing the failing calls. (#28)
- `get_post_analytics` derives the "500 most recent posts" figure in its
  description and its not-found note from `MAX_PAGE_SIZE * ANALYTICS_MAX_PAGES`
  instead of restating the literal, so it cannot rot when either changes. (#28)

## [0.6.0] - 2026-07-10

### Added
- `upload_image` accepts a local file path via `image_path` (mutually exclusive
  with `image_base64`). The file is read and encoded to a data URI internally,
  with the MIME type inferred from the extension — the agent no longer has to
  read and pass raw image bytes. (#20, #21)

### Fixed
- Markdown image conversion now nests an `image2` node inside `captionedImage`,
  matching Substack's editor schema, instead of emitting a flat `captionedImage`
  node. The flat node was accepted by the drafts API but crashed Substack's
  editor on render. Applies to `create_draft`, `update_draft`, and
  `create_note`. (#21)
- The image `_WxH_` dimension suffix is now only parsed on Substack CDN URLs, so
  a hand-embedded external image with an aspect-ratio filename (e.g.
  `hero_16x9.jpg`) no longer gets bogus 16×9-pixel dimensions. (#21)
