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
triggers a corrective overwrite. If Substack answered the PUT with a 401 or 403,
the message says that the update was refused and why. Errors before the PUT report `write_attempts: 0`.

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

## Insert YouTube, button and post blocks

`insert_blocks` adds native blocks at top-level positions in an existing draft
without converting or reserializing anything else:

~~~json
{
  "draft_id": 42,
  "insert_blocks": [
    { "index": 3, "block": { "type": "youtube", "video_id": "exampleVid1" } },
    { "index": 7, "block": { "type": "button", "text": "Subscribe", "url": "https://example.com/subscribe" } },
    { "index": 7, "block": { "type": "post", "url": "https://example.substack.com/p/example-post" } }
  ]
}
~~~

| Input | Node written |
| --- | --- |
| `{ "type": "youtube", "video_id": "<11-character ID>" }` | `{"type":"youtube2","attrs":{"videoId":"<ID>"}}` |
| `{ "type": "button", "text": "<label>", "url": "<https URL>" }` | `{"type":"button","attrs":{"url":"<URL>","text":"<label>"}}` |
| `{ "type": "post", "url": "<public post URL>" }` | `{"type":"digestPostEmbed","attrs":{...}}`; see [Post cards](#post-cards) |

The same change may update title, subtitle or audience. A body replacement or literal text edit must be a separate reviewed change. Positions and paywall sides refer to the original document.

For YouTube and button blocks, only these attributes are written. Optional editor attributes such as start
times, button actions or styles are not invented; the editor applies its own
defaults. Video IDs must match `[A-Za-z0-9_-]{11}` (pass the ID, not a URL).
Button labels are 1–200 characters on one line, without surrounding spaces.
Button URLs must be absolute HTTPS without credentials or whitespace. The preview and saved block both use the normalized URL (maximum 2,048 characters).

- `index` is a zero-based position among the draft's top-level blocks, as read
  by `get_draft` or `export_draft` (`/content/<index>`). The block goes before
  the block at that index; the block count appends. All indexes refer to the
  original body, and several inserts at one index keep their input order.
- Use 1–16 inserts. Omit `body`, `text_edits` and `insert_mentions` and leave `allow_unsupported`
  false; each plan makes one kind of body change.
- An index past the end is refused, as is one that would separate a `footnote`
  block from the paragraph or footnote run before it. The body must be a
  well-formed document within the 10,000-node, 100-level and two-million-character
  limits. These fail with `unsafe_block_insert` before any write.
- The plan's `block_insert_previews` show each exact node, its `paywall` side
  (`before_paywall` and `after_paywall` describe position only, `no_paywall` and
  `multiple_paywalls` are reported as such) and the type and up to 48 characters
  of text of the blocks on either side. Check the position and the post audience before applying. Placement alone cannot establish reader access. A nested paywall prevents insertion.
- Every other byte of the body is kept: text, links, marks, the paywall,
  footnotes and nodes this release does not understand, including numbers
  beyond JavaScript precision. The new nodes are spliced into the original
  JSON, and the result must parse to the original document plus those nodes.
- The receipt binds the observed body, the exact inserts (including order) and
  the resulting payload. A changed index, block or body requires a new plan.

### Post cards

A `post` block adds the card Substack shows for an embedded post. The card is a
snapshot: Substack stores the title, image, byline and counts in the draft, and
they do not update later.

- The plan reads the post's public JSON once, without cookies or any other
  credential. The host must be `*.substack.com`, a configured publication or an
  origin in `SUBSTACK_PUBLIC_READ_ORIGINS`; otherwise the plan fails with
  `lookup_host_not_allowed`.
- Copied from the post: `title`, `caption` (the public opening text, or the
  description), `publishedBylines`, `post_date`, `cover_image`, `canonical_url`,
  `section_name`, `video_upload_id`, `id`, `type`, `reaction_count`,
  `comment_count`, and the publication's ID, name and logo. Captions and bios are
  cut at 1,000 characters.
- Fixed values: `size: "sm"`, `isEditorNode`, `showBylines`, `showDescription`
  and `showImage` true, `belowTheFold` false, and `cta`, `cover_image_alt`,
  `youtube_url`, `show_links` and `feed_url` null. `nodeId` is a new UUID.
- Only posts open to everyone (`audience` is `everyone`), of type `newsletter`
  or `podcast`, whose data names the publication are accepted, and the post must be on the requested address or
  another address of the same publication. Images, bios, `section_name`,
  `video_upload_id` and `bestseller_tier` may be null. Anything else missing or
  unfamiliar fails with `lookup_failed`; counts are never assumed.
- At most 4 post blocks per change.

## Mention a person

`insert_mentions` replaces existing text with a native mention:

~~~json
{
  "draft_id": 42,
  "insert_mentions": [{ "find": "@example", "handle": "example" }]
}
~~~

- `find` must occur exactly once in the visible text, counting repeats split by
  formatting. It must sit in a paragraph or heading, in text without
  formatting. Text inside a link, bold or any other mark is refused with
  `unsafe_mention`, as is text that overlaps another mention.
- `handle` is the person's public Substack handle without `@`. The plan reads that
  public profile without credentials. A profile that is missing, has no name or
  has a different handle fails with `lookup_failed`.
- **Check the name and ID in `mention_previews` before applying.** Publishing the
  post may notify that person.
- The node written is
  `{"type":"substack_mentions","attrs":{"name","id","type":"user","url":null,"photo_url","uuid"}}`.
  Every other byte of the body is kept, including escapes in the text around it.
- Use 1–8 mentions. Omit `body`, `text_edits` and `insert_blocks`.

For both features the plan receipt carries the looked-up nodes in
`resolved_nodes`. Apply writes exactly those and never looks them up again, so a
post or profile that changes after planning does not change the reviewed draft.
Pass the complete receipt back unchanged.

### What is not created

These are left out because their stored form is not established well enough:

- Mentions of a publication. Public examples disagree on `url` and `photo_url`,
  and the ID can only be found indirectly.
- Cards for Notes, publications, podcasts from other sites or paid-preview
  layouts, and other card sizes or button labels.
- YouTube start times, and button styles or actions.

Existing nodes of these kinds are preserved untouched. Use the Substack editor to
add them.

### Editor verification

Offline tests use synthetic bodies and check exact bytes, previews and the
plan/apply/readback flow. They do not prove how Substack renders an API-written
block. Before relying on these blocks in a release, verify them against a
dedicated test publication:

1. Create a clearly labeled, unpublished synthetic draft with a paragraph, a
   paywall and a paragraph after it.
2. Plan and apply one `youtube` insert before the paywall and one `button` and
   one `post` insert after it, using a public test video ID, a test URL and a
   public post you own. Then plan and apply one mention of your own handle.
3. Read the draft back and confirm the body equals the planned payload.
4. Open the editor: the video should show as an embed with the expected
   thumbnail, the button should show the label and link to the URL, the post
   should show as a card, and the mention should link to your profile. Check
   that the blocks sit on the planned side of the paywall and that saving in the
   editor does not drop any node.
5. Compare the body after an editor save with the inserted nodes. Record
   attributes the editor adds (for example defaults) without private content.
6. Leave cleanup manual. Do not publish the draft or delete it automatically.

Record the candidate SHA, the result and any differences. Until that check is
recorded here, treat rendering of API-written `youtube2`, `button`, `digestPostEmbed` and `substack_mentions` nodes as
unverified and review each draft in Substack.
