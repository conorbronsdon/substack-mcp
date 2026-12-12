import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runDrafts } from "../draft-cli.js";
import { preflightDraft } from "../utils/draft-preflight.js";
import { convertMarkdown } from "../utils/markdown-to-prosemirror.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "draft-check-")); vi.stubGlobal("fetch", vi.fn()); });
afterEach(() => { vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });

async function check(body: string | Buffer, ...flags: string[]) {
  const path = join(dir, "private sample.md");
  writeFileSync(path, body);
  const io = { out: vi.fn(), error: vi.fn() };
  const load = vi.fn(() => []);
  const status = await runDrafts(["check", path, ...flags], load, io);
  expect(load).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  const output = (status === 2 ? io.error : io.out).mock.calls[0][0];
  expect(output).not.toMatch(/private sample|unpublished text|example\.invalid/);
  return { status, data: JSON.parse(output) };
}

it("checks content without inventing metadata or sending private content", async () => {
  const result = await check("unpublished text [source](https://example.invalid/)", "--strict");
  expect(result.status).toBe(0);
  expect(result.data).toMatchObject({ ok: true, write_attempts: 0, findings: [], unsupported_nodes: [] });
  expect(result.data).not.toHaveProperty("draft_id");
});

it("uses the same block locations and counts as remote preflight and supports strict warnings", async () => {
  const text = "unpublished text\n\n[TODO]\n\n![](https://example.invalid/image.jpg)";
  const local = await check(text);
  const remote = preflightDraft({ id: 9, draft_title: "Sample", audience: "everyone",
    draft_body: JSON.stringify(convertMarkdown(text).document) }, 9);
  expect(local.status).toBe(0);
  expect(local.data.findings).toEqual(remote.findings);
  expect(local.data.counts).toEqual(remote.counts);
  expect(local.data.findings).toContainEqual(expect.objectContaining({ code: "editorial_placeholder", message: expect.stringMatching(/^Block 2\./) }));
  expect((await check(text, "--strict")).status).toBe(1);
});

it("reports lossy conversions even without strict mode", async () => {
  const { status, data } = await check("unpublished text\n\n<div>private sample</div>");
  expect(status).toBe(1);
  expect(data.unsupported_nodes[0]).toMatchObject({ line: 3, column: 1 });
  expect(data.ok).toBe(false);
});

it("rejects invalid files and write flags without loading the server", async () => {
  for (const input of [" ", "a".repeat(200001), Buffer.from([255]), Buffer.alloc(1048577)]) {
    expect((await check(input)).status).toBe(2);
  }
  expect((await check("text", "--allow-unsupported")).status).toBe(2);
});
