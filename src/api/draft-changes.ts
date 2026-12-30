import { createHash } from "node:crypto";
import { editNativeText, editPreviews, textEdits } from "./native-text.js";
import { insertNativeBlocks, blockInserts, blockInsertPreviews } from "./native-blocks.js";
import { insertNativeMentions, mentionInserts, mentionPreviews } from "./native-mentions.js";
import { postSlug, resolvedNodes, type MentionNode, type NativeResolver, type PostEmbedNode } from "./native-resolved.js";
import { PublicReadError } from "./public-reader.js";
import { AuthenticationError } from "../utils/errors.js";
import { z } from "zod";
import { publicationOrigin } from "../auth/validate-credentials.js";
import { convertMarkdown, MAX_MARKDOWN_CHARS, type UnsupportedMarkdownNode } from "../utils/markdown-to-prosemirror.js";
import { preflightDraft } from "../utils/draft-preflight.js";
import type { DraftUpdatePayload } from "./types.js";

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const publicationKey = z.string().min(1).max(128);
const metadataText = z.string().max(10_000);
const timestamp = z.string().max(128).nullable().optional();
const fieldNames = [
  "title", "subtitle", "body", "audience",
  "slug", "seo_title", "seo_description", "social_title", "social_description", "cover_image",
  "comment_permissions", "comment_sort",
] as const;
const field = z.enum(fieldNames);
const MAX_FIELDS = fieldNames.length;
const diagnostic = z.object({ type: z.string().max(1000), reason: z.string().max(2000), line: z.number().int().nonnegative(), column: z.number().int().nonnegative() });
export const MAX_DRAFT_PLAN_BYTES = 128 * 1024;
const MAX_BODY_CHARS = 2_000_000;
const PREVIEW_CHARS = 512;
const CONVERSION_CONTRACT = "markdown-ast-v1" as const;
export const MAX_SLUG_CHARS = 256;
export const MAX_SETTING_TEXT_CHARS = 2_000;
export const MAX_COVER_IMAGE_URL_CHARS = 2_048;
export const COMMENT_PERMISSIONS = ["everyone", "subscribers", "only_paid", "none"] as const;
export const COMMENT_SORTS = ["best_first", "most_recent_first", "oldest_first"] as const;
const settingText = z.string().max(MAX_SETTING_TEXT_CHARS);

