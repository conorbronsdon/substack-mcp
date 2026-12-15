# Privacy

substack-mcp is software you run yourself. The maintainer operates no hosted
service and receives none of your data. The package contains no telemetry,
analytics or crash reporting.

`compatibility report` prints package/runtime versions, aggregate catalog counts
and static configuration/authentication outcomes. It omits origins, profile keys,
account IDs, credentials, local paths and raw upstream output. It is offline by
default; `--check-auth` sends one bounded authenticated GET to the explicitly
selected publication. Reports are never submitted automatically.

The optional [editorial workflows](docs/editorial.md) are local stdio features.
Reading a voice resource or requesting the voice prompt shares the full
configured Markdown with the MCP client and potentially its model provider.
The managing editor prompt and brief resource request up to five pages of
publication email statistics from Substack. Neither stores a local history.

## What the server and CLI send, and where

The separate archive and history settings enable explicit `sync_publication`
calls. Each reads publication context and a published feed page, optionally
fetching up to ten post bodies. SQLite files in the MCP home directory's
`memory` folder are unencrypted. They can contain paid text, metadata and
analytics. Search excerpts and history read by a client may reach its model
provider. Data remains after access changes, upstream deletion or disabling
the feature. Stop the server and remove the memory directory to erase all
local indexes and observations. See [storage details](docs/publication-memory.md).

| Destination | When | What is sent |
| --- | --- | --- |
| The Substack publication you configure | MCP tool calls, and CLI commands that read or write Substack data (`status`, `--help` and other local commands make no request) | Your Substack session cookie and the request needed for that operation: reading posts, drafts, statistics or subscribers; creating or updating drafts; uploading images; publishing Notes; posting explicitly consented public comments; adding consented free subscribers |
| `https://substack.com` | Experimental `restack` live calls only, with separately configured reader credentials and exact per-call consent | Reader `substack.sid`, identity check, selected target ID and one profile-feed readback. This cookie is never forwarded to publications or anonymous public-reader tools |
| `https://substack.com` | Opt-in reader research tool calls (`SUBSTACK_READER_RESEARCH=1`, local stdio only) | Reader `substack.sid` and one GET per call for your subscriptions, inbox, "for-you" feed or a post by ID. The server requests no mutation and stores no results locally. Substack may record views |
| The public page of your publication, and any host it redirects to | The subscriber-count read, when Substack's API does not return a count | A plain HTTPS request with no cookie or credential. Up to 3 HTTPS redirects are followed, including to other hosts |
| `substack.com`, your publication, and whatever those pages load | `substack-mcp login` only | You sign in through a local browser window, which behaves like any browser: it follows the pages' redirects and loads the resources they request, including third-party hosts. The resulting session cookie for your publication is saved locally |
| The image host you name, and any host it redirects to | `upload_image` with `image_url` only | A plain HTTPS download request, with no Substack cookie or credential. Up to 3 HTTPS redirects are followed, including to other hosts; private and reserved network addresses are refused. The image is then uploaded to Substack's CDN, where anyone with the returned link can fetch it |

With the core server and CLI, those are the only destinations. The optional
components below contact other services when you set them up.

Your MCP client or AI assistant is a separate party. Content you give it (for
example draft text) and every tool result the server returns to it (including
private drafts, posts, statistics, subscriber records and error messages) are
handled under that client's privacy terms. The CLI prints results to your terminal
or to files you redirect it to. This server only sends your content to Substack
when a tool you invoke requires it. Substack's handling of your data is
governed by Substack's terms and privacy policy.

Community-write previews and results include the requested account, target and
exact comment text (where applicable), which can appear in MCP client transcripts.
Reader credentials are account credentials with potentially broader privileges;
they are supplied only through environment variables and are never persisted by
this feature. [Community-write setup and revocation](docs/community-writes.md).

Reader research results (subscriptions, inbox read and saved state, feed
items and, on request, post text Substack serves to your reader account, which
can include paid content) are sensitive personal data that reach your MCP
client and its model provider. [Reader research](docs/reader-research.md).

## What is stored on your machine

- **Sessions and profiles.** `substack-mcp login` saves your publication URL,
  user ID, session cookie and the save time in `~/.substack-mcp`, or in the
  directory named by `SUBSTACK_MCP_HOME`. The file is encrypted with a key derived
  from your OS account and machine; see [SECURITY.md](SECURITY.md) for its limits.
  Saving a named profile first writes the encrypted file to a temporary
  `.profile-<id>.tmp` in the same directory and then removes it; if that cleanup
  fails (the CLI reports it), the encrypted temporary copy can remain. Credentials supplied through
  environment variables are read at startup and are not written to disk.
