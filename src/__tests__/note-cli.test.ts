import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runNotes } from "../note-cli.js";
import { prepareNote } from "../utils/note-preview.js";

describe("offline Note preview", () => {
  let dir: string;
  let path: string;
  const fetch = vi.fn();
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "example-note-"));
    path = join(dir, "private-note.md");
    vi.stubGlobal("fetch", fetch);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
    expect(fetch).not.toHaveBeenCalled();
  });
  async function preview(text: string | Buffer, ...flags: string[]) {
    await writeFile(path, text);
    const out = vi.fn(), error = vi.fn();
    const status = await runNotes(["preview", path, ...flags], { out, error });
    return { status, output: out.mock.calls[0]?.[0], failure: error.mock.calls[0]?.[0] };
  }
  it("returns the exact Note body and a separate unfetched attachment", async () => {
    const body = "Hello **world**";
    const url = "https://example.com/post";
    const result = await preview(body, "--url", url);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ attachment_url: url, write_attempts: 0, body_json: prepareNote(body)?.bodyJson });
    expect(result.failure).toBeUndefined();
  });
  it("renders readable local HTML with escaped content, inert links and image placeholders", async () => {
    const body = "**Read** [this](https://example.com/a)\n\n![A caption](https://example.com/photo.jpg)\n\n`<b>private</b>`";
    const result = await preview(body, "--html", "--url", "https://example.com/card?a=1&b=2");
    expect(result.status).toBe(0);
    expect(result.output).toContain("<strong>Read</strong>");
    expect(result.output).toContain("&lt;b&gt;private&lt;/b&gt;");
    expect(result.output).toContain("A caption");
    expect(result.output).toContain("https://example.com/card?a=1&amp;b=2");
    expect(result.output).toContain("default-src 'none'");
    expect(result.output).not.toMatch(/<(script|img|iframe|a |link )| href=| src=/i);
  });
  it.each(["<!-- paywall -->", "<b>example</b>", "Hi[^1]\n\n[^1]: private"])
  ("reports unsupported conversions without printing the Note", async text => {
    const result = await preview(text, "--html");
    expect(result.status).toBe(2);
    expect(result.output).toBeUndefined();
    expect(JSON.parse(result.failure)).toMatchObject({ code: "unsupported_markdown", write_attempts: 0 });
    expect(result.failure).not.toContain("private");
  });
  it.each([["--publish"], ["--html", "--html"], ["--url"], ["--url", "http://example.com"],
    ["--url", "https://example.com", "--url", "https://example.org"], ["--url", "https://user@example.com"]])
  ("rejects unsupported options (%#)", async (...flags: string[]) => {
    const result = await preview("example-sensitive-copy", ...flags);
    expect(result.status).toBe(2);
    expect(result.output).toBeUndefined();
    expect(result.failure).not.toContain("example-sensitive-copy");
    expect(result.failure).not.toContain(path);
  });
  it.each(["   ", Buffer.from([0xff]), "x".repeat(200001), Buffer.alloc(1024 * 1024 + 1)])
  ("rejects empty, invalid and oversized input (%#)", async text => {
    const result = await preview(text);
    expect(result.status).toBe(2);
    expect(result.output).toBeUndefined();
    expect(result.failure).not.toContain(path);
  });
});