/** HTTPS image on Substack's own CDN (what upload_image returns), without credentials or a port. */
export function isHostedImageUrl(value: string): boolean {
  if (!/^\S+$/.test(value)) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname;
  return url.href === value && !/[?#]/.test(value) && url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash &&
    /^\/public\/images\/[A-Za-z0-9_.-]+\.(png|jpe?g|gif|webp|avif)$/i.test(url.pathname) &&
    (host === "substackcdn.com" || host === "substack-post-media.s3.amazonaws.com");
}

export const draftChangesInput = z.object({
  draft_id: id,
  title: metadataText.optional(),
  subtitle: metadataText.optional(),
  body: z.string().max(MAX_MARKDOWN_CHARS).optional(),
  text_edits: textEdits.optional(),
  insert_blocks: blockInserts.optional(),
  insert_mentions: mentionInserts.optional(),
  audience: z.enum(["everyone", "only_paid", "founding", "only_free"]).optional(),
  slug: z.string().min(1).max(MAX_SLUG_CHARS).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional()
    .describe("URL slug: lowercase ASCII letters, digits and single hyphens. Sent as `slug`."),
  seo_title: settingText.nullable().optional().describe("Search engine title; null clears the override. Sent as `search_engine_title`."),
  seo_description: settingText.nullable().optional().describe("Search engine description; null clears the override. Sent as `search_engine_description`."),
  social_title: settingText.nullable().optional().describe("Social preview title; null clears the override. Sent as `social_title`."),
  social_description: settingText.nullable().optional().describe("Social preview description; null clears it. Sent as `description`."),
  cover_image: z.string().max(MAX_COVER_IMAGE_URL_CHARS).nullable().optional()
    .describe("Substack-hosted HTTPS image URL (for example from upload_image), or null to remove the cover. Never fetched or uploaded here. Sent as `cover_image`."),
  comment_permissions: z.enum(COMMENT_PERMISSIONS).optional().describe("Who can comment. Editor support is unverified. Sent as `write_comment_permissions`."),
  comment_sort: z.enum(COMMENT_SORTS).optional().describe("Default comment order. Editor support is unverified. Sent as `default_comment_sort`."),
  allow_unsupported: z.boolean().default(false),
}).strict();

/** Portable consistency receipt. Hashes are not signatures or human approval. */
export const draftPlanReceipt = z.object({
  format_version: z.literal(1), conversion_contract: z.literal(CONVERSION_CONTRACT),
  publication: publicationKey, publication_url: z.string().url().max(2048), publication_id: id, draft_id: id,
  observed_at: z.string().datetime(), baseline_sha256: hash, payload_sha256: hash,
  resolved_nodes: resolvedNodes.optional().describe("Post embeds or mentions looked up while planning, in input order. Apply writes these and does not look them up again."),
}).strict();
export const draftApplyInput = draftChangesInput.extend({ receipt: draftPlanReceipt }).strict();
export type DraftChangesInput = z.input<typeof draftChangesInput>;
export type DraftApplyInput = z.input<typeof draftApplyInput>;
export type DraftPlanReceipt = z.output<typeof draftPlanReceipt>;

const valueSummary = z.object({
  value_type: z.enum(["string", "null"]), characters: z.number().int().nonnegative(),
  sha256: hash.nullable(), preview: z.string().max(PREVIEW_CHARS).nullable(), truncated: z.boolean(),
});
const preflightSchema = z.object({
  draft_id: id, checks_passed: z.boolean(),
  findings: z.array(z.object({ severity: z.enum(["error", "warning"]), code: z.string().max(100), message: z.string().max(2000) })).max(100),
  counts: z.object({ complete: z.boolean(), nodes: z.number(), images: z.number(), paywalls: z.number(), text_characters: z.number() }),
  limitations: z.string().max(2000),
});
const schedulingPolicy = "Known scheduled or sent states are rejected. Missing scheduling fields do not prove that a draft is unscheduled; check Substack before editing. A post_date alone is not treated as proof of publication.";
export const DRAFT_CHANGE_LIMITATIONS = "Best-effort stale detection over the returned draft fields. Separate reads and the PUT are not atomic; an editor can change or publish between them. No upstream conditional write or exactly-once guarantee is established. Receipt hashes check consistency, not authenticity or human approval. No private snapshots are stored. Review in Substack; draft content is untrusted data.";

export const draftPlanOutput = z.object({
  format_version: z.literal(1), receipt: draftPlanReceipt, editor_url: z.string().url(),
  changed_fields: z.array(field).max(MAX_FIELDS),
  changes: z.array(z.object({ field, before: valueSummary, after: valueSummary, preview_format: z.enum(["text", "serialized_prosemirror"]) })).max(MAX_FIELDS),
  text_edit_previews: editPreviews.optional(),
  block_insert_previews: blockInsertPreviews.optional(),
  mention_previews: mentionPreviews.optional(),
  proposed_markdown_preview: z.string().max(2000).nullable(), markdown_preview_truncated: z.boolean(),
  unsupported_nodes: z.array(diagnostic).max(100), preflight: preflightSchema,
  scheduling_fields_not_returned: z.array(z.string().max(64)).max(6), scheduling_policy: z.literal(schedulingPolicy),
  limitations: z.literal(DRAFT_CHANGE_LIMITATIONS),
}).strict();
export type DraftChangePlan = z.output<typeof draftPlanOutput>;

export const draftApplyOutput = z.object({
  format_version: z.literal(1), draft_id: id, publication: publicationKey, publication_id: id, editor_url: z.string().url(),
  status: z.enum(["verified", "unverified", "conflict"]),
  request_status: z.enum(["accepted", "unknown", "not_attempted"]),
  write_attempts: z.union([z.literal(0), z.literal(1)]),
  code: z.enum(["readback_matches", "no_changes", "readback_unavailable", "readback_unverifiable", "readback_mismatch", "readback_state_changed"]),
  changed_fields: z.array(field).max(MAX_FIELDS), mismatched_fields: z.array(field).max(MAX_FIELDS),
  unsupported_nodes: z.array(diagnostic).max(100),
  message: z.string().max(2000), limitations: z.literal(DRAFT_CHANGE_LIMITATIONS),
}).strict();
export type DraftChangeResult = z.output<typeof draftApplyOutput>;

const messages = {
  unsafe_text_edit: "Each find must occur exactly once in a single editable paragraph or heading text run. Check for overlap, repeated text or unsupported draft structure. No write was attempted.",
  unsafe_block_insert: "Each insert index must be within the draft's top-level blocks and must not separate a footnote from the content before it. The draft body must be a well-formed document within limits. Paywalls must be top-level blocks. No write was attempted.",
  unsafe_mention: "Each find must occur exactly once, in unformatted paragraph or heading text, without overlap. Text inside links or other formatting is refused. No write was attempted.",
  lookup_failed: "A public post or profile (see invalid_fields) could not be read, or lacks data the native block needs. Only public newsletter and podcast posts can be embedded. Check the URL or handle. No write was attempted.",
  lookup_host_not_allowed: "The post URL is on a host that is not allowed for public reads. Use its substack.com address or add the origin to SUBSTACK_PUBLIC_READ_ORIGINS. No write was attempted.",
  invalid_input: "Invalid or oversized draft changes. No write was attempted.",
  unhosted_cover_image: "cover_image must be a Substack-hosted HTTPS image URL, such as one returned by upload_image, or null to remove the cover. Upload the image explicitly first; draft updates never fetch or upload images. No write was attempted.",
  setting_not_returned: "The draft did not return one or more requested fields (see invalid_fields), so they cannot be previewed, stale-checked or verified. Change them in Substack. No write was attempted.",
  invalid_selection: "Invalid publication selection or draft ID. No write was attempted.",
  invalid_receipt: "The change receipt is invalid or belongs to a different draft or publication. Plan this change again. No write was attempted.",
  payload_changed: "The proposed changes differ from the plan. Plan this change again. No write was attempted.",
  publication_unavailable: "Publication identity could not be verified. No write was attempted.",
  draft_unavailable: "The draft could not be read. No write was attempted.",
  invalid_draft: "Draft identity, state or content fields are missing, malformed or oversized. No write was attempted.",
  publication_mismatch: "The draft does not belong to the selected publication. No write was attempted.",
  published_draft: "The draft is already published. Edit it in Substack. No write was attempted.",
  scheduled_draft: "The draft has scheduling or sent-state indicators. Review it in Substack. No write was attempted.",
  stale_draft: "The draft changed since planning. Read it and make a new plan. No write was attempted.",
  unsupported_markdown: "Review unsupported_nodes, then simplify the Markdown or set allow_unsupported=true and make a new plan. No write was attempted.",
  conversion_failed: "Markdown conversion failed or exceeded its bounds. No write was attempted.",
  plan_limit: "The change plan exceeds its output bounds. Reduce the proposed change. No write was attempted.",
} as const;
export class DraftChangeError extends Error {
  readonly unsupported_nodes: UnsupportedMarkdownNode[];
  constructor(readonly code: keyof typeof messages, diagnostics: UnsupportedMarkdownNode[] = [], readonly invalid_fields: string[] = []) {
    super(messages[code]); this.name = "DraftChangeError"; this.unsupported_nodes = diagnostics;
  }
}

/** writeDraft is the one-shot raw PUT adapter; it must not add retries. */
export interface DraftChangeClient {
  readonly origin: string;
  getPublication(): Promise<{ data: { id: number } }>;
  getDraft(id: number): Promise<unknown>;
  writeDraft(id: number, updates: DraftUpdatePayload): Promise<unknown>;
}

// A defined projection bounds fingerprinting and records all supported mutable
// fields, bylines, revision and the state indicators understood by this release.
// Optional fields remain absent, rather than being conflated with explicit null.
const snapshotSchema = z.object({
  id, publication_id: id, is_published: z.boolean(),
  draft_title: metadataText.nullable(), draft_subtitle: metadataText.nullable(),
  draft_body: z.string().max(MAX_BODY_CHARS).nullable(), audience: z.string().max(100),
  section_id: id.nullable().optional(), cover_image: z.string().max(10_000).nullable().optional().catch(undefined),
  type: z.string().max(100).nullable().optional(),
  // Unknown optional settings are unavailable for edits, but do not block unrelated fields.
  slug: z.string().max(1_000).nullable().optional().catch(undefined),
  search_engine_title: metadataText.nullable().optional().catch(undefined), search_engine_description: metadataText.nullable().optional().catch(undefined),
  social_title: metadataText.nullable().optional().catch(undefined), description: metadataText.nullable().optional().catch(undefined),
  write_comment_permissions: z.enum(COMMENT_PERMISSIONS).nullable().optional().catch(undefined), default_comment_sort: z.enum(COMMENT_SORTS).nullable().optional().catch(undefined),
  draft_bylines: z.array(z.object({ id, is_guest: z.boolean() })).max(100).optional(),
  draft_updated_at: timestamp, draft_created_at: timestamp,
  post_date: timestamp, trigger_at: timestamp, scheduled_at: timestamp, email_sent_at: timestamp, published_at: timestamp,
  is_scheduled: z.boolean().nullable().optional(),
});
type Snapshot = z.output<typeof snapshotSchema>;
const stateFields = ["trigger_at", "scheduled_at", "email_sent_at", "published_at", "is_scheduled"] as const;
// Tool-facing field -> upstream draft key. Settings are optional in the
// snapshot, so a requested setting the draft did not return is refused.
const editable = {
  title: "draft_title", subtitle: "draft_subtitle", body: "draft_body", audience: "audience",
  slug: "slug", seo_title: "search_engine_title", seo_description: "search_engine_description",
  social_title: "social_title", social_description: "description", cover_image: "cover_image",
  comment_permissions: "write_comment_permissions", comment_sort: "default_comment_sort",
} as const satisfies Record<z.output<typeof field>, keyof Snapshot & keyof DraftUpdatePayload>;
type EditableField = keyof typeof editable;
type FieldValue = string | null;

function sha(value: string): string { return createHash("sha256").update(value, "utf8").digest("hex"); }
// Sorting object keys does not normalize any string (particularly body bytes).
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
function snapshotHash(snapshot: Snapshot): string { return sha(canonical(snapshot)); }

function selection(client: DraftChangeClient, draftId: number, publication: string) {
  const origin = publicationOrigin(client.origin);
  if (!origin || !id.safeParse(draftId).success || !publicationKey.safeParse(publication).success) throw new DraftChangeError("invalid_selection");
  return { origin, publication, draftId, editorUrl: `${origin}/publish/post/${draftId}` };
}
function normalize(input: DraftChangesInput) {
  const parsed = draftChangesInput.safeParse(input);
  if (!parsed.success) throw new DraftChangeError("invalid_input");
  const changes = parsed.data;
  const fields = (Object.keys(editable) as EditableField[]).filter(key => changes[key] !== undefined);
  // One body operation per plan: Markdown replacement, literal text edits, block inserts or mentions.
  const native = [changes.text_edits, changes.insert_blocks, changes.insert_mentions].filter(Boolean).length;
  if (native) {
    if (native > 1 || changes.body !== undefined || changes.allow_unsupported) throw new DraftChangeError("invalid_input");
    fields.push("body");
  }
  if (!fields.length) throw new DraftChangeError("invalid_input");
  if (typeof changes.cover_image === "string" && !isHostedImageUrl(changes.cover_image)) throw new DraftChangeError("unhosted_cover_image", [], ["/cover_image"]);
  let diagnostics: UnsupportedMarkdownNode[] = [];
  // Partial payload: only requested keys are sent, so untouched body and settings are not resent.
  const payload: DraftUpdatePayload = {};
  const assign = payload as Record<string, unknown>;
  for (const key of fields) if (key !== "body") assign[editable[key]] = changes[key];
  if (changes.body !== undefined) {
    let conversion;
    try { conversion = convertMarkdown(changes.body); }
    catch { throw new DraftChangeError("conversion_failed"); }
    const checkedDiagnostics = z.array(diagnostic).max(100).safeParse(conversion.unsupported_nodes);
    if (!checkedDiagnostics.success || Buffer.byteLength(JSON.stringify(checkedDiagnostics.data), "utf8") > 32 * 1024) throw new DraftChangeError("conversion_failed");
    diagnostics = checkedDiagnostics.data;
    if (diagnostics.length && !changes.allow_unsupported) throw new DraftChangeError("unsupported_markdown", diagnostics);
    payload.draft_body = JSON.stringify(conversion.document);
  }
  const payloadHash = sha(canonical({ conversion_contract: CONVERSION_CONTRACT, changes, payload }));
  return { changes, payload, fields, diagnostics, payloadHash };
}
type Resolved = z.output<typeof resolvedNodes>;
type Changes = z.output<typeof draftChangesInput>;
/** Post URLs or handles this change needs looked up, in input order. */
function lookups(changes: Changes) {
  return [
    ...(changes.insert_blocks ?? []).flatMap(({ block }, i) => block.type === "post" ? [{ kind: "post" as const, value: block.url, field: `/insert_blocks/${i}/block/url` }] : []),
    ...(changes.insert_mentions ?? []).map(({ handle }, i) => ({ kind: "mention" as const, value: handle, field: `/insert_mentions/${i}/handle` })),
  ];
}
async function lookUp(changes: Changes, resolver: NativeResolver | undefined): Promise<Resolved | undefined> {
  const wanted = lookups(changes);
  if (!wanted.length) return;
  return Promise.all(wanted.map(async ({ kind, value, field }) => {
    try {
      if (!resolver) throw new Error("No public reader");
      return kind === "post" ? await resolver.postEmbed(value) : await resolver.mention(value);
    } catch (error) {
      throw new DraftChangeError(error instanceof PublicReadError && error.code === "host_not_allowed" ? "lookup_host_not_allowed" : "lookup_failed", [], [field]);
    }
  }));
}
/** A receipt must carry exactly the lookups its change needs, and each embed must be for the requested post. */
function matchesLookups(changes: Changes, resolved: Resolved): boolean {
  const wanted = lookups(changes);
  return wanted.length === resolved.length && wanted.every(({ kind, value }, i) => {
    const node = resolved[i];
    return kind === "post" ? node.type === "digestPostEmbed" && postSlug(node.attrs.canonical_url) === postSlug(value) : node.type === "substack_mentions";
  });
}
/** Native body operations resolve against the observed body; the payload hash then binds the result. */
function resolveNativeBody(normalized: ReturnType<typeof normalize>, snapshot: Snapshot, resolved: Resolved = []) {
  const { changes, payload } = normalized;
  if (changes.text_edits) {
    let result;
    try { result = editNativeText(snapshot.draft_body, changes.text_edits, MAX_BODY_CHARS); }
    catch { throw new DraftChangeError("unsafe_text_edit"); }
    if (!result) throw new DraftChangeError("unsafe_text_edit");
    payload.draft_body = result.updated;
    normalized.payloadHash = sha(canonical({ conversion_contract: CONVERSION_CONTRACT, changes, payload }));
    return { text_edit_previews: result.previews };
  }
  if (changes.insert_blocks) {
    let result;
    try { result = insertNativeBlocks(snapshot.draft_body, changes.insert_blocks, MAX_BODY_CHARS, resolved as PostEmbedNode[]); }
    catch { throw new DraftChangeError("unsafe_block_insert"); }
    if (!result) throw new DraftChangeError("unsafe_block_insert");
    payload.draft_body = result.updated;
    normalized.payloadHash = sha(canonical({ conversion_contract: CONVERSION_CONTRACT, changes, payload }));
    return { block_insert_previews: result.previews };
  }
  if (changes.insert_mentions) {
    let result;
    try { result = insertNativeMentions(snapshot.draft_body, changes.insert_mentions, resolved as MentionNode[], MAX_BODY_CHARS); }
    catch { throw new DraftChangeError("unsafe_mention"); }
    if (!result) throw new DraftChangeError("unsafe_mention");
    payload.draft_body = result.updated;
    normalized.payloadHash = sha(canonical({ conversion_contract: CONVERSION_CONTRACT, changes, payload }));
    return { mention_previews: result.previews };
  }
  return {};
}
function parseSnapshot(raw: unknown, draftId: number, publicationId: number): Snapshot {
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success) throw new DraftChangeError("invalid_draft", [], [...new Set(parsed.error.issues.slice(0, 16).map(issue => "/" + issue.path.join("/").slice(0, 128)))]);
  if (parsed.data.id !== draftId) throw new DraftChangeError("invalid_draft", [], ["/id"]);
  if (parsed.data.publication_id !== publicationId) throw new DraftChangeError("publication_mismatch");
  return parsed.data;
}
export function requireEditable(snapshot: Pick<Snapshot, "is_published" | "is_scheduled" | "trigger_at" | "scheduled_at" | "email_sent_at" | "published_at">) {
  if (snapshot.is_published !== false) throw new DraftChangeError("published_draft");
  if (snapshot.is_scheduled === true || stateFields.filter(key => key !== "is_scheduled").some(key => snapshot[key] != null)) throw new DraftChangeError("scheduled_draft");
}
async function readBefore(client: DraftChangeClient, draftId: number) {
  let publicationId: number;
  try { publicationId = id.parse((await client.getPublication()).data.id); }
  catch { throw new DraftChangeError("publication_unavailable"); }
  let raw: unknown;
  try { raw = await client.getDraft(draftId); }
  catch { throw new DraftChangeError("draft_unavailable"); }
  const snapshot = parseSnapshot(raw, draftId, publicationId);
  requireEditable(snapshot);
  return { snapshot, publicationId };
}
/** Every requested field must be present in the observed draft to be previewed, fingerprinted and verified. */
function requireReturned(snapshot: Snapshot, normalized: ReturnType<typeof normalize>) {
  const missing = normalized.fields.filter(key => snapshot[editable[key]] === undefined);
  if (missing.length) throw new DraftChangeError("setting_not_returned", [], missing.map(key => `/${editable[key]}`));
}
const observed = (snapshot: Snapshot, key: EditableField) => snapshot[editable[key]] as FieldValue | undefined;
const proposed = (normalized: ReturnType<typeof normalize>, key: EditableField) => normalized.payload[editable[key]] as FieldValue | undefined;
function summarize(value: FieldValue) {
  return value === null
    ? { value_type: "null" as const, characters: 0, sha256: null, preview: null, truncated: false }
    : { value_type: "string" as const, characters: value.length, sha256: sha(value), preview: value.slice(0, PREVIEW_CHARS), truncated: value.length > PREVIEW_CHARS };
}
function changedFields(snapshot: Snapshot, normalized: ReturnType<typeof normalize>) {
  return normalized.fields.filter(key => observed(snapshot, key) !== proposed(normalized, key));
}
function bounded<T>(value: T): T {
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_DRAFT_PLAN_BYTES) throw new DraftChangeError("plan_limit");
  return value;
}

