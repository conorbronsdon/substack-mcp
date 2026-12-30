<div align="center">

# substack-mcp

Create and manage your Substack newsletter from your AI assistant or terminal. Prepare rich drafts, search your archive, publish Notes, inspect analytics, and manage explicitly consented free subscribers across publications. Review and publish long-form posts in Substack.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Language: TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![npm version](https://img.shields.io/npm/v/@conorbronsdon/substack-mcp?style=flat-square)](https://www.npmjs.com/package/@conorbronsdon/substack-mcp)
[![MCP](https://img.shields.io/badge/MCP-Model_Context_Protocol-1f6feb?style=flat-square)](https://modelcontextprotocol.io/)
[![HOL Plugin Security Scan](https://github.com/conorbronsdon/substack-mcp/actions/workflows/hol-plugin-scanner.yml/badge.svg)](https://github.com/conorbronsdon/substack-mcp/actions/workflows/hol-plugin-scanner.yml)
[![Podcast](https://img.shields.io/badge/Podcast-Chain_of_Thought-purple?style=flat-square)](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=substack-mcp)
[![X](https://img.shields.io/badge/X-@ConorBronsdon-black?style=flat-square&logo=x)](https://x.com/ConorBronsdon)

</div>

---

![Create, search, export, plan and review a draft with substack-mcp](https://raw.githubusercontent.com/conorbronsdon/substack-mcp/2650bdd98f0e8b029538b917950e53b8aa9e18a2/docs/workflow-demo.gif)

The demo runs actual MCP handlers against offline sample data. No live API calls or publication occur. Follow the [draft workflow](docs/workflow.md) to create, find, export and review a post.

**Draft-only long-form posts; explicit public actions:** This server cannot publish or delete long-form posts. Post tools create and edit drafts only; you review and publish manually through Substack's editor. Public community comments/restacks are separately [experimental and consent-gated](docs/community-writes.md). Substack **Notes** also publish publicly: `create_note` and `create_note_with_link` publish short-form Notes immediately, because Notes have no draft state on Substack. Treat the Note tools as public-publish actions — there is no automatic preview step and no undo from this server. For a separate offline check, run `substack-mcp notes preview note.md`. The split is proportionate review, the piece of trust infrastructure for agents this server cares most about: the high-stakes surface gets a human gate, and the exception is stated loudly.

This server imposes no Bestseller-status check. Use an authenticated account with permission to manage the publication; individual operations depend on your Substack access. Connect through local stdio or self-hosted HTTP.

<a href="https://glama.ai/mcp/servers/conorbronsdon/substack-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/conorbronsdon/substack-mcp/badge" alt="substack-mcp MCP server" />
</a>

For 1.0 setup coverage and account eligibility, see [compatibility](docs/compatibility.md). Run `substack-mcp compatibility report` for an offline, shareable diagnostic report; [reporting guide](docs/compatibility-report.md). Maintainers can use the [release checklist](docs/release-checklist.md) and [distribution inventory](docs/distribution.md).

**Contents:** [Quick start](#quick-start) · [Setup](#setup) · [Tools](#tools) · [Operator CLI](docs/operator-cli.md) · [Draft workflow](docs/workflow.md) · [Analytics to draft](docs/analytics-to-draft.md) · [Export](docs/export.md) · [Markdown](docs/authoring.md) · [Multiple publications](#multiple-publications) · [Transports](docs/http-transport.md) · [Compatibility](docs/compatibility.md)

## Quick start

1. **Install and sign in.** Browser login needs the optional Playwright dependency:

   ```bash
   npm install @conorbronsdon/substack-mcp playwright
   npx playwright install chromium
   npx @conorbronsdon/substack-mcp login https://yourblog.substack.com --user-id 12345
   ```

   Use your own account's user ID ([how to find it](#find-your-account-user-id)). The session is saved only after a bounded
   authenticated read succeeds. To paste credentials instead, see
   [Option B](#option-b--get-your-credentials-manually).
2. **Verify a read.** `npx @conorbronsdon/substack-mcp doctor --json --check-auth` makes one
   bounded read per publication. It confirms read access, not your user ID or
   write permission.
3. **Connect your MCP client.** Add the server to
   [Claude Desktop or Claude Code](#2-configure-your-mcp-client), or use the
   [Codex plugin](#codex-plugin). Environment variables take precedence; omit
   them to use the stored browser-login session. A stored session token is never
   sent to a `SUBSTACK_PUBLICATION_URL` env var on a different origin (scheme,
   host and port; the path is ignored); startup fails instead, as it does when
   the stored URL or that env var is not a valid http(s) URL. Run
   `substack-mcp-login` for the other host, including a publication's custom
   domain. Only a stored token is checked. A token you set yourself, in
   `SUBSTACK_SESSION_TOKEN` or a `SUBSTACK_PUB_<KEY>_SESSION_TOKEN` triplet, has
   no recorded origin and is sent to whichever URL resolves, including the
   stored URL.
   Then ask your assistant:
   "How many Substack subscribers do I have?"
4. **Prepare a draft for review.** Follow the [draft workflow](docs/workflow.md):
   `create_draft`, `search_posts`, `export_draft`, `preflight_draft`, then
   `plan_draft_update` and `update_draft`. Long-form posts stay unpublished
   drafts until you publish them in Substack's editor. `create_note` and
   `create_note_with_link` publish immediately.

## Community walkthrough

Jonathan Price's [I used Codex to connect ChatGPT to Substack. Then it drafted this post.](https://craftandcontext.substack.com/p/i-used-codex-to-connect-chatgpt-to-substack)
walks through using Codex to install the MCP locally, connecting ChatGPT through
OpenAI's Secure MCP Tunnel, and creating a private draft for manual publication.
He used the connection to create the draft of the guide itself.

The guide documents his September 18, 2026 setup with version 1.2.0. Its reported
`get_post` 404 is fixed in 1.2.1. Client interfaces and access requirements can
change; use the [setup instructions below](#setup) for this package's current
configuration. This is a community walkthrough, not a hosted service provided
by this project.

## Setup

Requires **Node.js 22 or newer** (CI covers Node 22 and 24). Browser login additionally requires Playwright.

You can supply credentials two ways: paste them as env vars (below), or run the
optional **browser login** which captures and stores them for you.

### Option A — Browser login (optional, no manual cookie copying)

Install the server and optional Playwright dependency together in a local tools
directory, then sign in:

```bash
npm install @conorbronsdon/substack-mcp playwright
npx playwright install chromium
npx @conorbronsdon/substack-mcp login https://yourblog.substack.com --user-id 12345
```

`substack-mcp-login` remains a supported alias. Missing publication URL and user
ID are prompted. Supply your own account's user ID ([steps below](#find-your-account-user-id)); a post author's byline does
not verify your identity. The browser opens for sign-in, including any CAPTCHA.
Login then opens `<publication>/publish/home` and waits for the publication
session cookie; on custom domains this is `connect.sid` on the custom domain.
A bounded authenticated read must succeed before saving. The default flow verifies
read access, not the configured user ID or permission to write.

To derive your ID from the selected publication's authenticated session instead
of entering it manually, use:

```bash
npx @conorbronsdon/substack-mcp login https://yourblog.substack.com --verify-identity --profile work
```

`--verify-identity` reads the publication-host `/api/v1/user/profile/self` with
that host's cookie, requires a positive safe integer top-level ID, and then
performs the existing authenticated draft-list check before saving. Supplying
`--user-id` as well turns it into an assertion: a mismatch stops without saving
or replacing a profile, even with `--force`. No public profile, post byline,
other-host cookie or other-host endpoint is used as a fallback. The verified
mode's JSON result reports `user_identity: "verified"` and
`identity_source: "authenticated_publication_self_profile"`; it prints no ID.
This is an observation at login time, not a persisted identity attestation or
proof of write permission. Ordinary `doctor` continues to report identity as
unverified.

For subscriber tools or the calendar opt-in sync, add `--subscriber-access`.
Substack asks for a one-time "Confirm it's you" code (by email or authenticator
app) before it allows subscriber reads, and login prompts for it. See
[docs/subscriber-step-up.md](docs/subscriber-step-up.md).

Self-profile support on publication hosts has not been live-verified for every
Substack/custom-domain configuration. If the endpoint is unavailable, expired,
redirected or malformed, verified mode fails closed and saves nothing. The
existing manually configured-ID flow remains available and explicitly
unverified. A real browser run is still needed for [#150](https://github.com/conorbronsdon/substack-mcp/issues/150);
fixture tests are not evidence about the current sign-in UI.

Without `--profile`, login saves `~/.substack-mcp/session.json` (directory override:
`SUBSTACK_MCP_HOME`). The server uses this legacy session when publication
credential environment variables and `SUBSTACK_PROFILES` are unset.

**Default storage (`SUBSTACK_CREDENTIAL_STORE=file`):** sessions use AES-256-GCM with a key derived from the OS account and
machine. File permissions request `0600`; Windows access also depends on directory
ACLs. This is a machine-bound file, not an OS keychain or secret vault. Code
running as your OS user can derive the key. Use environment credentials if your
MCP client manages secrets for you.

**Optional OS keychain:** set `SUBSTACK_CREDENTIAL_STORE=keychain` in both the
login process and the MCP client's environment. macOS uses Keychain via
`/usr/bin/security`; Linux needs libsecret and `secret-tool` plus an unlocked Secret
Service; Windows uses Credential Manager through PowerShell's `PasswordVault`. All
three are exercised with synthetic credentials by the `keychain` CI workflow on
GitHub-hosted runners (an unlocked temporary macOS keychain and a gnome-keyring
session on Linux); desktop setups with locked keychains may still prompt. Login writes the selected account to the keychain, and the
server reads it there. Explicit keychain selection never reads the encrypted
file as a fallback. The keychain helps against other OS users, copied disks,
and some malware limited to file access. Code running as your user can usually
query the keychain. Keep the OS account and running code trusted.
On Linux, `secret-tool lookup` can exit 1 without an error message for either
an absent entry or a locked keyring. Named writes without `--force` search and
unlock first, and refuse overwrites when an entry is found.

#### Named profiles and migration

```bash
npx @conorbronsdon/substack-mcp login https://yourblog.substack.com --user-id 12345 --profile work
npx @conorbronsdon/substack-mcp profiles list
# Copy an existing legacy session without changing its file:
npx @conorbronsdon/substack-mcp profiles migrate --name personal
# Copy a file session or named file profile into the keychain; source remains:
npx @conorbronsdon/substack-mcp profiles migrate --to keychain
npx @conorbronsdon/substack-mcp profiles migrate --to keychain --name work
```

Keys start with a lowercase ASCII letter and contain only lowercase letters,
digits and hyphens, up to 64 characters. Existing profiles require explicit
`--force` to replace. List output contains keys, readability status, publication origins and file save
times; it excludes cookies and user IDs. Unreadable profiles remain visible but
cannot be selected. Save time records local persistence, including migration; it
is not token issuance or expiration time. Listing is bounded to 32 profiles.

Profile storage requires a local filesystem supporting hard links (such as NTFS
or a typical Linux filesystem), so creation can install a complete encrypted file
without overwriting an existing name. FAT/exFAT and some network mounts are not
supported: set `SUBSTACK_MCP_HOME` to a suitable local directory. Do not use
`--force` to work around an unsupported filesystem.

Set `SUBSTACK_PROFILES=work,personal` in your MCP client's environment to select
up to 32 distinct profiles. Remove all publication credential variables first:
combining profile selection with legacy or named credential variables is an
error, including empty variables. Missing, corrupt or invalid selected profiles
stop startup; they never fall back to another account. Profiles on disk are
never activated by discovery. With multiple profiles, tools require an explicit
publication key and CLI reads require `--publication`.

To roll back, unset `SUBSTACK_PROFILES` and restore your previous environment
configuration. Migration preserves the legacy session byte-for-byte. These files
use the existing encryption format. `profiles list` lists file profiles; select
keychain profiles explicitly with `SUBSTACK_PROFILES` after migration or login.
Run `substack-mcp status --json` for offline configuration diagnostics or
`substack-mcp doctor --check-auth --json` for a bounded read per selected account.

### Option B — Get your credentials manually

Open your Substack in a browser, then:

1. **Session token:** For custom domains, open DevTools → Application → Cookies → `https://your-custom-domain` and copy `connect.sid` from the publication's own domain (URL-encoded string starting with `s%3A`). Do not copy `substack.sid` from substack.com: it is a different session that the custom domain's admin API rejects with 403. For `*.substack.com` publications, use `connect.sid` on that host or `substack.sid` on `.substack.com`. The token must match the host of `SUBSTACK_PUBLICATION_URL`, with the `.substack.com` fallback only for Substack-hosted publications.
2. **User ID:** Follow [Find your account user ID](#find-your-account-user-id). Do not use a publication post's byline ID: publications can have multiple authors. This server does not independently verify the supplied ID.
3. **Publication URL:** Your Substack URL, including custom domain if you have one (e.g., `https://newsletter.yourdomain.com` or `https://yourblog.substack.com`)

### Find your account user ID

1. In Substack, open **your own account profile** and copy its handle (the part after `@` in `https://substack.com/@your-handle`). A publication URL or another author's profile is not your account handle.
2. Open `https://substack.com/api/v1/user/your-handle/public_profile` with that handle substituted. Read the top-level numeric `id` in the JSON response; do not use an ID nested under a publication or post byline. This public profile endpoint is also used by this server's anonymous profile lookup.
3. Confirm that the response's `handle` and name match the account you will sign in with. Supply the top-level `id` to `login --user-id` or `SUBSTACK_USER_ID`. A public profile lookup identifies the handle you entered; the browser-login read check does **not** prove that the cookie belongs to that ID. Recheck the account before any write operation.

### 2. Configure your MCP client

#### Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "substack": {
      "command": "npx",
      "args": ["-y", "@conorbronsdon/substack-mcp"],
      "env": {
        "SUBSTACK_PUBLICATION_URL": "https://yourblog.substack.com",
        "SUBSTACK_SESSION_TOKEN": "your-session-token",
        "SUBSTACK_USER_ID": "your-user-id"
      }
    }
  }
}
```

[Claude Code and Codex plugin setup](docs/plugins.md) is available alongside
manual MCP configuration. The repository marketplace and local plugin are
separate from curated-directory acceptance or hosted ChatGPT support.

#### Claude Code

Add to your `.mcp.json`:

```json
{
  "mcpServers": {
    "substack": {
      "command": "npx",
      "args": ["-y", "@conorbronsdon/substack-mcp"],
      "env": {
        "SUBSTACK_PUBLICATION_URL": "https://yourblog.substack.com",
        "SUBSTACK_SESSION_TOKEN": "your-session-token",
        "SUBSTACK_USER_ID": "your-user-id"
      }
    }
  }
}
```

### 3. Verify

Ask your AI assistant: "How many Substack subscribers do I have?"

Tool output compatibility, response limits and versioning are documented in
[the tool contract](docs/tool-contract.md).

### Operator diagnostics

The CLI exposes operator commands and configuration checks through the same MCP
handlers and credential resolution as the server. `drafts create` writes one
private draft and `images upload` returns a publicly fetchable (unlisted) image
URL for it; the other operator commands read:

```sh
substack-mcp status --json
substack-mcp doctor --json --check-auth
substack-mcp drafts list --limit 10
```

Commands, the JSON envelope, exit codes, request deadlines and response limits
are documented in [operator CLI and diagnostics](docs/operator-cli.md).

## Tools

Every tool declares explicit MCP side-effect annotations; see
[tool annotations](docs/tool-contract.md#tool-annotations). Tool descriptions carry the
authoritative wording.

### Access levels

Set `SUBSTACK_ACCESS` to limit what an assistant can change. Tools outside the
level are never registered, so a client cannot list or call them:

| `SUBSTACK_ACCESS` | Available |
|---|---|
| `read` | Reads only. Nothing on Substack can be changed |
| `drafts` | Reads, `create_draft`, `update_draft`, `update_draft_tags` and `upload_image` (which returns a public, unlisted URL). No Notes, comments, restacks or subscriber changes |
| `full` (default) | Every tool |

```json
"env": {
  "SUBSTACK_ACCESS": "drafts"
}
```

`drafts` suits an assistant that also reads comments, public posts or other text
you did not write: nothing in that text can lead it to publish a Note through
this server. Any other value, including a blank one, stops startup. The level
applies to MCP tools on stdio and HTTP, for every configured publication. It does
not limit CLI commands you run yourself or opt-in tools that write only to this
computer.

Versions up to and including 1.7.0 ignore this setting and offer every tool. If
`substack-mcp status --json` does not report `access`, upgrade before relying on it.

### Read

| Tool | Description |
|------|-------------|
| `get_subscriber_count` | Get your publication's current subscriber count |
| `list_subscribers` | Read a bounded page of private subscriber records |
| `search_subscribers` | Filter and page private subscriber records; optional activity, date, flags and revenue fields |
| `get_subscriber` | Look up membership by exact email; reconcile pending additions |
| `list_published_posts` | List published posts with pagination |
| `get_publication` | Read projected publication identity/settings, verify the configured host, and report missing fields; does not verify account identity or role |
| `list_publication_tags` | Read tag definitions, including hidden tags by default, with bounded local pagination |
| `get_post_tags` | Resolve post tag associations; preserves unresolved IDs and reports empty-result identity uncertainty. Draft coverage is currently live-verified only for empty responses |
| `search_posts` | Search a publication archive by query and status; bounded pages with continuation metadata |
| `plan_draft_update` | Review proposed changes, preflight and a receipt for best-effort stale detection; no writes |
| `export_draft` | Editable Markdown, exact original body, conversion diagnostics, preflight and editor link |
| `preflight_draft` | Read-only checks for title, audience, body structure, images, and paywalls, with an editor link; optionally adds Substack's own prepublish errors and suggestions |
| `list_drafts` | List draft posts |
| `get_post` | Get full content of a published post by ID |
| `get_draft` | Get full content of a draft by ID |
| `get_post_comments` | Get comments on a published post |
| `get_sections` | List your publication's sections (categories) with their IDs |
| `get_post_analytics` | Get a published post's stats (views, opens, signups, subscribes, reactions) by ID |
| `rank_posts` | [Rank posts](docs/analytics-rankings.md) by views, opens, sends, rates, signups, subscribes, estimated value or date, keeping null and missing values distinct |
| `get_publication_stats` | [Read dashboard summary and ranged publication metrics](docs/analytics-rankings.md), with missing and unavailable states |
| `get_audience_report` | [Read aggregate audience, retention, churn, referral and growth reports](docs/audience.md) |
| `get_growth_sources` | [Read bounded growth source attribution](docs/analytics-rankings.md) and optional events |
| `list_incoming_recommendations` | [List publications that recommend yours](docs/analytics-rankings.md#recommendations), with start date, active state and dashboard-attributed subscribers |
| `list_outgoing_recommendations` | List whom your publication recommends (can be partial). This is not who recommends it; use `list_incoming_recommendations` for that |
| `list_outgoing_recommendation_stats` | List subscribers your publication has sent to the publications it recommends |
| `list_scheduled_posts` | List posts scheduled for future publication (read-only; scheduling stays in Substack's editor) |
| `get_user_profile` | Read a minimal public user profile by handle, anonymously |
| `get_profile_feed` | Read one public profile feed page with cursor continuation, anonymously |
| `get_note_thread` | Read a public Note, ancestors and one replies page, anonymously |
| `list_public_posts` | Read a bounded public archive page, anonymously |
| `get_public_post` | Read an anonymous public post by URL with body status and truncation flags |

### Public reading

These five tools use a separate anonymous reader. It sends only `User-Agent` and
`Accept`, never the configured publication cookie or other credentials. The
configured publication selects the default archive origin; callers may supply an
allowlisted HTTPS publication origin. Allowed hosts are `substack.com`, one-label
`*.substack.com`, configured publication origins, and exact origins in
`SUBSTACK_PUBLIC_READ_ORIGINS` (comma-separated HTTPS origins without ports,
paths or userinfo). Redirects are rejected. A `*.substack.com` publication may
redirect to its custom domain (for example, `lenny.substack.com`); JSON reads do
not follow that redirect. Add the custom HTTPS origin to
`SUBSTACK_PUBLIC_READ_ORIGINS` and read through that origin. With multiple
publications, the `publication` key remains required for every publication tool.

Profile feed pages are upstream-sized; `has_more: null` means the upstream omitted
continuation metadata. Thread pages can omit replies when `more_branches` or
`next_cursor` is present; `completeness: "unknown"` means continuation metadata
was omitted.
Archive full pages have `has_more: null` because no total is returned. Public
post `body_status` is a heuristic based on audience and body presence; it does
not establish full access. The anonymous reader does not use subscription
entitlements. For your own subscriptions, inbox and Notes feed, see the optional
reader research tools below; they use a separate reader session, never the
publication session.

### Optional reader research

On local stdio, `SUBSTACK_READER_RESEARCH=1` with the separate reader credential
(`SUBSTACK_READER_SESSION_TOKEN` and `SUBSTACK_READER_USER_ID`) adds four
read-only tools for the account you read with: `list_reader_subscriptions`,
`list_reader_inbox` (with read, saved and archived state), `get_reader_notes_feed`
and `get_reader_post`. Each makes one bounded GET to `substack.com`, reports
truncation, and returns only what Substack serves to that account. Off by
default; no publication parameter, and no publication session is ever used. See
[reader research](docs/reader-research.md).

### Optional local archive and historical analytics

On local stdio, enable `SUBSTACK_ARCHIVE=1` for offline full-text search
or `SUBSTACK_HISTORY=1` for per-post comparisons. Both are off by default.
Call `sync_publication` to save a page locally. Nothing syncs automatically.
With history enabled, use `compare_publication_history` for changes across
synced posts and `get_post_history` for one post's observations.
See [setup, examples and storage](docs/publication-memory.md).

### Optional subscriber export

Experimental. With `SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1`, `substack-mcp
subscribers export` writes every matching subscriber, including email addresses,
to one CSV file on your computer. It supports the `search_subscribers` filters,
column selection (including the `activity_rating` engagement column) and
per-column blank counts. Each run needs `--confirm-subscriber-pii` and a
`--purpose`. The summary includes the file path, purpose, columns and counts.
Subscriber rows stay in the CSV. On local
stdio, also setting `SUBSTACK_SUBSCRIBER_EXPORT_TOOL=1` and a private `SUBSTACK_SUBSCRIBER_EXPORT_DIR` adds an
`export_subscribers` tool with the same behavior. It is never offered over HTTP.
See [subscriber export](docs/subscriber-export.md) for consent, file location
and spreadsheet safety.

### Optional agent feedback

On local stdio, `SUBSTACK_AGENT_FEEDBACK=1` adds a `send_feedback` tool and an
optional `intent` field on every other tool, so agents can report errors, missing
capabilities or confusing output. Reports and a call log (tool, intent,
outcome, never other arguments) stay in a private local folder (owner-only on
macOS and Linux; on Windows the folder's access rules apply); read them with
`substack-mcp feedback list`. Off by default; nothing is sent anywhere. See
[agent feedback](docs/agent-feedback.md).

### Archive search and draft review

`search_posts` accepts `query` (1–500 characters), `status` (`published`, `drafts`,
or `scheduled`, default `published`), `offset` (default 0), and `limit` (1–50,
default 25). It makes one authenticated archive request and returns projected
metadata, `returned`, `total`, `has_more`, and `next_offset`. Continue with
`next_offset` and the same query/status. When Substack omits the total and a
page is full, `has_more` is null (unknown); another page may be empty. Substack
controls matching and indexing: this is not a guaranteed full-text scan. Use
`get_post` or `get_draft` to retrieve full content. Pagination is not a snapshot;
concurrent edits can move results between pages.

To check a local Markdown body before creating a draft, run

```sh
substack-mcp drafts check post.md
substack-mcp drafts check post.md --strict
```

The installed CLI converts the file and runs the same static body checks
offline. No login, uploads or draft writes are involved. JSON output includes
counts, findings by editor block and unsupported Markdown by source line
and column. It omits your source text. Exit 0 means no blocking findings.
Unsupported Markdown and errors exit 1, as do warnings with `--strict`.
Invalid input exits 2. Choose a regular UTF-8 file up to 1 MiB and
200,000 characters. Title, audience and Substack rendering still need review.

`preflight_draft` accepts `draft_id`, reads it once, and returns `checks_passed`,
findings with severity/code/message, content counts and an editor link. It checks title,
audience, JSON/body shape, image wrappers and HTTPS sources, and paywall count
and edge placement. Unknown nodes and external images produce review warnings.

The static review also points to affected top-level blocks, numbered from 1.
It flags missing image descriptions, links that may fail in email, multiple
link marks on one text run, unpaired footnotes and explicit placeholders
such as `[TODO]` or `[INSERT LINK]` outside code. Review decorative images
and intentional examples manually. Nested paywalls produce a structural
error. These checks never visit a destination or quote private link targets.
They also run on exported drafts and proposed updates.

Bodies over two million characters, 10,000 nodes, or depth 100 are not fully
checked; `counts.complete` is false and aggregate checks are skipped after a
scan limit. Unknown-node warnings name up to five types for editor review.

With `substack_check: true`, it also makes one more read: Substack's own
prepublish validator (`GET /api/v1/drafts/{id}/prepublish`, the check the editor
runs before its publish dialog). The result comes back separately as
`substack_check` with `errors` and `suggestions` (up to 50 each, 300 characters
each) and never changes `checks_passed` or `findings`. The endpoint is
undocumented and its response shape is not yet live-verified: any failure or
unexpected shape returns `substack_check.status: "unavailable"` with a reason, and
the static checks still return. A clean result is not publish approval.
This is a focused static check, not full ProseMirror validation or
publish approval. It does not fetch links/images, verify access settings, or
prove final rendering. Review the draft in Substack; no content is modified.

Both tools require `publication` when multiple publications are configured.

### Write (private drafts; image upload returns a public URL)

| Tool | Description |
|------|-------------|
| `create_draft` | Create a new draft from markdown (private) |
| `update_draft` | Apply a reviewed change receipt; recheck unpublished state and report readback outcomes |
| `update_draft_tags` | [Plan or change draft tags](docs/draft-tags.md); dry-run by default, draft-only, with one readback after writes |
| `upload_image` | Upload an image to Substack's CDN from a file, data URI or [public HTTPS URL](docs/remote-images.md) — returns a publicly-fetchable (unlisted) URL |

### Review before changing a draft

In 0.9, call `plan_draft_update`, review its output, then call `update_draft` with
the same fields and returned receipt. Published or known stale drafts are
rejected. The read/write race remains; check readback outcomes and review in
Substack. The CLI shares this flow through `drafts plan` and `drafts apply`.
Use `text_edits` for literal corrections that keep native blocks and formatting,
`insert_blocks` to add YouTube, button or Substack post card blocks at reviewed
positions, and `insert_mentions` to turn text into a native mention of a person.
The same flow changes the slug, SEO and social title/description, a
Substack-hosted cover image (upload it with `upload_image` first), comment
permissions and default comment sort, sending only the fields you request.
See [draft changes and migration](docs/draft-changes.md) for examples and limits.

### Public community writes (experimental)

| Tool | Description |
|------|-------------|
| `create_post_comment` | Comment at a configured publication; preview by default, **publishes immediately** when live |
| `restack` | Restack a post or Note as a separate reader account; preview by default, **publishes immediately** when live |

Live attempts require `SUBSTACK_EXPERIMENTAL_COMMUNITY_WRITES=1`,
`dry_run=false`, `confirm_publish=true` and explicit approval of the exact
account, target and text. Restacks additionally need a separate reader session.
Both tools check the authenticated identity before writing, attempt one POST,
and report bounded readback outcomes without automatic retries. The endpoints
have source evidence; live verification remains pending. See
[setup, credential routing, consent and limitations](docs/community-writes.md).

### Preview a Note offline

```sh
substack-mcp notes preview note.md
substack-mcp notes preview note.md --url https://example.com/article --html > preview.html
```

Open the optional HTML file locally. It approximates formatting and shows link
destinations, image placeholders and the proposed card URL without fetching
them. The default JSON includes the same converted Note body used by the public
tools. Keep both outputs private. No login, network, upload or publication is
involved. There is no saved Substack draft or approval token.

Use a regular UTF-8 Markdown file up to 1 MiB and 200,000 characters. The
optional card URL must use HTTPS without credentials. Errors go to stderr
with exit code 2. Review the final text and destination separately before any
public action.

### Publish (Notes — public immediately)

| Tool | Description |
|------|-------------|
| `create_note` | Publish a Substack Note (short-form, **publishes immediately**) |
| `create_note_with_link` | Publish a Note with a link card attachment (**publishes immediately**) |

Notes have no draft state on Substack, so there is no draft-first option for these two tools.

### Subscriber management

`add_free_subscriber` adds one consenting reader to the free newsletter. It is
a distribution change: that reader may receive future newsletter emails. It
can request a welcome email with `send_welcome_email: true` (off by default).
It never grants paid access or overrides Substack's
suppression of previously unsubscribed addresses. Its MCP annotations identify
it as an external write (`readOnlyHint: false`, `openWorldHint: true`).

```json
{"email":"reader@example.org","consent_confirmed":true,"consent_evidence":{"source":"booking:message-id","recorded_at":"2026-09-01T00:00:00Z"},"dry_run":true}
```

Dry-run is the default. After checking actual newsletter consent, set
`dry_run: false` to execute. Live adds require the source reference and timestamp
in `consent_evidence`; this attestation is echoed with the publication key for
auditing and does not replace checking the underlying consent record.
Multi-publication configurations also require the
`publication` selector, just like every other tool.

Results distinguish `existing`, `dry_run`, `verified`, `blocked`, and
`unverified`, `busy`, and `retryable`. `busy` performs no write; wait for the
other operation. `retryable` means authentication or rate limiting refused the
request; resolve that condition before explicitly retrying. An empty API acknowledgement is **not** proof of addition.
`verified` means an exact membership lookup succeeded after the request; it
does not prove that this request originally created the membership. Dashboard
data can lag. A missing reader may also have previously unsubscribed.

For `unverified`, recheck with `get_subscriber`; never automatically repeat the
add. For `blocked`, review in Substack without bypassing suppression. Automated
callers must persist an attempt ledger **before** sending each live request.
The client's in-memory duplicate guard does not survive restarts or separate
HTTP sessions. Keep subscriber identities and consent evidence out of shared
repositories, prompts to unapproved public services, and routine logs.

Implementation and live verification notes: [subscriber API](docs/subscribers.md).

For Google Calendar booking opt-ins, the [calendar sync helper](docs/calendar-sync.md)
provides a bounded Gmail scan, latest-answer selection, a private durable attempt
ledger, and read-only reconciliation after uncertain writes. Scheduling is an
explicit local setup step; installing the MCP does not start a background job.

### Prompts and resources

**Optional [voice and editorial workflows](docs/editorial.md)** for local stdio clients

- Run `substack-mcp voice list` and `substack-mcp voice config --register newsletter` (or `voice config ./voice.md`) to check a profile and print local configuration without exposing its contents.
- Set `SUBSTACK_VOICE_PROFILE=~/.config/write-like-me/voice.md` to draft or check copy with `write_in_my_voice` using your existing [write-like-me](https://github.com/conorbronsdon/write-like-me) profile.
- Set `SUBSTACK_MANAGING_EDITOR=1` to compare recent posts, check reader questions and plan the next issue with `managing_editor`.

Each works independently. Both are off by default. The separate
[managing-editor](https://github.com/conorbronsdon/managing-editor) skill can also plan issues
from supplied material without either setting.

Clients that support MCP prompts (often shown as slash commands) get four
default workflows. Each one only tells the model which existing tools to chain, so a
prompt adds no endpoint, write path or permission:

| Prompt | What it does |
|--------|--------------|
| `review_draft` | `export_draft`, then `preflight_draft` with `substack_check`; reports static findings, Substack's own findings and an editorial read separately. Edits go through `plan_draft_update` and `update_draft` only after you approve |
| `what_worked` | Unfiltered archive `rank_posts` by subscribes/open rate in both directions, separately from `get_publication_stats` and `get_growth_sources` over a window (default 90 days), with sources and missing values kept explicit |
| `draft_from_idea` | Checks past posts and drafts with `search_posts`, proposes an outline, and after approval creates a private draft and preflights it |
| `plan_notes` | Proposes Notes that resurface recent posts as text only. It never calls `create_note`: Notes publish immediately, so you post each approved one yourself |

With several publications configured, each prompt takes a required `publication`
argument that accepts only the configured keys, matching the tools' enum. The
keys are listed in the argument description and offered through argument
completion; an unknown key is rejected.

The `substack://publications` resource lists the configured publications (key,
label, origin) from local configuration, so a client can load them without a
tool call. It makes no request and contains no credentials.

### Intentionally excluded

- **Publish posts** — Publishing long-form posts should be a deliberate human action (Notes are the documented exception above)
- **Delete** — Too destructive for an AI tool
- **Schedule** — Use Substack's editor for scheduling. (`list_scheduled_posts` *reads* what you've queued there, but this server never creates, edits, or cancels a schedule.)

For an always-on scheduler with durable cloud state and weekly email reports, see [Cloud Calendar sync](docs/cloud-calendar-sync.md).

## Multiple publications

Running more than one publication behind a single server? Set a `SUBSTACK_PUB_<KEY>_*` triplet per publication instead of the plain `SUBSTACK_*` vars. `<KEY>` is any name you choose (letters, digits, underscores) — it becomes the publication's lowercase, hyphenated key, e.g. `KEVIN_MULDOON` → `kevin-muldoon`.

```json
"env": {
  "SUBSTACK_PUB_KEVIN_MULDOON_PUBLICATION_URL": "https://kevinmuldoon.substack.com",
  "SUBSTACK_PUB_KEVIN_MULDOON_SESSION_TOKEN": "token-1",
  "SUBSTACK_PUB_KEVIN_MULDOON_USER_ID": "111",
  "SUBSTACK_PUB_SAPERE_PUBLICATION_URL": "https://sapere.substack.com",
  "SUBSTACK_PUB_SAPERE_SESSION_TOKEN": "token-2",
  "SUBSTACK_PUB_SAPERE_USER_ID": "222"
}
```

Each triplet is independent, and setting *any* `SUBSTACK_PUB_<KEY>_*` variable declares that publication. An incomplete triplet — a missing variable, an empty value, or a whitespace-only value — fails startup with an error naming the key, rather than silently dropping that publication. That matters because a dropped publication is not "one fewer publication": drop the only one and the server falls back to your stored browser-login session; drop one of two and every tool loses its `publication` parameter, so a call meant for the dropped publication routes silently to the surviving one.

Keys are compared case-insensitively, with `_` folded to `-`. Two names that resolve to the same key (`SUBSTACK_PUB_ALPHA_*` and `SUBSTACK_PUB_Alpha_*`) are a startup error too — merging them silently would let one publication's URL pair with another's session token.

`<KEY>` accepts ASCII letters, digits, and underscores; the three suffixes must be uppercase and the whole name must have no stray whitespace. Anything that begins with `SUBSTACK_PUB_` but does not fit that shape — a hyphen in the key, a lowercase suffix, an accented character, a trailing space — is a startup error naming the variable, not a variable that gets quietly ignored. For the same reason as above: an ignored publication is not one fewer publication, it is a silent reroute to a different one.

With two or more publications configured, every publication tool gains a **required** `publication` parameter — one of your configured keys (e.g. `kevin-muldoon`, `sapere` above). The calling model must specify one on every publication call; an unrecognized value is rejected before any Substack API call is made, so a stray write can't land on the wrong publication. **With exactly one publication configured** — the common case, whether via plain `SUBSTACK_*` vars or a single `SUBSTACK_PUB_<KEY>_*` triplet — **no `publication` parameter is added at all**; every tool's schema is unchanged from single-publication mode.

Don't mix the two styles: if any `SUBSTACK_PUB_<KEY>_*` var is set, the plain `SUBSTACK_*` vars are ignored (with a startup warning) rather than treated as an unnamed extra publication.

The account-wide `restack` tool uses an explicit reader `account_user_id` instead of a `publication` parameter. Its reader credential is configured separately; it never uses a publication session.

`SUBSTACK_USER_AGENT` and `SUBSTACK_REQUEST_TIMEOUT_MS` apply to every configured publication — they are not per-publication. Browser login also supports explicit named profiles; see [Named profiles and migration](#named-profiles-and-migration).

## Token expiration

Substack session tokens expire periodically (typically ~90 days). If you get authentication errors, re-run `substack-mcp login` to refresh the stored session, or copy a fresh cookie from DevTools on the matching publication host and update the env var. Custom domains require their own `connect.sid`, not substack.com's different `substack.sid` session (which the custom domain rejects with 403). For `*.substack.com` publications, use `connect.sid` on that host or `substack.sid` on `.substack.com`. Then run `substack-mcp doctor --check-auth` to verify access.

A 403 (`auth_reason` of `forbidden` or `forbidden_non_json`) on one tool while others work is usually not an expired token; see [Authentication reasons](docs/errors.md#authentication-reasons).

## Custom domains & Cloudflare

This section covers authenticated creator API calls. Anonymous public reading
uses the [public reading](#public-reading) origin rules above.

Substack publications served on a custom domain (e.g. `blog.example.com`) sit behind Cloudflare, which can reject non-browser requests with `403 error code: 1010`. To avoid this, the server sends a browser `User-Agent` and a `Referer` by default, and uses the configured publication URL.

- **Match the host and cookie.** If using the canonical `*.substack.com` URL, use its host session or the `.substack.com` fallback. A custom-domain `connect.sid` pairs with the custom-domain `SUBSTACK_PUBLICATION_URL`.
- **Override the User-Agent** (optional) via `SUBSTACK_USER_AGENT` if you need a different browser signature:

```json
"env": {
  "SUBSTACK_PUBLICATION_URL": "https://yourblog.substack.com",
  "SUBSTACK_SESSION_TOKEN": "your-session-token",
  "SUBSTACK_USER_ID": "your-user-id",
  "SUBSTACK_USER_AGENT": "Mozilla/5.0 ..."
}
```

## Request timeout

Every request to Substack is bounded by a 30-second deadline. Node applies no request timeout of its own — only a 10-second *connect* timeout — so a host that accepts the connection and then goes silent (a proxy that drops packets rather than refusing them) would otherwise hang a tool call indefinitely. A request that hits the deadline fails with a `TimeoutError` naming the endpoint and the limit.

Raise or lower it with `SUBSTACK_REQUEST_TIMEOUT_MS` (milliseconds; a non-numeric or non-positive value is ignored with a warning and the default is used):

```json
"env": {
  "SUBSTACK_REQUEST_TIMEOUT_MS": "60000"
}
```

## Transports

By default the server speaks MCP over **stdio**, which the client configurations
above assume. Set `MCP_TRANSPORT=http` for a stateless Streamable HTTP server
(`POST /mcp`, `GET /health`) in a persistent, self-hosted deployment. Setup,
listener variables and the security model are in [HTTP transport](docs/http-transport.md).

### What this listener will accept

The HTTP listener starts closed: loopback `Host` and `Origin` allowlists by
default, an optional bearer token (`MCP_HTTP_TOKEN`) and a 10 MiB body cap. Host
and Origin checks are not authentication; set a token wherever other processes
can reach the port. See the [listener policy](docs/http-transport.md#what-this-listener-will-accept).


Versioned GHCR images and transport verification: [container distribution](docs/containers.md).

## Typed errors

API failures map to typed errors (`AuthenticationError`, `RateLimitError`,
`ValidationError`, `NotFoundError`, `ServerError`, `TimeoutError`, and the base
`SubstackAPIError`). The status mapping and error-body parsing are documented in
[typed errors](docs/errors.md).

## Draft export

Use `export_draft` for a read-only Markdown/JSON bundle, or run:

```sh
substack-mcp export 42 --output draft-export.json
substack-mcp export 42 --format markdown --output draft.md
```

Markdown exports retain the exact original body in a `.source.json` sidecar.
Inspect `unsupported_nodes` before reuse. Existing files require `--force`.
See [export and CLI behavior](docs/export.md) for publication selection, limits,
partial exports and file recovery.

## Markdown support

Drafts accept CommonMark/GFM Markdown: headings, nested bold/italic/strikethrough,
links and reference links, images with captions and linked destinations, nested
lists with starting numbers, code, blockquotes, rules and hard breaks. A standalone
`<!-- paywall -->` block adds one paywall to a long-form draft.

Unsupported content returns `unsupported_nodes` before a write. After reviewing
those diagnostics, draft callers can explicitly set `allow_unsupported: true`
to retain literal fallbacks. Tables remain Markdown inside code blocks; native
tables, callouts and arbitrary embeds are not advertised as supported. Footnotes
in top-level paragraphs map to the editor's native footnotes in long-form drafts.
Notes reject unsupported conversion before either publication or attachment
creation and have no fallback override.

See [Markdown authoring](docs/authoring.md) for mappings, limits, compatibility
changes and the distinction between offline fixtures and live editor checks.

## Important notes

- This server uses Substack's **unofficial API**. It may break if Substack changes their endpoints.
- Session tokens are sent as cookies. Keep your `SUBSTACK_SESSION_TOKEN` secure.
- The server checks your credentials on startup, *after* the MCP handshake completes, and only warns — it never blocks startup on a network call. Tools still error individually if the token is expired, which is where the failure is actionable.
- `SIGTERM` and `SIGINT` are handled: the server closes its transport and exits 0, so `docker stop` returns promptly instead of waiting out the grace period.

## Development

For opt-in live read checks, see [live contract evidence](docs/live-contract-evidence.md).
The probe is disabled in ordinary CI and never publishes or writes.

Before releasing, run `npm run test:package`. It installs the built tarball with production dependencies in a clean temporary directory, checks both executable entrypoints, and verifies the MCP version and the complete registered tool catalog without real credentials.

```bash
git clone https://github.com/conorbronsdon/substack-mcp.git
cd substack-mcp
npm install
npm run build
```

Run locally:
```bash
SUBSTACK_PUBLICATION_URL=https://yourblog.substack.com \
SUBSTACK_SESSION_TOKEN=your-token \
SUBSTACK_USER_ID=your-id \
npm start
```

## Contributing

Issues and pull requests are welcome. Because this server uses Substack's unofficial API, the most useful contributions are fixes when an endpoint changes. If a tool stops working, open an issue with the tool name and the error. The safe-by-design boundary stays: no publish, no delete, no schedule for long-form posts. Notes publish immediately by design and must keep saying so loudly in their descriptions.

## About

Built and maintained by [Conor Bronsdon](https://github.com/conorbronsdon) for the [Chain of Thought](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=substack-mcp) podcast production workflow, where it drafts and reviews newsletter posts before a human hits publish. Conor hosts Chain of Thought, a show about AI infrastructure and how practitioners actually build with it. More tools for creators live in [ai-tools-for-creators](https://github.com/conorbronsdon/ai-tools-for-creators). Find Conor on X at [@ConorBronsdon](https://x.com/ConorBronsdon).

**Companion tools:**
- [Transistor MCP](https://mcp.transistor.fm): Transistor.fm's official MCP server. Episodes, publishing, and analytics.
- [podcastindex-mcp](https://github.com/conorbronsdon/podcastindex-mcp): search the Podcast Index and track guest appearances
- [op3-mcp](https://github.com/conorbronsdon/op3-mcp): report downloads, listener geography, and apps from OP3
- [apple-podcasts-mcp](https://github.com/conorbronsdon/apple-podcasts-mcp): pull plays, followers, and per-episode listening from Apple Podcasts Connect
- [gsc-mcp](https://github.com/conorbronsdon/gsc-mcp): query search performance, keywords, and sitemaps in Google Search Console
- [podcast-benchmark](https://github.com/conorbronsdon/podcast-benchmark): benchmark a show against its peers using only public data

**Writing tools** (agent skills unless noted)

- [managing-editor](https://github.com/conorbronsdon/managing-editor): decide what to publish next, turn a backlog into a calendar, or review how a piece performed; it can read your archive, analytics, and comments through substack-mcp
- [write-like-me](https://github.com/conorbronsdon/write-like-me): build a voice profile from your own writing, then draft and check posts against it
- [avoid-ai-writing](https://github.com/conorbronsdon/avoid-ai-writing): audit and rewrite AI writing patterns; its validator warns when a rewrite drops a negation or hedge, makes an approximate figure exact, or swaps figures between statements
- [avoid-ai-writing-mcp](https://github.com/conorbronsdon/avoid-ai-writing-mcp) (MCP server): the avoid-ai-writing detector as a local, deterministic MCP server
- [fact-check](https://github.com/conorbronsdon/fact-check): list every checkable claim in a draft and check each one against primary sources; it flags and never edits

For example, use managing-editor to pick a reader question for the next issue. Draft an answer with write-like-me, review the wording with avoid-ai-writing, then use fact-check to verify the figures against the original sources. Resolve any flags before calling `create_draft`. The post stays unpublished for your review.

---

## Disclaimer

*This is an independent personal project, not affiliated with, sponsored by, or endorsed by any company. All views expressed are my own.*

## Codex plugin

The repository includes a Codex manifest at `.codex-plugin/plugin.json` and an
MCP configuration at `.mcp.json`. It runs the published npm package over stdio
using `npx`; Node.js and npm must be available. The package version is pinned
in `.mcp.json`, so upgrading the plugin's server is an explicit change.

Configure your Substack credentials outside the plugin using the environment
variables or browser-login session described above. Never commit a session
token. Installation does not authenticate an account or grant approval to post.
Long-form posts remain drafts; Notes publish immediately.

## License

MIT
