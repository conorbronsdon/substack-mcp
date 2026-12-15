import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SubstackClient } from "../api/client.js";
import { rankPosts } from "../api/rankings.js";
import { createServer } from "../server.js";
import { registerEditorial } from "../editorial.js";
import { editorialBrief } from "../editorial-brief.js";
import { readVoice, voiceProfiles } from "../voice-profile.js";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function profile() {
  const dir = await mkdtemp(join(tmpdir(), "example-editor-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "voice.newsletter.md");
}

async function connect(env: NodeJS.ProcessEnv, keys = ["a"]) {
  const pubs = keys.map(key => ({
    key, label: key, client: new SubstackClient("https://" + key + ".substack.com", "example-token", "1"),
  }));
  const reads = pubs.map(p => vi.spyOn(p.client, "rankPosts").mockImplementation(input =>
    rankPosts(input, async () => ({ rows: [], total: 0 }))));
  const server = createServer(pubs);
  registerEditorial(server, pubs, env);
  const client = new Client({ name: "test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  cleanup.push(async () => { await client.close(); await server.close(); });
  const prompts = (await client.listPrompts()).prompts.map(p => p.name);
  return { client, prompts, reads };
}

it("leaves default clients untouched", async () => {
  const { client, prompts } = await connect({});
  expect(prompts).toHaveLength(4);
  expect((await client.listResources()).resources).toHaveLength(1);
});

it("loads only the requested voice, on demand, without the editor or a Substack read", async () => {
  const file = await profile();
  const { client, prompts, reads } = await connect({ SUBSTACK_VOICE_PROFILE: file });
  expect(prompts).toContain("write_in_my_voice");
  expect(prompts).not.toContain("managing_editor");
  const uri = "substack://voice/a";
  await expect(client.readResource({ uri })).rejects.toThrow(/Cannot load/);
  await writeFile(file, "# Voice profile: Example\nShort openings.");
  expect((await client.readResource({ uri })).contents[0]).toMatchObject({ text: expect.stringContaining("Short openings") });
  await writeFile(file, "Revised style");
  const request = await client.getPrompt({ name: "write_in_my_voice", arguments: { task: "Check draft 12" } });
  expect(request.messages[1].content).toMatchObject({ type: "resource", resource: { uri, text: "Revised style" } });
  expect(JSON.stringify(request)).not.toContain(file);
  expect(reads[0]).not.toHaveBeenCalled();
});

it("requires an exact publication and never falls back to another profile", async () => {
  const file = await profile();
  await writeFile(file, "Example voice");
  const keys = ["a", "b"];
  expect(() => voiceProfiles(keys, { SUBSTACK_VOICE_PROFILE: file })).toThrow();
  expect(() => voiceProfiles(keys, { SUBSTACK_VOICE_PROFILES: JSON.stringify({ c: file }) })).toThrow();
  const unknown = "example-unknown-key";
  let message = "";
  try { voiceProfiles(keys, { SUBSTACK_VOICE_PROFILES: JSON.stringify({ a: file, [unknown]: file }) }); } catch (error) { message = (error as Error).message; }
  expect(message).toMatch(/matches no configured publication/);
  expect(message).not.toMatch(/Check the path/);
  expect(message).not.toContain(unknown);
  expect(message).not.toContain(file);
  const { client, reads } = await connect({
    SUBSTACK_VOICE_PROFILES: JSON.stringify({ a: file }), SUBSTACK_MANAGING_EDITOR: "1",
  }, keys);
  await expect(client.getPrompt({ name: "write_in_my_voice", arguments: { task: "draft", publication: "b" } })).rejects.toThrow();
  await expect(client.getPrompt({ name: "managing_editor" })).rejects.toThrow();
  await expect(client.getPrompt({ name: "managing_editor", arguments: { publication: "c" } })).rejects.toThrow();
  const result = await client.getPrompt({ name: "managing_editor", arguments: { publication: "b" } });
  expect(JSON.stringify(result)).not.toContain("Example voice");
  expect(reads[0]).not.toHaveBeenCalled();
  expect(reads[1]).toHaveBeenCalledOnce();
});

it("allows the editor independently", async () => {
  const { client, prompts } = await connect({ SUBSTACK_MANAGING_EDITOR: "1" });
  expect(prompts).not.toContain("write_in_my_voice");
  const resource = await client.readResource({ uri: "substack://editorial/a" });
  const content = resource.contents[0];
  if (!("text" in content)) throw new Error("Expected a JSON resource");
  expect(JSON.parse(content.text).recent.subscribes_per_1000_views).toBeNull();
});

it("rejects invalid profiles and redacts paths", async () => {
  const path = await profile();
  for (const value of ["voice.md", path + ".json", path + "\n"]) {
    expect(() => voiceProfiles(["a"], { SUBSTACK_VOICE_PROFILE: value })).toThrow();
  }
  for (const data of [" ", Buffer.from([255]), "a".repeat(65537)]) {
    await writeFile(path, data);
    await expect(readVoice(path)).rejects.toThrow(/Cannot load/);
    await expect(readVoice(path)).rejects.not.toThrow(path);
  }
});

const now = Date.UTC(2026, 10, 1);
const row = (post_id: number, age: number, views = 100, subscribes: number | null = 1) =>
  ({ post_id, post_date: new Date(now - age * 86400000).toISOString(), type: "post", views, subscribes });
function fixture(rows: object[]) {
  return { rankPosts: vi.fn((input: Parameters<typeof rankPosts>[0]) =>
    rankPosts(input, async () => ({ rows: rows.slice(input.offset!, input.offset! + input.limit!), total: rows.length }))) };
}

it("uses paired totals, preserves zero and unknown, and respects window boundaries", async () => {
  const result = await editorialBrief(fixture([
    row(1, 7), row(2, 8, 100, 4), row(3, 9, 100, null), row(4, 10, 900, 0), row(9, 11, 0),
    row(5, 35, 0), row(6, 36, 300, 3), row(7, 63), row(8, 64),
  ]), "a", now);
  expect(result.recent).toMatchObject({ posts: 5, eligible_posts: 2, subscribes_per_1000_views: 4 });
  expect(result.previous).toMatchObject({ posts: 2, subscribes_per_1000_views: 10 });
  expect(result.recent.by_type[0].eligible_views).toBe(1000);
  expect(result.recent.evidence[1].subscribes).toBeNull();
});

it("bounds pagination and flags incomplete or drifting data", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => row(i+1, 10));
  rows[20] = rows[19];
  const source = fixture(rows);
  const result = await editorialBrief(source, "a", now);
  expect(source.rankPosts).toHaveBeenCalledTimes(5);
  expect(result.coverage).toMatchObject({ partial: true, duplicates: 1, truncated: true });
  expect(result.recent.posts).toBe(99);
});

it("uses only the enabled memory features when planning and never requests sync", async () => {
  const { client, reads } = await connect({ SUBSTACK_MANAGING_EDITOR: "1", SUBSTACK_HISTORY: "1" });
  const brief = JSON.stringify(await client.getPrompt({ name: "managing_editor" }));
  expect(brief).toContain("get_post_history");
  expect(brief).not.toContain("search_local_archive");
  expect(brief).toContain("Never run sync_publication");
  expect(reads[0]).toHaveBeenCalledOnce();
});

it.each(["brief", "calendar", "performance", "repurpose"])("uses supplied material for %s without analytics or profile reads", async workflow => {
  const file = await profile();
  const { client, reads } = await connect({
    SUBSTACK_MANAGING_EDITOR: "1", SUBSTACK_VOICE_PROFILE: file, SUBSTACK_HISTORY: "1", SUBSTACK_ARCHIVE: "1",
  });
  const result = await client.getPrompt({ name: "managing_editor", arguments: { workflow, evidence: "supplied", focus: "Use three hours" } });
  expect(result.messages).toHaveLength(1);
  const message = JSON.stringify(result);
  expect(message).toContain("Use three hours");
  expect(message).toContain("Do not read files, tools");
  expect(message).not.toContain("substack://");
  expect(message).not.toContain("sync_publication");
  expect(reads[0]).not.toHaveBeenCalled();
});

it("repurposes only the selected source and never requests analytics", async () => {
  const { client, reads } = await connect({ SUBSTACK_MANAGING_EDITOR: "1" }, ["a", "b"]);
  const result = await client.getPrompt({ name: "managing_editor", arguments: { publication: "b", workflow: "repurpose", focus: "Draft 42" } });
  expect(result.messages[0].content).toMatchObject({ type: "text", text: expect.stringContaining('Pass publication "b"') });
  expect(JSON.stringify(result)).toContain("export_draft");
  expect(reads.every(read => !read.mock.calls.length)).toBe(true);
});

it("keeps briefs useful on an outage without exposing upstream messages or claiming zero activity", async () => {
  const { client, reads } = await connect({ SUBSTACK_MANAGING_EDITOR: "1" });
  reads[0].mockRejectedValue(new Error("private failure detail"));
  const result = await client.getPrompt({ name: "managing_editor", arguments: { workflow: "calendar" } });
  expect(result.messages).toHaveLength(1);
  const text = JSON.stringify(result);
  expect(text).toContain("Email statistics are unavailable");
  expect(text).toContain("weekly hours");
  expect(text).not.toContain("private failure");
  expect(reads[0]).toHaveBeenCalledOnce();
  await expect(client.readResource({ uri: "substack://editorial/a" })).rejects.toThrow("Email statistics unavailable");
});

it("preserves previously observed evidence if a subsequent page fails", async () => {
  const rows = Array.from({ length: 21 }, (_, i) => row(i + 1, 9));
  const first = fixture(rows);
  const source = { rankPosts: vi.fn(async (input: Parameters<typeof rankPosts>[0]) => {
    if (input.offset) throw new Error("private failure");
    return first.rankPosts(input);
  }) };
  const result = await editorialBrief(source, "a", now);
  expect(result.coverage).toMatchObject({ pages: 1, read_failed: true, partial: true, truncated: true });
  expect(result.recent.posts).toBe(20);
  expect(JSON.stringify(result)).not.toContain("private failure");
  expect(source.rankPosts).toHaveBeenCalledTimes(2);
});
