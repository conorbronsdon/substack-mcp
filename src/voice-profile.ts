import { readBoundedFile } from "./utils/bounded-file.js";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

const MAX_BYTES = 64 * 1024;
const invalid = () => new Error("Cannot load the configured write-like-me profile. Check the path and use a nonempty UTF-8 voice.md or voice.<register>.md file up to 64 KiB.");

/** Paths come exclusively from operator configuration, never MCP arguments. */
export function voiceProfiles(keys: string[], env: NodeJS.ProcessEnv): Map<string, string> {
  const profiles = new Map<string, string>();
  const single = env.SUBSTACK_VOICE_PROFILE;
  const multi = env.SUBSTACK_VOICE_PROFILES;
  if (single !== undefined && (keys.length !== 1 || multi !== undefined)) {
    throw new Error("Use only SUBSTACK_VOICE_PROFILES keyed by publication for multiple publications.");
  }
  let paths: unknown = single === undefined ? {} : { [keys[0]]: single };
  if (multi !== undefined) {
    try { paths = JSON.parse(multi); } catch { throw invalid(); }
  }
  if (!paths || typeof paths !== "object" || Array.isArray(paths)) throw invalid();
  for (const [key, path] of Object.entries(paths)) {
    // Name the mismatch without echoing the key or path: either may identify a private account or directory.
    if (!keys.includes(key)) {
      throw new Error("SUBSTACK_VOICE_PROFILES has a key that matches no configured publication. Use the exact publication keys that substack-mcp doctor --json reports.");
    }
    if (typeof path !== "string") throw invalid();
    const file = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    if (!isAbsolute(file) || !isVoiceFilename(basename(file))) throw invalid();
    profiles.set(key, file);
  }
  return profiles;
}

export function isVoiceFilename(name: string) {
  return /^voice(?:\.[\w-]+)?\.md$/.test(name);
}

export async function readVoice(file: string): Promise<string> {
  try {
    const text = await readBoundedFile(file, MAX_BYTES);
    if (!text.trim() || text.includes("\0")) throw invalid();
    return text;
  } catch { throw invalid(); }
}