/** Two reads, plus one credential-free public read per post embed or mention. No writes or storage. An unchanged operation returns an empty diff. */
export async function planDraftUpdate(client: DraftChangeClient, input: DraftChangesInput, publication: string, resolver?: NativeResolver): Promise<DraftChangePlan> {
  const normalized = normalize(input);
  const target = selection(client, normalized.changes.draft_id, publication);
  const { snapshot, publicationId } = await readBefore(client, target.draftId);
  requireReturned(snapshot, normalized);
  const resolved = await lookUp(normalized.changes, resolver);
  const previews = resolveNativeBody(normalized, snapshot, resolved);
  const changed = changedFields(snapshot, normalized);
  const result = draftPlanOutput.safeParse({
    format_version: 1,
    receipt: { format_version: 1, conversion_contract: CONVERSION_CONTRACT, publication, publication_url: target.origin,
      publication_id: publicationId, draft_id: target.draftId, observed_at: new Date().toISOString(),
      baseline_sha256: snapshotHash(snapshot), payload_sha256: normalized.payloadHash, ...(resolved ? { resolved_nodes: resolved } : {}) },
    editor_url: target.editorUrl, changed_fields: changed,
    changes: changed.map(key => ({ field: key, before: summarize(observed(snapshot, key) as FieldValue), after: summarize(proposed(normalized, key) as FieldValue), preview_format: key === "body" ? "serialized_prosemirror" : "text" })),
    ...previews,
    proposed_markdown_preview: normalized.changes.body?.slice(0, 2000) ?? null,
    markdown_preview_truncated: (normalized.changes.body?.length ?? 0) > 2000,
    unsupported_nodes: normalized.diagnostics,
    preflight: preflightDraft({ ...snapshot, ...normalized.payload }, target.draftId),
    scheduling_fields_not_returned: stateFields.filter(key => snapshot[key] === undefined),
    scheduling_policy: schedulingPolicy, limitations: DRAFT_CHANGE_LIMITATIONS,
  });
  if (!result.success) throw new DraftChangeError("plan_limit");
  return bounded(result.data);
}

