import { requestJson, MAX_JSON_BYTES } from "./request.js";
import { DEFAULT_BROWSER_USER_AGENT } from "./browser-user-agent.js";
import { validateCredentials } from "../auth/validate-credentials.js";

/** The only origin that ever receives the reader cookie. */
export const READER_ORIGIN = "https://substack.com";

/** A dedicated substack.com account session. Never derived from a publication session. */
export interface ReaderCredential { sessionToken: string; userId: string }
export type ReaderRequest = (path: string, init?: RequestInit, maxBytes?: number) => Promise<unknown>;

// Includes URLSearchParams' unescaped set (*-._) so encoded cursors pass.
const FIXED_PATH = /^\/api\/v1\/[A-Za-z0-9/_.~%?&=+*-]*$/;

/**
 * Shared reader transport for community writes and reader research.
 * Sends only `substack.sid`, only to https://substack.com, only fixed /api/v1
 * paths, with no caller headers. JSON redirects are rejected by requestJson, so
 * the cookie cannot follow a redirect to another host.
 */
export function readerSession(reader: ReaderCredential, userAgent?: string, timeoutMs?: number): { userId: number; request: ReaderRequest } {
  const validated = validateCredentials(READER_ORIGIN, reader.sessionToken, reader.userId);
  const cookie = `substack.sid=${reader.sessionToken};`;
  const request: ReaderRequest = (path, init = {}, maxBytes = MAX_JSON_BYTES) => {
    if (path.split("?")[0].includes("%") || !FIXED_PATH.test(path) || path.split("?")[0].includes("//") || path.split("?")[0].includes("..")) {
      return Promise.reject(new Error("Reader requests accept only fixed /api/v1 paths."));
    }
    return requestJson(`${READER_ORIGIN}${path}`, {
      ...init, headers: { Cookie: cookie, "User-Agent": userAgent || DEFAULT_BROWSER_USER_AGENT,
        Accept: "application/json", Referer: `${READER_ORIGIN}/`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
    }, timeoutMs, maxBytes);
  };
  return { userId: validated.userId, request };
}
