import { constants } from "node:fs";
import { open } from "node:fs/promises";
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
    if (!keys.includes(key) || typeof path !== "string") throw invalid();
    const file = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    if (!isAbsolute(file) || !/^voice(?:\.[\w-]+)?\.md$/.test(basename(file))) throw invalid();
    profiles.set(key, file);
  }
  return profiles;
}

export async function readVoice(file: string): Promise<string> {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) throw invalid();
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length));
      if (length > MAX_BYTES || !text.trim() || text.includes("\0")) throw invalid();
      return text;
    } finally { await handle.close(); }
  } catch { throw invalid(); }
}
