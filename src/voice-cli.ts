import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isVoiceFilename, readVoice, voiceProfiles } from "./voice-profile.js";

const usage = [
  "Usage: substack-mcp voice list [directory]",
  "       substack-mcp voice config <voice.md>",
  "       substack-mcp voice config --map <publication>=<file> [--map <publication>=<file> ...]",
  "Offline. List filenames only in ~/.config/write-like-me or one directory. Config validates only selected files and prints a private MCP environment snippet containing paths. No file writes, account lookup or network.",
].join("\n");

export async function runVoice(args: string[], io = {
  out: (text: string) => console.log(text), error: (text: string) => console.error(text),
}) {
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) { io.out(usage); return 0; }
  const invalid = () => { io.error(usage); return 2; };
  const absolute = (file: string) => file.startsWith("~/") ? join(homedir(), file.slice(2)) : resolve(file);
  const [action, ...values] = args;
  if (action === "list") {
    if (values.length > 1 || values[0]?.startsWith("-")) return invalid();
    const dir = absolute(values[0] ?? "~/.config/write-like-me");
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      const profiles = entries.filter(entry => entry.isFile() && isVoiceFilename(entry.name))
        .map(entry => join(dir, entry.name)).sort();
      io.out(JSON.stringify({ profiles }, null, 2));
      return 0;
    } catch {
      io.error("Cannot list that directory. Choose an existing write-like-me profile directory.");
      return 2;
    }
  }
  if (action !== "config" || !values.length) return invalid();
  let env: NodeJS.ProcessEnv;
  let keys: string[];
  if (values.length === 1 && !values[0].startsWith("-")) {
    env = { SUBSTACK_VOICE_PROFILE: absolute(values[0]) };
    keys = ["default"];
  } else {
    const mapping = new Map<string, string>();
    for (let i = 0; i < values.length; i += 2) {
      const match = /^([a-z0-9-]+)=(.+)$/.exec(values[i + 1] ?? "");
      if (values[i] !== "--map" || !match || mapping.has(match[1])) return invalid();
      mapping.set(match[1], absolute(match[2]));
    }
    keys = [...mapping.keys()];
    env = { SUBSTACK_VOICE_PROFILES: JSON.stringify(Object.fromEntries(mapping)) };
  }
  try {
    for (const path of voiceProfiles(keys, env).values()) await readVoice(path);
  } catch {
    io.error("Check each selected voice.md or voice.<register>.md. Use nonempty regular UTF-8 files up to 64 KiB.");
    return 2;
  }
  io.out(JSON.stringify({ env }, null, 2));
  return 0;
}
