# Optional editorial workflows

The local stdio server offers two independent additions. Enable either, both
or neither in the MCP server's environment and restart the server. Your
usual tools and four default prompts stay available. HTTP and Cloud Calendar
sync do not expose these additions.

## Try the offline tour

From a repository checkout with Node 22.13+ or Node 24, run `npm ci`
and then `npm run demo:editorial`. Installation downloads dependencies.
The tour runs the local build with two fictional publications. It checks
the default server, voice alone, editor alone, archive with history, and
all features together. It needs no account and sends nothing to a model.
Add `-- --show-prompt` to see the supplied-material calendar instructions.

Open `examples/editorial/index.html` from your checkout in a browser.
The [HTML guide](https://github.com/conorbronsdon/substack-mcp/blob/main/examples/editorial/index.html)
walks you through finding a placeholder in a sample post, previewing a Note
locally and selecting a voice profile. GitHub displays the HTML source.
Run the commands from the repository root.

## Bring your own voice

Use [write-like-me](https://github.com/conorbronsdon/write-like-me) to
calibrate from 3–10 pieces you wrote in the same register, totaling at least
1,500 words. If you already have a profile, point straight to it.

To find available profiles and generate the environment settings locally:

```sh
substack-mcp voice list
substack-mcp voice config --register newsletter
```

The first command lists matching filenames in `~/.config/write-like-me`.
Pass a directory like `voice list .` to look in a project instead. It does
not recurse or open files. The second command checks just the chosen file
and prints a JSON configuration fragment. The register shortcut selects
`~/.config/write-like-me/voice.newsletter.md`. To use a project profile,
run `substack-mcp voice config --register newsletter .` or pass the exact
file with `substack-mcp voice config ./voice.md`. A missing register fails
without falling back to another voice. Its paths are private. It never
prints writing samples or modifies configuration. Both commands work offline
without a login. Restart your local server after merging the settings.

For a single publication, the equivalent manual configuration is

```json
{
  "env": {
    "SUBSTACK_VOICE_PROFILE": "~/.config/write-like-me/voice.newsletter.md"
  }
}
```

Use an absolute path or a path starting with `~/`. Both `voice.md` and
`voice.<register>.md` work. Register names can contain ASCII letters,
digits, underscores and hyphens. Use a regular, nonempty UTF-8 file up to
64 KiB. Point directly to the file, avoiding symlinks.

Pick the **write_in_my_voice** prompt and set `task` to something like
“Check draft 42 for voice drift and suggest three line edits” or “Write a
150-word opening on the cost of flaky tests.” The client receives the
current Markdown as an embedded resource. Changes to that file take effect
on the next request. The prompt asks for a chat response and makes no edits.
For clients that support resources, attach `substack://voice/default`
directly to a conversation, replacing `default` with your publication key.

The Markdown contains the writer's rules, examples and measurements.
Calibration and quantitative checks using the optional `voice.json` stay in
write-like-me. The MCP does not run Python or claim a measured drift score.

### Multiple publications

Use `SUBSTACK_VOICE_PROFILES` instead of the singular setting. Set it to a
JSON object using the exact keys from `substack://publications`. For example,
in a shell launching the server:

```sh
export SUBSTACK_VOICE_PROFILES='{"weekly":"~/.config/write-like-me/voice.newsletter.md","studio":"~/.config/write-like-me/voice.studio.md"}'
```

To generate this JSON with correct quoting, run

```sh
substack-mcp voice config --map weekly=./voice.newsletter.md --map studio=./voice.studio.md
```

The command resolves paths relative to the working directory. It cannot
verify account names offline. Check the keys against the publications
resource before merging the fragment into the server environment. A key
that matches no configured publication stops the server at startup with a
message saying so. The message omits the key and path; compare your keys
with `substack-mcp doctor --json`.

Unmapped publications have no voice. Each prompt needs a publication key
when several publications are configured. All configured resources are
available to the same local client. Use separate server processes for
separate trust boundaries.

## Plan the next issue

Set `SUBSTACK_MANAGING_EDITOR=1` and choose **managing_editor**. Optionally
set `focus` to a topic or goal such as “Which reader question deserves a
follow-up?” This prompt leaves your voice profile out. To use it afterward,
pass your chosen outline to **write_in_my_voice**.

Choose a `workflow` and an optional `focus` in the prompt picker.

| Workflow | Example focus |
| --- | --- |
| `brief` (default) | Which reader question deserves a follow-up? |
| `calendar` | Four weekly issues for first-time hosts, three hours per week. |
| `performance` | Compare subscription efficiency and choose one experiment. |
| `repurpose` | Turn published post 42 into two short drafts for review. |

Use `evidence=supplied` to work only from the material in chat, such as a
Markdown brief exported by the standalone planner. Prompt creation makes no
statistics reads and asks the assistant to avoid tools and files. It still
requires a configured local MCP server. The standalone skill works without one.

With the default `evidence=connected`, repurposing asks for only the selected
source. Other workflows request up to five pages of 20 email-statistics rows
and attach the result as an embedded MCP resource. A first-page failure
returns instructions to flag unavailable data and avoid performance claims.
Later failures retain earlier pages with `coverage.partial` and
`coverage.read_failed` set. Reading `substack://editorial/<key>` directly
still returns an error when no page could be loaded. There is no background sync.

The two groups cover publication dates 35–7 and 63–35 days ago, with the
older boundary included and newer one excluded. This gives recent sends a
week to mature. Counts are current totals. The ratio is 1,000 times summed
subscribes divided by summed views across posts with both counts reported
and positive views. No eligible posts yields null. These comparisons cannot
establish causation. Posts outside email statistics may be missing entirely.
Check `coverage` for undated rows, duplicate IDs, changing totals and page
limits. Each page is a separate read.

## Clients that only support tools

Install the standalone [managing-editor](https://github.com/conorbronsdon/managing-editor) skill
for planning with the tools your client offers. It also works with materials
you supply and requires no editor setting. For
voice matching, use [write-like-me](https://github.com/conorbronsdon/write-like-me)
alongside the standard Substack tools.

## Privacy

Only configure trusted files and clients. Prompt and resource requests can
send the full profile, including excerpts, to the client and its model
provider. The MCP never scans for files, writes a profile, or sends the
profile to Substack. The workflows ask the model to stay read-only. They
do not disable your server's existing write tools.
