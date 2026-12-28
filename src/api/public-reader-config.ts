import { DEFAULT_BROWSER_USER_AGENT } from "./browser-user-agent.js";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "./client.js";
import { PublicReader, publicReadOrigin } from "./public-reader.js";

export function extraPublicReadOrigins(): string[] {
  return (process.env.SUBSTACK_PUBLIC_READ_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean).map(value => {
    const origin = publicReadOrigin(value);
    if (origin) return origin;
    const match = value.match(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)?([^/?#]*)/);
    const entry = `${match?.[1] ?? ""}${(match?.[2] ?? value).split("@").at(-1) ?? ""}`
      .replace(/[\x00-\x1f\x7f-\x9f"\\]/g, "?").slice(0, 200);
    throw new Error(`Invalid SUBSTACK_PUBLIC_READ_ORIGINS entry "${entry}": use an HTTPS origin without a path, query, credentials or custom port.`);
  });
}

/** The credential-free reader for the configured publications plus SUBSTACK_PUBLIC_READ_ORIGINS. */
export function configuredPublicReader(publicationOrigins: string[]): PublicReader {
  const timeout = Number(process.env.SUBSTACK_REQUEST_TIMEOUT_MS);
  return new PublicReader({ allowedOrigins: [...publicationOrigins, ...extraPublicReadOrigins()],
    userAgent: process.env.SUBSTACK_USER_AGENT || DEFAULT_BROWSER_USER_AGENT,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_REQUEST_TIMEOUT_MS });
}
