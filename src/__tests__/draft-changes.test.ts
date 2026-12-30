import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  applyDraftUpdate, planDraftUpdate, draftPlanOutput, draftApplyOutput,
  DraftChangeError, MAX_DRAFT_PLAN_BYTES, isHostedImageUrl, type DraftChangesInput,
} from "../api/draft-changes.js";
import { convertMarkdown } from "../utils/markdown-to-prosemirror.js";
import { previewContext } from "../api/native-text.js";
import type { DraftUpdatePayload } from "../api/types.js";
import { AuthenticationError } from "../utils/errors.js";

const originalBody = ' {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Original paragraph"}]}]}\n';
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const input: DraftChangesInput = { draft_id: 42, title: "Revised title", body: "Revised **paragraph**." };

function fixture(overrides: Record<string, unknown> = {}) {
  let state: Record<string, unknown> = {
    id: 42, publication_id: 7, is_published: false,
    draft_title: "Original title", draft_subtitle: null, draft_body: originalBody,
    audience: "everyone", draft_updated_at: "2026-09-07T20:00:00.000Z",
    section_id: null, cover_image: null, draft_bylines: [{ id: 9, is_guest: false }],
    post_date: null, trigger_at: null, scheduled_at: null, email_sent_at: null, published_at: null, is_scheduled: false,
    ...overrides,
  };
  const client = {
    origin: "https://example.substack.com",
    getPublication: vi.fn(async () => ({ data: { id: 7 } })),
    getDraft: vi.fn(async (_id: number): Promise<unknown> => structuredClone(state)),
    writeDraft: vi.fn(async (_id: number, changes: DraftUpdatePayload): Promise<unknown> => {
      state = { ...state, ...changes, draft_updated_at: "2026-09-07T20:01:00.000Z" };
      return structuredClone(state);
    }),
  };
  return { client, get state() { return state; }, setState(value: Record<string, unknown>) { state = value; } };
}

