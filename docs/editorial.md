# Optional editorial workflows

The local stdio server offers two independent additions. Enable either, both
or neither in the MCP server's environment and restart the server. Your
usual tools and four default prompts stay available. HTTP and Cloud Calendar
sync do not expose these additions.

## Bring your own voice

Use [write-like-me](https://github.com/conorbronsdon/write-like-me) to
calibrate from 3–10 pieces you wrote in the same register, totaling at least
1,500 words. If you already have a profile, point straight to it.

For a single publication, merge this into your MCP server configuration.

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

Unmapped publications have no voice. Each prompt needs a publication key
when several publications are configured. All configured resources are
available to the same local client. Use separate server processes for
separate trust boundaries.

## Plan the next issue

Set `SUBSTACK_MANAGING_EDITOR=1` and choose **managing_editor**. Optionally
set `focus` to a topic or goal such as “Which reader question deserves a
follow-up?” This prompt leaves your voice profile out. To use it afterward,
pass your chosen outline to **write_in_my_voice**.

Opening the prompt or reading `substack://editorial/<key>` requests up to
five pages of 20 rows from Substack's email statistics. The prompt attaches
that JSON and asks the assistant to check reader questions and prior coverage,
then suggest headlines, an outline, links and one experiment. Clients must
support embedded MCP resources for the prompts. There is no background sync.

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
