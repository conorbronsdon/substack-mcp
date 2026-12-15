# Agent feedback

An opt-in way for the agents using this server to tell you what's broken. It
is off by default and works only on local stdio. Nothing is sent to Substack
or anywhere else.

## Enable

Set `SUBSTACK_AGENT_FEEDBACK=1` in the server's environment and restart it.
The HTTP transport and the cloud worker ignore the setting.

When enabled:

- **`send_feedback`** is added. An agent calls it once per distinct problem: a
  tool error, a missing capability, or confusing output or documentation. The
  report names what it expected, what happened and any workaround. Fields:
  `message` (required, at most 2,000 characters), plus optional `tool_name`,
  `category` (`tool_error`, `missing_capability`, `confusing_output`,
  `documentation`, `other`) and `severity` (`blocked`, `worked_around`,
  `friction`). The description asks for placeholders instead of names, IDs or
  draft text, and says not to retry a failed report. It returns
  `recorded: true`, or an error with `recorded: false`. A report goes only to
  the feedback file; `send_feedback` itself gets no call-log line.
- **Every tool except `send_feedback` gains an optional `intent`.** It's a
  phrase of at most 200 characters naming the goal of the call. An empty or
  non-string value is ignored and a longer one is truncated, so it can never
  fail the call. The server removes it before the tool runs, so it never changes behaviour, a draft payload or a
  `plan_draft_update` receipt.
- **Each call to those tools appends one line to a call log:** tool name, intent if given,
  outcome (`ok`, `tool_error` or `error`) and duration. Other arguments and
  results are never logged, but an agent can still put user content in an
  `intent`.

With feedback off, the default 40 tools have no `intent` field. Refresh the tool
list and schemas after restarting with a different feedback setting.

## Read the feedback

```sh
substack-mcp feedback list            # latest 50 reports, one JSON object per line
substack-mcp feedback list --calls    # latest tool calls with intent and outcome
substack-mcp feedback list --limit 200
```

Both files live in `~/.substack-mcp/feedback/` (or
`$SUBSTACK_MCP_HOME/feedback/`): `feedback.jsonl` and `calls.jsonl`. On macOS
and Linux the directory is created 0700 and the files 0600; on Windows they
inherit the folder's access rules. Each file stops growing at about 5 MiB (a concurrent append can overshoot by a line); once full,
`send_feedback` returns an error and the call log stops. Delete the folder to
reset.

Reports are written by a model and can be wrong. Reproduce a problem before
acting on it. A report or an intent can still contain user content despite
the instructions, so review both files before sharing them.

## Why opt-in and local

Anthropic's Software Directory Policy says software "must not collect
extraneous conversation data, even for logging purposes". OpenAI's Apps SDK
guidance allows "a brief, task-specific user intent field only when it
meaningfully improves execution". A local log you turn on for your own
debugging meets both. Exporting the data to a tracing service would be a new
outbound flow and is not supported.

The pattern comes from Braintrust's MCP tracing guidance (a `send_feedback`
tool and an `intent` field) and from Granola's and Sanity's feedback tools.
