// Local acceptance test for the local build. No real account or model is needed.
import { expectedTools } from "./expected-tools.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const file = relative => fileURLToPath(new URL(relative, import.meta.url));
const server = file("../dist/index.js");
const profiles = { weekly: file("../examples/editorial/voice.newsletter.md"), studio: file("../examples/editorial/voice.studio.md") };
const scratch = mkdtempSync(join(tmpdir(), "example-editorial-"));
const env = { SUBSTACK_MCP_HOME: scratch, MCP_TRANSPORT: "stdio", SUBSTACK_REQUEST_TIMEOUT_MS: "100" };
for (const key of Object.keys(profiles)) {
  const prefix = "SUBSTACK_PUB_" + key.toUpperCase() + "_";
  env[prefix + "PUBLICATION_URL"] = "https://" + key + ".example.invalid";
  env[prefix + "SESSION_TOKEN"] = "example-" + randomUUID();
  env[prefix + "USER_ID"] = "1";
}

async function check(label, { voice = false, editor = false, memory = false } = {}) {
  const options = { ...env };
  if (voice) options.SUBSTACK_VOICE_PROFILES = JSON.stringify(profiles);
  if (editor) options.SUBSTACK_MANAGING_EDITOR = "1";
  if (memory) Object.assign(options, { SUBSTACK_ARCHIVE: "1", SUBSTACK_HISTORY: "1" });
  const client = new Client({ name: "example-editorial-tour", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: [server], env: options, stderr: "pipe" });
  try {
    await client.connect(transport, { timeout: 10000 });
    const { tools } = await client.listTools();
    const { prompts } = await client.listPrompts();
    const { resources } = await client.listResources();
    const extra = memory ? ["sync_publication", "get_post_history", "search_local_archive", "compare_publication_history"] : [];
    assert.deepEqual(tools.map(tool => tool.name).sort(), [...expectedTools, ...extra].sort());
    assert.equal(prompts.length, 4 + Number(editor) + Number(voice));
    assert.equal(resources.length, 1 + 2 * (Number(editor) + Number(voice)));
    assert.equal(prompts.some(p => p.name === "write_in_my_voice"), voice);
    assert.equal(prompts.some(p => p.name === "managing_editor"), editor);
    for (const [publication, profile] of Object.entries(profiles)) {
      assert.equal(resources.some(r => r.uri === "substack://voice/" + publication), voice);
      assert.equal(resources.some(r => r.uri === "substack://editorial/" + publication), editor);
      if (voice) {
        const response = await client.getPrompt({
          name: "write_in_my_voice", arguments: { publication, task: "Review my opening." }
        });
        const resource = response.messages[1].content.resource;
        assert.equal(resource.uri, "substack://voice/" + publication);
        assert.equal(resource.text, readFileSync(profile, "utf8"));
      }
      if (editor) {
        const response = await client.getPrompt({
          name: "managing_editor", arguments: { publication, workflow: "calendar", evidence: "supplied",
            focus: "Plan two issues for a reading group with four hours of reporting per week." }
        });
        assert.equal(response.messages.length, 1);
        assert.equal(response.messages[0].content.type, "text");
        if (publication === "weekly" && !voice && process.argv.includes("--show-prompt")) {
          console.log("\nSupplied-material prompt for the weekly example\n\n" + response.messages[0].content.text + "\n");
        }
      }
      if (memory) {
        const response = await client.callTool({ name: "search_local_archive",
          arguments: { publication, query: "reading", metadata_only: true } });
        assert.equal(response.structuredContent.publication, publication);
        assert.equal(response.structuredContent.total_matches, 0);
      }
    }
    console.log(label.padEnd(18), tools.length, "tools ·", prompts.length, "prompts ·", resources.length, resources.length === 1 ? "resource" : "resources");
  } finally {
    await client.close();
  }
}

try {
  await check("Default");
  await check("Voice only", { voice: true });
  await check("Editor only", { editor: true });
  await check("Archive + history", { memory: true });
  await check("All enabled", { voice: true, editor: true, memory: true });
  assert.deepEqual(readdirSync(scratch), []);
  console.log("Both publications used the expected profiles. No archive was created.");
} finally {
  if (!readdirSync(scratch).length) rmdirSync(scratch);
}