- **Files you ask for.** `export` writes the output path you specify. Markdown
  export also writes `<path>.source.json` beside it, containing the complete
  export bundle including the original draft body. Each file is written through a
  temporary file in the same directory; if cleanup fails, the CLI reports it and
  the temporary copy can remain.
  The experimental `subscribers export` command (off unless
  `SUBSTACK_EXPERIMENTAL_SUBSCRIBER_EXPORT=1`) writes subscriber email addresses,
  and any columns you request, to the CSV path you name. On POSIX systems the
  file is owner-only (mode 0600); on Windows it inherits the folder's access rules,
  so choose a private folder. UNC and `//host/share` paths are refused, but mapped
  drives, network mounts and synced folders cannot be detected, so name a file on a
  local disk outside any sync service. The summary includes counts, columns, the file path, purpose
  and filter settings. It omits subscriber rows and replaces the search term with `redacted`.
  With `SUBSTACK_SUBSCRIBER_EXPORT_TOOL=1` and a private `SUBSTACK_SUBSCRIBER_EXPORT_DIR`, a local stdio server adds the
  `export_subscribers` tool, which writes the same file and returns only that
  summary to your MCP client. The client still sees the arguments you or your
  assistant pass, including the path and purpose, and may retain them in transcripts. See [subscriber export](docs/subscriber-export.md).
- **Agent feedback (opt-in).** With `SUBSTACK_AGENT_FEEDBACK=1` on stdio,
  `send_feedback` reports and a call log (tool name, optional intent, outcome,
  duration; never other arguments or results) are written to the MCP home directory's
  `feedback` folder, owner-only on POSIX and capped at 5 MiB per file. They are
  never sent anywhere. Agents are asked to use placeholders, but a report or an
  intent can still contain user content. See [agent feedback](docs/agent-feedback.md).
- **Logs and errors.** Session tokens and cookies are not printed. Error output
  can include messages returned by Substack or by the network layer (for example
  when authentication fails at startup or an export fails), so review error output
  before sharing it.

## Optional components you deploy yourself

These are off unless you set them up:

- **Local calendar sync** (`calendar-sync`) runs your own `gws` command-line tool
  to read Google Calendar booking emails from Gmail, then adds consenting bookers as
  free Substack subscribers. Gmail is contacted through `gws` under your Google
  authorization. Its state file, which you place, contains the publication and
  organizer, bookers' email addresses, signup answers, source message IDs, and a
  record of each subscriber attempt with its status and time. Each save is written
  first to `<state_path>.new`; if writing or renaming fails, that copy can remain. See [docs/calendar-sync.md](docs/calendar-sync.md).
- **Cloud calendar sync** runs the same process in a Cloudflare Worker on your
  own Cloudflare account. It sends your Google OAuth client credentials and
  refresh token to Google's token endpoint (`oauth2.googleapis.com`), reads booking
  emails and can send report emails through the Gmail API (`gmail.googleapis.com`),
  and calls your Substack publication. Its Durable Object storage holds the consent
  ledger, run history, enabled and initialization state, and report delivery
  records (attempt times, status and the Gmail message ID of sent reports). Your
  credentials are kept as Cloudflare secrets. See [docs/cloud-calendar-sync.md](docs/cloud-calendar-sync.md).
- **HTTP transport** (`MCP_TRANSPORT=http`) listens on the address you choose and
  acts with your Substack session for requests it accepts. By default it accepts
  only loopback `Host` and `Origin` values; set `MCP_HTTP_TOKEN` to require a bearer
  token, and do not expose the port to untrusted networks. See
  [docs/http-transport.md](docs/http-transport.md).

## Your control

- Revoke access by signing out of Substack, which invalidates the session cookie,
  and delete the session directory: `~/.substack-mcp`, or your `SUBSTACK_MCP_HOME`
  directory if you set one.
- Uninstall the package to stop all activity. There is no background service
  unless you deployed one of the optional components above; revoke their Google
  authorization and Cloudflare secrets separately.
- Images uploaded to Substack's CDN and Notes you publish are public, and this
  server has no delete tools for them.

## Contact

Report privacy or security concerns through GitHub's private vulnerability
reporting on this repository (Security tab), as described in
[SECURITY.md](SECURITY.md).
