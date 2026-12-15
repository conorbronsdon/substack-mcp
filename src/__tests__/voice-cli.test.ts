import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runVoice } from "../voice-cli.js";
import { voiceProfiles } from "../voice-profile.js";
import { topLevelHelp } from "../cli-help.js";

it("lists the voice command and drafts check in top-level help", () => {
  expect(topLevelHelp).toContain("voice list/config");
  expect(topLevelHelp).toContain("run voice --help");
  expect(topLevelHelp).toMatch(/drafts [a-z/]*\bcheck\b/);
});

let dir: string, newsletter: string, studio: string;
const secret = "Example private reference passage";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "example voice profiles "));
  newsletter = join(dir, "voice.newsletter.md");
  studio = join(dir, "voice.md");
  await writeFile(newsletter, secret);
  await writeFile(studio, secret);
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(async () => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

async function command(...args: string[]) {
  const out = vi.fn(), error = vi.fn();
  const status = await runVoice(args, { out, error });
  expect(JSON.stringify([out.mock.calls, error.mock.calls])).not.toContain(secret);
  return { status, output: out.mock.calls[0]?.[0], failure: error.mock.calls[0]?.[0] };
}

it("lists only matching filenames without loading or validating file contents", async () => {
  await writeFile(studio, Buffer.from([255]));
  await writeFile(join(dir, "voice.json"), "{}");
  await writeFile(join(dir, "reference.md"), secret);
  await mkdir(join(dir, "voice.hidden.md"));
  const result = await command("list", dir);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output).profiles).toEqual([newsletter, studio].sort());
  expect((await command("config", newsletter)).status).toBe(0);
});

it("generates a reusable env fragment without enabling the managing editor", async () => {
  const single = await command("config", newsletter);
  expect(JSON.parse(single.output)).toEqual({ env: { SUBSTACK_VOICE_PROFILE: newsletter } });
  const multi = await command("config", "--map", "weekly=" + newsletter, "--map", "studio=" + studio);
  const { env } = JSON.parse(multi.output);
  expect(Object.keys(env)).toEqual(["SUBSTACK_VOICE_PROFILES"]);
  expect(voiceProfiles(["weekly", "studio", "extra"], env)).toEqual(new Map([["weekly", newsletter], ["studio", studio]]));
});

it("fails as a unit on missing files, invalid data or duplicate publication keys", async () => {
  await writeFile(studio, "");
  for (const args of [
    ["config", "--map", "weekly=" + newsletter, "--map", "weekly=" + studio],
    ["config", "--map", "weekly=" + newsletter, "--map", "other=" + studio],
    ["config", join(dir, "voice.missing.md")], ["config", "--map"], ["config", "--map", "BAD KEY=" + newsletter],
    ["config", newsletter, studio], ["list", join(dir, "missing")], ["config", "voice.json"],
  ]) {
    const result = await command(...args);
    expect(result.status).toBe(2);
    expect(result.output).toBeUndefined();
    expect(result.failure).not.toContain(dir);
  }
});

it("selects an exact named register in a project without falling back to voice.md", async () => {
  const result = await command("config", "--register", "newsletter", dir);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ env: { SUBSTACK_VOICE_PROFILE: newsletter } });
  for (const name of ["other", "", "../newsletter", "newsletter.md", "--map", "x/y"]) {
    const invalid = await command("config", "--register", name, dir);
    expect(invalid.status).toBe(2);
    expect(invalid.output).toBeUndefined();
    expect(invalid.failure).not.toContain(dir);
  }
  expect((await command("config", "--register", "newsletter", dir, "--map")).status).toBe(2);
});