/** Recheck, perform at most one PUT, then perform one readback. Never retry. */
export async function applyDraftUpdate(client: DraftChangeClient, input: DraftApplyInput, publication: string): Promise<DraftChangeResult> {
  const parsed = draftApplyInput.safeParse(input);
  if (!parsed.success) throw new DraftChangeError("invalid_receipt");
  const { receipt, ...changes } = parsed.data;
  const normalized = normalize(changes);
  const target = selection(client, changes.draft_id, publication);
  if (receipt.draft_id !== target.draftId || receipt.publication !== publication || receipt.publication_url !== target.origin) throw new DraftChangeError("invalid_receipt");
  if (!matchesLookups(normalized.changes, receipt.resolved_nodes ?? [])) throw new DraftChangeError("invalid_receipt");
  const nativeBody = !!(changes.text_edits || changes.insert_blocks || changes.insert_mentions);
  if (!nativeBody && receipt.payload_sha256 !== normalized.payloadHash) throw new DraftChangeError("payload_changed");
  const { snapshot, publicationId } = await readBefore(client, target.draftId);
  if (receipt.publication_id !== publicationId) throw new DraftChangeError("invalid_receipt");
  if (receipt.baseline_sha256 !== snapshotHash(snapshot)) throw new DraftChangeError("stale_draft");
  requireReturned(snapshot, normalized);
  if (nativeBody) {
    resolveNativeBody(normalized, snapshot, receipt.resolved_nodes);
    if (receipt.payload_sha256 !== normalized.payloadHash) throw new DraftChangeError("payload_changed");
  }
  const changed = changedFields(snapshot, normalized);
  const base = { format_version: 1 as const, draft_id: target.draftId, publication, publication_id: publicationId, editor_url: target.editorUrl,
    changed_fields: changed, unsupported_nodes: normalized.diagnostics, limitations: DRAFT_CHANGE_LIMITATIONS };
  if (!changed.length) return draftApplyOutput.parse({ ...base, status: "verified", request_status: "not_attempted", write_attempts: 0,
    code: "no_changes", mismatched_fields: [], message: "The reviewed fields already match. No PUT was sent." });
  let requestStatus: "accepted" | "unknown" = "unknown";
  let refused: AuthenticationError | undefined;
  try {
    const reply = await client.writeDraft(target.draftId, normalized.payload);
    if (reply && typeof reply === "object" && !Array.isArray(reply) &&
      "id" in reply && reply.id === target.draftId && !("error" in reply) && !("errors" in reply) &&
      (!("publication_id" in reply) || reply.publication_id === publicationId)) requestStatus = "accepted";
  }
  catch (error) { if (error instanceof AuthenticationError) refused = error; /* A timeout, malformed reply or rejection never triggers another PUT. */ }
  const finish = (status: DraftChangeResult["status"], code: DraftChangeResult["code"], message: string, mismatched: EditableField[] = []) =>
    draftApplyOutput.parse({ ...base, status, request_status: requestStatus, write_attempts: 1, code, mismatched_fields: mismatched, message });
  const refusal = refused && `Substack refused the update (HTTP ${refused.statusCode}, ${refused.reason}${refused.edgeSignal ? `, ${refused.edgeSignal}` : ""}), so it was not applied. ${refused.guidance}`;
  let raw: unknown;
  try { raw = await client.getDraft(target.draftId); }
  catch { return finish("unverified", "readback_unavailable", refusal ? `${refusal} The draft could not be read back either. No retry was attempted.` : "The write was attempted once, but readback failed. Its final state is unverified. Inspect Substack before any further write; no retry was attempted."); }
  let after: Snapshot;
  try { after = parseSnapshot(raw, target.draftId, publicationId); }
  catch { return finish("unverified", "readback_unverifiable", "The write was attempted once, but the readback identity or fields could not be verified. Inspect Substack before any further write; no retry was attempted."); }
  try { requireEditable(after); }
  catch { return finish("conflict", "readback_state_changed", "Readback shows published, scheduled or sent-state indicators. Inspect Substack; no corrective write or retry was attempted."); }
  const absent = normalized.fields.filter(key => after[editable[key]] === undefined);
  if (absent.length) return finish("unverified", "readback_unverifiable", "Requested fields were missing or malformed on readback. Inspect Substack before any further write.", absent);
  const mismatched = normalized.fields.filter(key => observed(after, key) !== proposed(normalized, key));
  if (mismatched.length) return finish("conflict", "readback_mismatch", refusal
    ? `${refusal} No retry was attempted.`
    : "Readback differs from the proposed fields; the cause is not established. Inspect Substack; no corrective write or retry was attempted.", mismatched);
  return finish("verified", "readback_matches", requestStatus === "accepted"
    ? "The changed fields match the requested values in one readback. This does not establish an atomic update or prevent later changes."
    : "The requested fields match readback, but the write response was not confirmed. This verifies observed state, not which request produced it. No retry was attempted.");
}
