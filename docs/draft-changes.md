# Review and apply draft changes

In 0.9, `update_draft` requires a receipt from `plan_draft_update`. The existing
title, subtitle, Markdown body and audience fields remain available, and
[draft settings](#change-draft-settings) use the same flow. Clients
that previously called `update_draft` directly must adopt the two-step flow.

1. Read the current draft with `get_draft` or `export_draft`.
2. Call `plan_draft_update` with `draft_id` and the proposed fields. Read the
   changed fields, before/after previews, conversion losses and preflight.
3. Call `update_draft` with **the same proposed fields** and the returned `receipt`.
4. Check the returned outcome and review the editor link in Substack.

Both tools require `publication` when multiple publications are configured.
Unknown fields, unsafe IDs, missing identity/state and mismatched publication
IDs are rejected. The draft must explicitly report `is_published: false`.
Schema errors include bounded `invalid_fields` paths without rejected values,
so upstream field changes can be diagnosed without printing private content.
Known scheduled/sent indicators are rejected. Missing scheduling fields are
listed in the plan; their absence does not prove a draft is unscheduled.

```json
{ "draft_id": 42, "title": "Reviewed title", "body": "Opening **paragraph**." }
```

Pass this object to planning. For applying, add `"receipt": { ... }` using the
complete receipt returned by that plan. A changed title, body, setting or
`allow_unsupported` acknowledgment requires a new plan. Unsupported Markdown
is rejected unless explicitly acknowledged during planning and applying.

## What the receipt guarantees

The versioned receipt hashes the observed body, metadata, returned settings,
publication/state fields and available revision timestamps. A second hash binds the exact input,
converted payload and conversion contract. Apply reads the draft again and
rejects a changed fingerprint before sending a PUT. A matching no-op sends no PUT.

Receipts are portable, unsigned consistency records. They do not authenticate a
human approval, establish the caller's role, reserve a draft or act as a lock.
They work across separate stdio/HTTP sessions and CLI processes. No private
draft snapshots are stored by the server. Keep saved plans in private storage.

**Stale detection is best-effort.** An editor can still change or publish the
draft between the last GET and PUT. A September 8, 2026 synthetic-draft probe
observed an ETag on GET, but a deliberately nonmatching `If-Match` on PUT returned
200 and changed the test title. The title was restored through the guarded flow.
That endpoint did not enforce the tested precondition; this implementation does
not claim atomic compare-and-swap. Avoid concurrent editing and inspect Substack
after applying. This evidence covers one authenticated publication and endpoint.

## Outcomes

| `status` | Meaning |
| --- | --- |
| `verified` | Requested fields matched one readback, or the reviewed change was already a no-op |
| `unverified` | Readback failed or its identity/state/fields could not be verified |
| `conflict` | Readback differed, or showed a published/scheduled/sent state |

`request_status` separately reports `accepted`, `unknown` or `not_attempted`.
A timeout followed by matching readback proves observed state, not which request
produced it. Each apply attempts at most one PUT and one readback, with no automatic
retry. A conflict can reflect another editor or upstream normalization; it never
triggers a corrective overwrite. Errors before the PUT report `write_attempts: 0`.

New results use version-1 output schemas with equal structured and text JSON.
Plans are bounded to 128 KiB; text previews are explicitly truncated (512 characters
per before/after field, 2,000 for proposed Markdown). The payload is never truncated.
Markdown input is limited to 200,000 characters and native source to two million.
Static preflight findings help review; they do not prove rendering or publication
readiness. Long-form publishing, deletion and scheduling remain in Substack.

## CLI

Save the proposed object above as `changes.json`:

```sh
substack-mcp drafts plan --input changes.json > plan.json
substack-mcp drafts apply --input changes.json --plan plan.json
```

Inspect `plan.json` before applying. Add `--publication key` for multiple
publications. Inputs must be regular UTF-8 JSON files at most 1 MiB; symbolic links are
refused. The plan
file contains the full plan output, not just its receipt. The CLI uses the same
core and credential resolution as MCP. It never writes input or plan files;
shell redirection follows your shell's overwrite and access-permission rules.

Exit codes: 0 for a completed plan or verified apply; 1 for configuration or
pre-write failures; 2 for usage/input-file errors; 3 for unverified apply; 4 for
conflicting readback. Operational errors are JSON on stderr; results are JSON
on stdout. `drafts --help` is offline. Inspect ambiguous outcomes before any
further write; do not automatically retry the command.

## Change draft settings

The same plan and apply flow changes these settings, alone or together with
the title, subtitle, body, `text_edits` or audience. Each tool-facing field maps to
one upstream draft key:

| Field | Upstream key | Accepted values |
| --- | --- | --- |
| `slug` | `slug` | 1–256 lowercase ASCII letters, digits and single inner hyphens |
| `seo_title` | `search_engine_title` | Text up to 2,000 characters, or `null` to clear the override |
| `seo_description` | `search_engine_description` | Text up to 2,000 characters, or `null` |
| `social_title` | `social_title` | Text up to 2,000 characters, or `null` |
| `social_description` | `description` | Text up to 2,000 characters, or `null` (this is not the subtitle) |
| `cover_image` | `cover_image` | A Substack-hosted HTTPS image URL, or `null` to remove the cover |
| `comment_permissions` | `write_comment_permissions` | `everyone`, `subscribers`, `only_paid` or `none` |
| `comment_sort` | `default_comment_sort` | `best_first`, `most_recent_first` or `oldest_first` |

~~~json
{
  "draft_id": 42,
  "slug": "reviewed-slug",
  "seo_title": "Reviewed search title",
  "cover_image": "https://substack-post-media.s3.amazonaws.com/public/images/example_1200x630.png",
  "comment_permissions": "only_paid"
}
~~~

- Use the tool-facing names. Upstream key names are rejected as unknown input.
- `null` and omission are different. Omitting a field leaves it untouched;
  `null` asks Substack to clear it. The receipt binds which one you reviewed.
- Uploads stay explicit. `cover_image` must already be on `substackcdn.com`
  or `substack-post-media.s3.amazonaws.com`, over HTTPS without
  credentials or a port. Use a direct /public/images/ file (PNG, JPEG, GIF, WebP or AVIF) without a query or fragment. CDN proxy URLs are refused. Upload a local or remote image with `upload_image` first.
  Other URLs fail with `unhosted_cover_image` before any read. These tools never
  fetch or upload images.
- Each changed setting appears in `changes` with a bounded before/after
  preview. Every recognized, well-formed setting is part of the baseline fingerprint, so a
  concurrent change to any of them makes apply fail with `stale_draft`, even
  when you did not request that setting.
- If the draft does not return a requested setting, the plan fails with
  `setting_not_returned` and the missing upstream key in `invalid_fields`. A
  missing field cannot be previewed, stale-checked or verified. Optional settings with unsupported types, excessive lengths or unknown comment values count as missing. Changes between two such values are outside the fingerprint. Existing text, slugs and image URLs can be previewed even if they no longer meet the stricter rules for new values. Only newly supplied settings are sent. If a requested field disappears after a write, the result is unverified.
- The PUT contains only the requested keys. The body and unrequested settings
  are not resent. Readback compares each requested key exactly; an upstream
  normalization (for example a changed slug) is reported as `readback_mismatch`.
  Readback does not check that unrequested settings stayed unchanged.
- The accepted value lists for comment permissions and sort are this release's
  best understanding of Substack's editor. They have not been confirmed against a
  live publication; check readback and the editor after applying.

## Correct text while keeping native blocks

Use the same object for MCP planning or a CLI changes file. For example, to
correct two names without replacing the entire draft from Markdown:

~~~json
{
  "draft_id": 42,
  "text_edits": [
    { "find": "Acme Comapny", "replace": "Acme Company" },
    { "find": "March 32", "replace": "March 31" }
  ]
}
~~~

Read the plan's `text_edit_previews` for the zero-based content path, exact replacements
and nearby text. Confirm the link target separately when editing a link label.
The replacement inherits existing marks. Markdown characters stay literal.
All matches refer to the original, so replacements never feed into later finds.

- Each find must occur exactly once within a single paragraph or heading text
  run, including in lists and quotes. Matching is case-sensitive. Include more
  context to disambiguate. Text split by a formatting boundary cannot be matched.
- Use 1–16 non-overlapping pairs of nonempty, single-line strings up to 512
  UTF-16 units each. You can also edit metadata. Omit `body` and leave
  `allow_unsupported` false.
- Paywalls, embeds and other opaque blocks are preserved. The tool only changes
  selected JSON string tokens. It refuses ambiguous tokens (including repeated
  metadata), malformed content and oversized documents. For unsupported edits,
  use the Substack editor.
- Substack still receives a full draft body in one PUT. The same stale check,
  readback and concurrent editing limitations apply.