describe("read-only draft plans", () => {
  it("rejects reference expansion beyond the readback body limit before any API call", async () => {
    const { client } = fixture();
    const body = '[x][ref] '.repeat(1000) + '\n\n[ref]: https://example.com/' + 'a'.repeat(3000);
    expect(body.length).toBeLessThan(200_000);
    expect(() => convertMarkdown(body)).toThrow("2,000,000-character output limit");
    await expect(planDraftUpdate(client, { draft_id: 42, body }, "example")).rejects.toMatchObject({ code: "conversion_failed" });
    expect(client.getPublication).not.toHaveBeenCalled();
    expect(client.getDraft).not.toHaveBeenCalled();
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("reports bounded schema field paths without leaking rejected values", async () => {
    const { client } = fixture({ audience: { private: "sensitive marker" }, draft_bylines: [{ id: 9 }] });
    let error: DraftChangeError | undefined;
    try { await planDraftUpdate(client, input, "example"); } catch (caught) { error = caught as DraftChangeError; }
    expect(error?.code).toBe("invalid_draft");
    expect(error?.invalid_fields).toEqual(["/audience", "/draft_bylines/0/is_guest"]);
    expect(JSON.stringify(error)).not.toContain("sensitive marker");
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("describes the exact proposed native body and preflight without writing", async () => {
    const { client } = fixture();
    const plan = await planDraftUpdate(client, input, "example");
    const converted = JSON.stringify(convertMarkdown(input.body!).document);
    expect(plan.changed_fields).toEqual(["title", "body"]);
    expect(plan.changes).toEqual([
      { field: "title", before: { value_type: "string", characters: 14, sha256: hash("Original title"), preview: "Original title", truncated: false },
        after: { value_type: "string", characters: 13, sha256: hash("Revised title"), preview: "Revised title", truncated: false }, preview_format: "text" },
      { field: "body", before: { value_type: "string", characters: originalBody.length, sha256: hash(originalBody), preview: originalBody, truncated: false },
        after: { value_type: "string", characters: converted.length, sha256: hash(converted), preview: converted, truncated: false }, preview_format: "serialized_prosemirror" },
    ]);
    expect(plan.preflight.checks_passed).toBe(true);
    expect(plan.preflight.counts.text_characters).toBe(17);
    expect(plan.proposed_markdown_preview).toBe(input.body);
    expect(plan.receipt).toMatchObject({ format_version: 1, conversion_contract: "markdown-ast-v1", draft_id: 42, publication_id: 7, publication: "example", publication_url: client.origin });
    expect(plan.editor_url).toBe("https://example.substack.com/publish/post/42");
    expect(draftPlanOutput.parse(plan)).toEqual(plan);
    expect(client.getPublication).toHaveBeenCalledTimes(1);
    expect(client.getDraft).toHaveBeenCalledExactlyOnceWith(42);
    expect(client.writeDraft).not.toHaveBeenCalled();
  });

  it.each([-1, 0, 1.2, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])("rejects unsafe ID %s before reading", async draft_id => {
    const { client } = fixture();
    await expect(planDraftUpdate(client, { ...input, draft_id }, "example")).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.getPublication).not.toHaveBeenCalled(); expect(client.getDraft).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([
    { draft_id: 42 }, { draft_id: 42, publish: true }, { draft_id: 42, section_id: 3 },
    { draft_id: 42, title: "x".repeat(10_001) }, { draft_id: 42, audience: "other" },
    { draft_id: 42, body: "x".repeat(200_001) }, { draft_id: 42, subtitle: null },
  ])("rejects empty, unknown or malformed changes before reading", async changes => {
    const { client } = fixture();
    await expect(planDraftUpdate(client, changes as DraftChangesInput, "example")).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.getPublication).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it.each(["", "x".repeat(129)])("rejects an invalid publication key", async publication => {
    const { client } = fixture();
    await expect(planDraftUpdate(client, input, publication)).rejects.toMatchObject({ code: "invalid_selection" });
    expect(client.getPublication).not.toHaveBeenCalled();
  });
  it.each(["http://example.substack.com", "https://user:password@example.substack.com", "https://example.substack.com/path"])("rejects an invalid origin %s", async origin => {
    const { client } = fixture(); client.origin = origin;
    await expect(planDraftUpdate(client, input, "example")).rejects.toMatchObject({ code: "invalid_selection" });
    expect(client.getPublication).not.toHaveBeenCalled();
  });

  it.each([
    ["missing publication ID", { publication_id: undefined }, "invalid_draft"],
    ["null publication ID", { publication_id: null }, "invalid_draft"],
    ["wrong publication", { publication_id: 8 }, "publication_mismatch"],
    ["wrong draft", { id: 43 }, "invalid_draft"],
    ["missing publication state", { is_published: undefined }, "invalid_draft"],
    ["null publication state", { is_published: null }, "invalid_draft"],
    ["string publication state", { is_published: "false" }, "invalid_draft"],
    ["published", { is_published: true }, "published_draft"],
    ["scheduled flag", { is_scheduled: true }, "scheduled_draft"],
    ["scheduled trigger", { trigger_at: "2026-10-01T00:00:00Z" }, "scheduled_draft"],
    ["scheduled timestamp", { scheduled_at: "2026-10-01T00:00:00Z" }, "scheduled_draft"],
    ["sent", { email_sent_at: "2026-09-07T00:00:00Z" }, "scheduled_draft"],
    ["published timestamp", { published_at: "2026-09-07T00:00:00Z" }, "scheduled_draft"],
    ["missing original body", { draft_body: undefined }, "invalid_draft"],
    ["missing subtitle", { draft_subtitle: undefined }, "invalid_draft"],
    ["oversized original body", { draft_body: "x".repeat(2_000_001) }, "invalid_draft"],
  ] as const)("refuses %s without a PUT", async (_name, state, code) => {
    const { client } = fixture(state);
    await expect(planDraftUpdate(client, input, "example")).rejects.toMatchObject({ code });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("keeps missing scheduling evidence explicit and does not infer publication from post_date", async () => {
    const { client } = fixture({ post_date: "2026-09-10T00:00:00Z", trigger_at: undefined, scheduled_at: undefined, email_sent_at: undefined, published_at: undefined, is_scheduled: undefined });
    const plan = await planDraftUpdate(client, input, "example");
    expect(plan.scheduling_fields_not_returned).toEqual(["trigger_at", "scheduled_at", "email_sent_at", "published_at", "is_scheduled"]);
    expect(plan.scheduling_policy).toContain("do not prove");
    expect(plan.scheduling_policy).toContain("post_date alone");
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("preserves null metadata in the review and permits explicit empty replacements", async () => {
    const { client } = fixture({ draft_title: null, draft_subtitle: null, draft_body: null });
    const changes = { draft_id: 42, title: "", subtitle: "", body: "" };
    const plan = await planDraftUpdate(client, changes, "example");
    expect(plan.changed_fields).toEqual(["title", "subtitle", "body"]);
    for (const change of plan.changes) expect(change.before).toEqual({ value_type: "null", characters: 0, sha256: null, preview: null, truncated: false });
    expect(plan.preflight.findings).toContainEqual({ severity: "error", code: "missing_title", message: "Add a draft title." });
    const result = await applyDraftUpdate(client, { ...changes, receipt: plan.receipt }, "example");
    expect(result.status).toBe("verified");
    expect(client.writeDraft.mock.calls[0]).toEqual([42, { draft_title: "", draft_subtitle: "", draft_body: '{"type":"doc","content":[{"type":"paragraph"}]}' }]);
  });
  it("bounds previews without changing the proposed payload or claiming a complete preview", async () => {
    const { client } = fixture({ draft_title: "é".repeat(10_000) });
    const body = "New content. ".repeat(2000);
    const changes = { draft_id: 42, title: "t".repeat(10_000), body };
    const plan = await planDraftUpdate(client, changes, "example");
    expect(plan.changes[0].before.preview).toHaveLength(512);
    expect(plan.changes[0].before.truncated).toBe(true);
    expect(plan.proposed_markdown_preview).toBe(body.slice(0, 2000));
    expect(plan.markdown_preview_truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(plan), "utf8")).toBeLessThan(MAX_DRAFT_PLAN_BYTES);
    await applyDraftUpdate(client, { ...changes, receipt: plan.receipt }, "example");
    expect(client.writeDraft.mock.calls[0][1].draft_body).toBe(JSON.stringify(convertMarkdown(body).document));
  });

  it("requires an explicit conversion-loss acknowledgment before reads, and carries the losses through apply", async () => {
    const { client } = fixture();
    const changes = { draft_id: 42, body: "| A | B |\n|---|---|\n| x | y |" };
    const error = await planDraftUpdate(client, changes, "example").catch(error => error) as DraftChangeError;
    expect(error.code).toBe("unsupported_markdown");
    expect(error.unsupported_nodes[0].type).toBe("table");
    expect(client.getPublication).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
    const acknowledged = { ...changes, allow_unsupported: true };
    const plan = await planDraftUpdate(client, acknowledged, "example");
    const result = await applyDraftUpdate(client, { ...acknowledged, receipt: plan.receipt }, "example");
    expect(result.status).toBe("verified");
    expect(result.unsupported_nodes).toEqual(error.unsupported_nodes);
    expect(JSON.parse(client.writeDraft.mock.calls[0][1].draft_body!).content[0].type).toBe("code_block");
  });
  it("returns a static conversion error without exposing source or reading the API", async () => {
    const { client } = fixture();
    const secret = "example-draft-material";
    const error = await planDraftUpdate(client, { draft_id: 42, body: "> ".repeat(102) + secret }, "example").catch(error => error) as DraftChangeError;
    expect(error.code).toBe("conversion_failed"); expect(error.message).not.toContain(secret);
    expect(client.getPublication).not.toHaveBeenCalled();
  });
  it("does not expose arbitrary failed read messages", async () => {
    const { client } = fixture();
    client.getPublication.mockRejectedValueOnce(new Error("cookie-and-draft-secret"));
    const first = await planDraftUpdate(client, input, "example").catch(error => error) as DraftChangeError;
    expect(first.code).toBe("publication_unavailable"); expect(first.message).not.toContain("secret");
    client.getDraft.mockRejectedValueOnce(new Error("draft-secret"));
    const second = await planDraftUpdate(client, input, "example").catch(error => error) as DraftChangeError;
    expect(second.code).toBe("draft_unavailable"); expect(second.message).not.toContain("secret");
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
});

describe("applying the exact reviewed draft change", () => {
  it("accepts a serialized receipt in an independent client and performs one PUT plus readback", async () => {
    const planning = fixture();
    const plan = await planDraftUpdate(planning.client, input, "example");
    const applying = fixture();
    const result = await applyDraftUpdate(applying.client, { ...input, receipt: JSON.parse(JSON.stringify(plan.receipt)) }, "example");
    expect(result).toMatchObject({ status: "verified", request_status: "accepted", write_attempts: 1, code: "readback_matches", changed_fields: ["title", "body"], mismatched_fields: [] });
    expect(draftApplyOutput.parse(result)).toEqual(result);
    expect(applying.client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_title: "Revised title", draft_body: JSON.stringify(convertMarkdown(input.body!).document) });
    expect(applying.client.getPublication).toHaveBeenCalledTimes(1);
    expect(applying.client.getDraft.mock.calls).toEqual([[42], [42]]);
    expect(planning.client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([
    { title: "Altered title" }, { body: "Altered body" }, { subtitle: "New subtitle" }, { audience: "only_paid" }, { allow_unsupported: true },
  ] as const)("rejects changed proposed input %j before any apply reads", async alteration => {
    const { client } = fixture();
    const plan = await planDraftUpdate(client, input, "example");
    client.getPublication.mockClear(); client.getDraft.mockClear();
    await expect(applyDraftUpdate(client, { ...input, ...alteration, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "payload_changed" });
    expect(client.getPublication).not.toHaveBeenCalled(); expect(client.getDraft).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("binds exact original Markdown even when different syntax converts to the same document", async () => {
    const { client } = fixture();
    expect(convertMarkdown("**word**").document).toEqual(convertMarkdown("__word__").document);
    const plan = await planDraftUpdate(client, { draft_id: 42, body: "**word**" }, "example");
    await expect(applyDraftUpdate(client, { draft_id: 42, body: "__word__", receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "payload_changed" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([
    { draft_title: "Editor title" }, { draft_subtitle: "Editor subtitle" }, { draft_body: originalBody.trim() },
    { audience: "only_paid" }, { section_id: 3 }, { cover_image: "https://substackcdn.com/new.png" },
    { draft_bylines: [{ id: 10, is_guest: false }] }, { draft_updated_at: "2026-09-07T20:01:00Z" },
    { post_date: "2026-09-07T20:02:00Z" }, { type: "podcast" }, { section_id: undefined },
  ])("rejects concurrent changes to baseline fields %j", async alteration => {
    const f = fixture();
    const plan = await planDraftUpdate(f.client, input, "example");
    f.setState({ ...f.state, ...alteration });
    await expect(applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "stale_draft" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([
    [{ is_published: true }, "published_draft"], [{ publication_id: 8 }, "publication_mismatch"],
    [{ is_published: undefined }, "invalid_draft"], [{ is_scheduled: true }, "scheduled_draft"],
  ] as const)("rechecks current state immediately before applying %j", async (alteration, code) => {
    const f = fixture();
    const plan = await planDraftUpdate(f.client, input, "example");
    f.setState({ ...f.state, ...alteration });
    await expect(applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([
    { publication: "other" }, { publication_url: "https://other.substack.com" }, { draft_id: 43 },
    { publication_id: 8 }, { format_version: 2 }, { conversion_contract: "other" }, { baseline_sha256: "0".repeat(64) },
  ])("rejects an altered receipt target or baseline %j", async alteration => {
    const { client } = fixture();
    const plan = await planDraftUpdate(client, input, "example");
    await expect(applyDraftUpdate(client, { ...input, receipt: { ...plan.receipt, ...alteration } } as never, "example")).rejects.toBeInstanceOf(DraftChangeError);
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
  it("does not issue a PUT for a no-op plan", async () => {
    const { client } = fixture();
    const changes = { draft_id: 42, title: "Original title" };
    const plan = await planDraftUpdate(client, changes, "example");
    expect(plan.changes).toEqual([]);
    const result = await applyDraftUpdate(client, { ...changes, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "verified", request_status: "not_attempted", write_attempts: 0, code: "no_changes", changed_fields: [] });
    expect(client.writeDraft).not.toHaveBeenCalled(); expect(client.getDraft).toHaveBeenCalledTimes(2);
  });
  it("ignores object key order but distinguishes omitted optional metadata from null", async () => {
    const f = fixture();
    const plan = await planDraftUpdate(f.client, input, "example");
    f.setState(Object.fromEntries(Object.entries(f.state).reverse()));
    expect((await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example")).status).toBe("verified");
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
});

describe("single-attempt draft readback outcomes", () => {
  it.each([{}, { id: 42, error: "private rejection detail" }, { id: 99 }, { id: 42, publication_id: 8 }])("does not treat an unrecognized write reply as acceptance %j", async reply => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => { f.setState({ ...f.state, ...payload }); return reply; });
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "verified", request_status: "unknown", write_attempts: 1, code: "readback_matches" });
    expect(JSON.stringify(result)).not.toContain("private rejection"); expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it("verifies observed state after a timeout following commit without pretending the response succeeded", async () => {
    const f = fixture();
    const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => {
      f.setState({ ...f.state, ...payload });
      throw new Error("timeout with private raw content");
    });
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "verified", request_status: "unknown", write_attempts: 1, code: "readback_matches" });
    expect(result.message).toContain("not which request");
    expect(JSON.stringify(result)).not.toContain("private raw");
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1); expect(f.client.getDraft).toHaveBeenCalledTimes(3);
  });
  it("reports failed readback after an accepted write without retrying", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.getDraft.mockResolvedValueOnce(structuredClone(f.state)).mockRejectedValueOnce(new Error("private-readback-error"));
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "unverified", request_status: "accepted", code: "readback_unavailable", write_attempts: 1 });
    expect(JSON.stringify(result)).not.toContain("private-readback-error"); expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it("explains a refused update instead of calling the cause unknown", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    const refused = new AuthenticationError("https://example.substack.com/private-path", 403, "forbidden_non_json"); refused.edgeSignal = "cloudflare_challenge";
    f.client.writeDraft.mockRejectedValueOnce(refused);
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "conflict", request_status: "unknown", code: "readback_mismatch", write_attempts: 1 });
    expect(result.message).toContain("HTTP 403, forbidden_non_json, cloudflare_challenge");
    expect(result.message).toContain("so it was not applied");
    expect(result.message).not.toContain("private-path");
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it("explains a refused update when readback fails too", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockRejectedValueOnce(new AuthenticationError("/private-path", 401));
    f.client.getDraft.mockResolvedValueOnce(structuredClone(f.state)).mockRejectedValueOnce(new AuthenticationError("/private-path", 401));
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "unverified", request_status: "unknown", code: "readback_unavailable", write_attempts: 1 });
    expect(result.message).toContain("HTTP 401, invalid_or_expired), so it was not applied");
    expect(result.message).not.toContain("private-path");
  });
  it("still trusts readback over a refusal", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => { f.setState({ ...f.state, ...payload }); throw new AuthenticationError("/api", 403); });
    expect(await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example")).toMatchObject({ status: "verified", request_status: "unknown", code: "readback_matches" });
  });
  it("reports an unknown write and failed readback as unverified with exactly one write", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockRejectedValueOnce(new Error("connection reset"));
    f.client.getDraft.mockResolvedValueOnce(structuredClone(f.state)).mockRejectedValueOnce(new Error("read failed"));
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "unverified", request_status: "unknown", code: "readback_unavailable", write_attempts: 1 });
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it("reports a conflicting readback without issuing a corrective overwrite", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => {
      f.setState({ ...f.state, ...payload, draft_title: "Concurrent editor change" });
      return f.state;
    });
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "conflict", request_status: "accepted", code: "readback_mismatch", mismatched_fields: ["title"] });
    expect(f.state.draft_title).toBe("Concurrent editor change"); expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it.each([{ is_published: true }, { is_scheduled: true }, { email_sent_at: "2026-09-07T21:00:00Z" }])("reports state changes across the residual race %j", async alteration => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => { f.setState({ ...f.state, ...payload, ...alteration }); return f.state; });
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "conflict", code: "readback_state_changed", write_attempts: 1 });
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it.each([{ publication_id: 8 }, { id: 99 }, { is_published: undefined }, { draft_body: undefined }])("never verifies an unreliable readback %j", async alteration => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => { f.setState({ ...f.state, ...payload, ...alteration }); return f.state; });
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "unverified", code: "readback_unverifiable", write_attempts: 1 });
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it("does not label upstream body normalization as exact readback", async () => {
    const f = fixture(); const plan = await planDraftUpdate(f.client, input, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => {
      f.setState({ ...f.state, ...payload, draft_body: payload.draft_body + "\n" }); return f.state;
    });
    const result = await applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "conflict", code: "readback_mismatch", mismatched_fields: ["body"] });
    expect(result.message).toContain("cause is not established"); expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });
  it("a repeated application of an old receipt cannot reapply a committed change", async () => {
    const { client } = fixture(); const plan = await planDraftUpdate(client, input, "example");
    const applying = { ...input, receipt: plan.receipt };
    await applyDraftUpdate(client, applying, "example");
    await expect(applyDraftUpdate(client, applying, "example")).rejects.toMatchObject({ code: "stale_draft" });
    expect(client.writeDraft).toHaveBeenCalledTimes(1);
  });
});

describe("draft settings", () => {
  const cover = "https://substack-post-media.s3.amazonaws.com/public/images/example_1200x630.png";
  const settings = {
    slug: "original-slug", search_engine_title: null, search_engine_description: null, social_title: null,
    description: null, cover_image: null, write_comment_permissions: "everyone", default_comment_sort: "best_first",
  };
  const change = {
    draft_id: 42, slug: "revised-slug", seo_title: "Example SEO title", seo_description: "Example SEO description",
    social_title: "Example social title", social_description: "Example social description", cover_image: cover,
    comment_permissions: "only_paid", comment_sort: "most_recent_first",
  } as const satisfies DraftChangesInput;
  const upstream = {
    slug: "revised-slug", search_engine_title: "Example SEO title", search_engine_description: "Example SEO description",
    social_title: "Example social title", description: "Example social description", cover_image: cover,
    write_comment_permissions: "only_paid", default_comment_sort: "most_recent_first",
  };
  const fields = ["slug", "seo_title", "seo_description", "social_title", "social_description", "cover_image", "comment_permissions", "comment_sort"];

  it("previews every setting, sends only the requested upstream keys and verifies readback", async () => {
    const f = fixture(settings);
    const plan = await planDraftUpdate(f.client, change, "example");
    expect(plan.changed_fields).toEqual(fields);
    expect(plan.changes.every(c => c.preview_format === "text")).toBe(true);
    expect(plan.changes[0]).toEqual({ field: "slug", preview_format: "text",
      before: { value_type: "string", characters: 13, sha256: hash("original-slug"), preview: "original-slug", truncated: false },
      after: { value_type: "string", characters: 12, sha256: hash("revised-slug"), preview: "revised-slug", truncated: false } });
    expect(plan.changes[1].before).toEqual({ value_type: "null", characters: 0, sha256: null, preview: null, truncated: false });
    expect(plan.proposed_markdown_preview).toBeNull();
    expect(draftPlanOutput.parse(plan)).toEqual(plan);
    expect(f.client.writeDraft).not.toHaveBeenCalled();
    const result = await applyDraftUpdate(f.client, { ...change, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "verified", request_status: "accepted", write_attempts: 1, code: "readback_matches", changed_fields: fields, mismatched_fields: [] });
    expect(draftApplyOutput.parse(result)).toEqual(result);
    expect(f.client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, upstream);
    expect(f.state).toMatchObject({ ...upstream, draft_title: "Original title", draft_subtitle: null, draft_body: originalBody, audience: "everyone", section_id: null });
  });

  it("changes one setting alongside metadata without resending untouched settings or the body", async () => {
    const f = fixture(settings);
    const changes = { draft_id: 42, title: "Revised title", comment_sort: "most_recent_first" } as const;
    const plan = await planDraftUpdate(f.client, changes, "example");
    expect(plan.changed_fields).toEqual(["title", "comment_sort"]);
    await applyDraftUpdate(f.client, { ...changes, receipt: plan.receipt }, "example");
    expect(f.client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_title: "Revised title", default_comment_sort: "most_recent_first" });
    expect(f.state).toMatchObject({ ...settings, default_comment_sort: "most_recent_first", draft_body: originalBody });
  });

  it("clears overrides and the cover with explicit null, distinct from omission", async () => {
    const f = fixture({ ...settings, search_engine_title: "Old SEO title", cover_image: cover });
    const changes = { draft_id: 42, seo_title: null, cover_image: null };
    const plan = await planDraftUpdate(f.client, changes, "example");
    expect(plan.changed_fields).toEqual(["seo_title", "cover_image"]);
    expect(plan.changes.map(c => c.after.value_type)).toEqual(["null", "null"]);
    await expect(applyDraftUpdate(f.client, { draft_id: 42, cover_image: null, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "payload_changed" });
    expect((await applyDraftUpdate(f.client, { ...changes, receipt: plan.receipt }, "example")).status).toBe("verified");
    expect(f.client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { search_engine_title: null, cover_image: null });
  });

  it.each([
    "https://substackcdn.com/public/images/example_800x600.png",
    cover,
  ])("accepts the Substack-hosted image %s", url => expect(isHostedImageUrl(url)).toBe(true));

  it.each([
    cover.replace("https:", "http:"), cover.replace("https://", "https://example@"),
    cover.replace(".com/", ".com:8443/"), cover.replace(".com/", ".com.example.org/"),
    cover.replace("/images/", "/images/extra/"), cover.replace("/images/", "/images/../images/"),
    "https://bucketeer-example.substackcdn.com/public/images/example.png", cover + "?", cover + "#", "https://substackcdn.com/image/../public/images/cover.png",
    "https://substackcdn.com/image/fetch/example.png", "http://substackcdn.com/a.png", "https://example.com/a.png", "https://substackcdn.com.example.org/a.png",
    "https://example.org/substackcdn.com/a.png", "https://user:pass@substackcdn.com/a.png", "https://substackcdn.com:8443/a.png",
    " https://substackcdn.com/a.png", "https://substackcdn.com/a b.png", "data:image/png;base64,AAAA", "C:/images/cover.png", "not a url", "",
  ])("refuses an unhosted cover image %j before any read or upload", async url => {
    const { client } = fixture(settings);
    const error = await planDraftUpdate(client, { draft_id: 42, cover_image: url }, "example").catch(error => error) as DraftChangeError;
    expect(error).toMatchObject({ code: "unhosted_cover_image", invalid_fields: ["/cover_image"] });
    expect(error.message).toContain("upload_image");
    expect(client.getPublication).not.toHaveBeenCalled(); expect(client.getDraft).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
  });

  it.each([
    { slug: "Bad Slug" }, { slug: "" }, { slug: "-leading" }, { slug: "double--hyphen" }, { slug: "x".repeat(257) }, { slug: null },
    { seo_title: "x".repeat(2001) }, { social_description: 3 }, { comment_permissions: "paid" }, { comment_permissions: null },
    { comment_sort: "top" }, { cover_image: "https://substackcdn.com/" + "a".repeat(2048) }, { description: "upstream key" },
    { write_comment_permissions: "everyone" },
  ])("rejects malformed or upstream-named setting input %j before reading", async extra => {
    const { client } = fixture(settings);
    await expect(planDraftUpdate(client, { draft_id: 42, ...extra } as DraftChangesInput, "example")).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.getPublication).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
  });

  it("rejects a stale plan if the API stops returning a reviewed setting", async () => {
    const f = fixture(settings);
    const plan = await planDraftUpdate(f.client, change, "example");
    Reflect.deleteProperty(f.state, "default_comment_sort");
    await expect(applyDraftUpdate(f.client, { ...change, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "stale_draft" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });

  it("refuses a requested setting the draft does not return, without a PUT", async () => {
    const { client } = fixture();
    const error = await planDraftUpdate(client, { draft_id: 42, title: "Revised title", comment_sort: "best_first", social_description: "x" }, "example").catch(error => error) as DraftChangeError;
    expect(error).toMatchObject({ code: "setting_not_returned", invalid_fields: ["/description", "/default_comment_sort"] });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });

  it.each(Object.entries({ ...upstream, cover_image: "https://substackcdn.com/public/images/other.png" }))("detects a concurrent change to %s", async (key, value) => {
    const f = fixture(settings);
    const plan = await planDraftUpdate(f.client, input, "example");
    f.setState({ ...f.state, [key]: value });
    await expect(applyDraftUpdate(f.client, { ...input, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "stale_draft" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });

  it.each([
    { slug: "other-slug" }, { seo_title: "Other" }, { seo_description: null }, { social_title: "Other" }, { social_description: "Other" },
    { cover_image: "https://substackcdn.com/public/images/other.png" }, { comment_permissions: "none" }, { comment_sort: "best_first" }, { slug: undefined },
  ] as const)("binds every reviewed setting %j before any apply read", async alteration => {
    const { client } = fixture(settings);
    const plan = await planDraftUpdate(client, change, "example");
    client.getPublication.mockClear(); client.getDraft.mockClear();
    await expect(applyDraftUpdate(client, { ...change, ...alteration, receipt: plan.receipt }, "example")).rejects.toMatchObject({ code: "payload_changed" });
    expect(client.getDraft).not.toHaveBeenCalled(); expect(client.writeDraft).not.toHaveBeenCalled();
  });

  it.each([
    [{ slug: "revised-slug-1" }, ["slug"]], [{ description: undefined }, ["social_description"]],
    [{ write_comment_permissions: "everyone", cover_image: null }, ["cover_image", "comment_permissions"]],
  ] as const)("reports a setting readback mismatch %j without a corrective write", async (normalization, mismatched) => {
    const f = fixture(settings);
    const plan = await planDraftUpdate(f.client, change, "example");
    f.client.writeDraft.mockImplementationOnce(async (_id, payload) => { f.setState({ ...f.state, ...payload, ...normalization }); return f.state; });
    const result = await applyDraftUpdate(f.client, { ...change, receipt: plan.receipt }, "example");
    const missing = "description" in normalization;
    expect(result).toMatchObject({ status: missing ? "unverified" : "conflict", code: missing ? "readback_unverifiable" : "readback_mismatch", mismatched_fields: mismatched, write_attempts: 1 });
    expect(f.client.writeDraft).toHaveBeenCalledTimes(1);
  });

  it.each([{ default_comment_sort: 42 }, { default_comment_sort: "unknown" }, { write_comment_permissions: "unknown" }, { cover_image: {} }])("ignores unknown optional settings %j only for unrelated edits", async value => {
    const f = fixture({ ...settings, ...value });
    await expect(planDraftUpdate(f.client, { draft_id: change.draft_id, title: "New title" }, "example")).resolves.toHaveProperty("receipt");
    await expect(planDraftUpdate(f.client, change, "example")).rejects.toMatchObject({ code: "setting_not_returned" });
  });

  it("sends no PUT when every setting already matches", async () => {
    const f = fixture(upstream);
    const plan = await planDraftUpdate(f.client, change, "example");
    expect(plan.changes).toEqual([]);
    expect(await applyDraftUpdate(f.client, { ...change, receipt: plan.receipt }, "example")).toMatchObject({ code: "no_changes", write_attempts: 0 });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });
});

describe("native text edits", () => {
  const body = ' {\n "type":"doc","content":[{"type":"heading","content":[{"type":"text","text":"A heading"}]},' +
    '{"type":"paywall"},{"type":"unknown_widget","attrs":{"id":9999999999999999999,"caption":"untouched"}},' +
    '{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"link","attrs":{"href":"https://example.com"}}],"text":"A \\u0074ypo in a link 👋"}]}]}]}\n';
  const change = { draft_id: 42, text_edits: [{ find: "typo", replace: "fix" }, { find: "link", replace: "$& **label**" }] };
  it("shows bounded context, preserves the untouched bytes and existing marks, and verifies readback", async () => {
    const f = fixture({ draft_body: body });
    const plan = await planDraftUpdate(f.client, change, "example");
    expect(f.client.writeDraft).not.toHaveBeenCalled();
    expect(plan.proposed_markdown_preview).toBeNull();
    expect(plan.text_edit_previews?.[0]).toEqual({ path: [3, 0, 0], left_context: "A ", find: "typo", replace: "fix", right_context: " in a link 👋" });
    const result = await applyDraftUpdate(f.client, { ...change, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "verified", write_attempts: 1, changed_fields: ["body"] });
    expect(f.client.writeDraft).toHaveBeenCalledWith(42, { draft_body: body.replace("A \\u0074ypo in a link 👋", () => "A fix in a $& **label** 👋") });
  });
  it("never cuts preview context through a surrogate pair", async () => {
    const lone = /\p{Cs}/u;
    // 47 ASCII units then an emoji puts the 48-unit cut between the emoji's two halves on each side.
    const pad = "x".repeat(47);
    const text = `👋${pad}typo${pad}👋`;
    const { left_context, right_context } = previewContext(text, text.indexOf("typo"), text.indexOf("typo") + 4);
    expect(left_context).toBe(pad); expect(right_context).toBe(pad);
    expect(lone.test(left_context) || lone.test(right_context)).toBe(false);
    // A whole pair that fits inside the window is kept.
    const fits = `👋${"x".repeat(46)}typo${"x".repeat(46)}👋`;
    const kept = previewContext(fits, fits.indexOf("typo"), fits.indexOf("typo") + 4);
    expect(kept.left_context.startsWith("👋")).toBe(true); expect(kept.right_context.endsWith("👋")).toBe(true);
    expect(kept.left_context).toHaveLength(48); expect(kept.right_context).toHaveLength(48);
    // End to end: the plan output stays well-formed for strict JSON consumers.
    const draft_body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const f = fixture({ draft_body });
    const plan = await planDraftUpdate(f.client, { draft_id: 42, text_edits: [{ find: "typo", replace: "fix" }] }, "example");
    expect(plan.text_edit_previews?.[0]).toMatchObject({ left_context: pad, right_context: pad });
    expect(JSON.stringify(plan.text_edit_previews)).not.toMatch(/\\ud[89a-f]/i);
  });
  it("binds the original body and exact edits, including their order", async () => {
    const f = fixture({ draft_body: body });
    const { receipt } = await planDraftUpdate(f.client, change, "example");
    await expect(applyDraftUpdate(f.client, { ...change, text_edits: change.text_edits.slice().reverse(), receipt }, "example"))
      .rejects.toMatchObject({ code: "payload_changed" });
    f.setState({ ...f.state, draft_body: body + " " });
    await expect(applyDraftUpdate(f.client, { ...change, receipt }, "example")).rejects.toMatchObject({ code: "stale_draft" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });
  it("preserves raw escaped text for no-ops", async () => {
    const f = fixture({ draft_body: body });
    const same = { draft_id: 42, text_edits: [{ find: "typo", replace: "typo" }] };
    const { receipt } = await planDraftUpdate(f.client, same, "example");
    expect(await applyDraftUpdate(f.client, { ...same, receipt }, "example")).toMatchObject({ code: "no_changes" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([
    { body: "overwrite" }, { allow_unsupported: true }, { text_edits: [] },
    { text_edits: [{ find: "a", replace: "" }] }, { text_edits: [{ find: "a", replace: "b\nc" }] },
    { text_edits: [{ find: "", replace: "c" }] }, { text_edits: [{ find: "a", replace: "\ud800" }] },
  ])("rejects invalid or conflicting input before reads (%#)", async extra => {
    const { client } = fixture();
    await expect(planDraftUpdate(client, { ...change, ...extra }, "example")).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.getDraft).not.toHaveBeenCalled();
  });
  it.each([
    [body, ["A "]], [body, ["typo", "po in"]], [body, ["missing"]], [body, ["untouched"]],
    [body.replace("paragraph", "code_block"), ["typo"]],
    [body.replace("untouched", "A typo in a link 👋"), ["typo"]],
    [body.replace("A heading", "aaa"), ["aa"]], ["{", ["a"]], [null, ["a"]],
    [body.replace("A heading", 'A"},{"type":"text","text":" heading'), ["A heading"]],
  ] as const)("refuses ambiguous, overlapping, missing or unsupported text (%#)", async (draft_body, finds) => {
    const { client } = fixture({ draft_body });
    await expect(planDraftUpdate(client, { draft_id: 42, text_edits: finds.map(find => ({ find, replace: "new" })) }, "example"))
      .rejects.toMatchObject({ code: "unsafe_text_edit" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
});

describe("native block inserts", () => {
  const body = ' {"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"link","attrs":{"href":"https://example.com"}}],"text":"Free part"},{"type":"footnoteAnchor","attrs":{"number":1}}]},' +
    '{"type":"footnote","attrs":{"number":1},"content":[{"type":"paragraph","content":[{"type":"text","text":"Note"}]}]},' +
    '{"type":"paywall"},{"type":"unknown_widget","attrs":{"id":9999999999999999999}}]}\n';
  const youtube = '{"type":"youtube2","attrs":{"videoId":"exampleVid1"}}';
  const button = '{"type":"button","attrs":{"url":"https://example.com/subscribe","text":"Subscribe"}}';
  const change = { draft_id: 42, insert_blocks: [
    { index: 2, block: { type: "button" as const, text: "Subscribe", url: "https://example.com/subscribe" } },
    { index: 4, block: { type: "youtube" as const, video_id: "exampleVid1" } },
  ] };
  const expected = body.replace('{"type":"paywall"}', () => `${button},{"type":"paywall"}`).replace(/\]\}\n$/, () => `,${youtube}]}\n`);

  it("previews the paywall side, then writes only the reviewed insertions and verifies readback", async () => {
    const f = fixture({ draft_body: body });
    const plan = await planDraftUpdate(f.client, change, "example");
    expect(f.client.writeDraft).not.toHaveBeenCalled();
    expect(plan.changed_fields).toEqual(["body"]);
    expect(plan.proposed_markdown_preview).toBeNull();
    expect(plan.block_insert_previews?.map(p => [p.index, p.node.type, p.paywall])).toEqual([[2, "button", "before_paywall"], [4, "youtube2", "after_paywall"]]);
    expect(plan.preflight.counts.paywalls).toBe(1);
    expect(draftPlanOutput.parse(plan)).toEqual(plan);
    const result = await applyDraftUpdate(f.client, { ...change, receipt: plan.receipt }, "example");
    expect(result).toMatchObject({ status: "verified", request_status: "accepted", write_attempts: 1, changed_fields: ["body"] });
    expect(f.client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: expected });
  });
  it("binds settings and native blocks to the same receipt and PUT", async () => {
    const f = fixture({ draft_body: body, search_engine_title: null });
    const combined = { ...change, seo_title: "New SEO" };
    const plan = await planDraftUpdate(f.client, combined, "example");
    expect(plan.block_insert_previews).toHaveLength(2);
    expect(plan.changed_fields).toEqual(expect.arrayContaining(["body", "seo_title"]));
    await expect(applyDraftUpdate(f.client, { ...combined, seo_title: "Other", receipt: plan.receipt }, "example"))
      .rejects.toMatchObject({ code: "payload_changed" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
    const result = await applyDraftUpdate(f.client, { ...combined, receipt: plan.receipt }, "example");
    expect(result.status).toBe("verified");
    expect(f.client.writeDraft).toHaveBeenCalledExactlyOnceWith(42, { draft_body: expected, search_engine_title: "New SEO" });
  });
  it("binds the exact inserts and the observed body", async () => {
    const f = fixture({ draft_body: body });
    const { receipt } = await planDraftUpdate(f.client, change, "example");
    await expect(applyDraftUpdate(f.client, { ...change, insert_blocks: change.insert_blocks.slice().reverse(), receipt }, "example"))
      .rejects.toMatchObject({ code: "payload_changed" });
    await expect(applyDraftUpdate(f.client, { ...change, insert_blocks: [{ ...change.insert_blocks[0], index: 3 }, change.insert_blocks[1]], receipt }, "example"))
      .rejects.toMatchObject({ code: "payload_changed" });
    f.setState({ ...f.state, draft_body: body + " " });
    await expect(applyDraftUpdate(f.client, { ...change, receipt }, "example")).rejects.toMatchObject({ code: "stale_draft" });
    expect(f.client.writeDraft).not.toHaveBeenCalled();
  });
  it.each([{ body: "overwrite" }, { allow_unsupported: true }, { text_edits: [{ find: "Free", replace: "Open" }] }, { insert_blocks: [] },
    { insert_blocks: [{ index: 0, block: { type: "embedded_post", url: "https://example.substack.com/p/x" } }] }])("rejects conflicting or unsupported input before reads (%#)", async extra => {
    const { client } = fixture({ draft_body: body });
    await expect(planDraftUpdate(client, { ...change, ...extra } as never, "example")).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.getDraft).not.toHaveBeenCalled();
  });
  it.each([[body, 1], [body, 5], [null, 0], ["{", 0]] as const)("refuses unsafe positions or bodies without writing (%#)", async (draft_body, index) => {
    const { client } = fixture({ draft_body });
    await expect(planDraftUpdate(client, { draft_id: 42, insert_blocks: [{ index, block: { type: "youtube", video_id: "exampleVid1" } }] }, "example"))
      .rejects.toMatchObject({ code: "unsafe_block_insert" });
    expect(client.writeDraft).not.toHaveBeenCalled();
  });
});
