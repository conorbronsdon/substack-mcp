export type ResponseBodyIssue = "response_too_large" | "timeout" | "request_cancelled" | "body_read_failed";
export class SubstackAPIError extends Error {
  responseBodyIssue?: ResponseBodyIssue;
  constructor(
    public statusCode: number,
    message: string,
    public endpoint: string,
    public retryAfter?: string,
    public statusSource: "http" | "client" = "http",
  ) {
    super(`Substack API error (${statusCode}) at ${endpoint}: ${message}`);
    this.name = "SubstackAPIError";
  }
}

/**
 * These are this server's labels, not Substack's wording. Only a 401 says the session itself was rejected.
 * A 403 is a refusal whose cause Substack does not state in a form we rely on, so it is split only by what
 * the declared content type: `forbidden` (JSON) or `forbidden_non_json` (any other or none, often an edge block).
 * The body itself is not checked, so a mislabelled response gets the label of its header.
 */
export type AuthenticationReason = "invalid_or_expired" | "reauthentication_required" | "forbidden" | "forbidden_non_json";
const SESSION_CHECK = "If other signed-in calls also fail, the session may be expired or belong to a different host: get a fresh connect.sid from the publication's own domain (or substack.sid for *.substack.com). If they work, the session is probably fine and this action was refused.";
const AUTHENTICATION_MESSAGES: Record<AuthenticationReason, string> = {
  invalid_or_expired: "Session token is invalid or expired. Get a fresh token from browser DevTools > Application > Cookies > connect.sid (or substack.sid on substack.com)",
  reauthentication_required: "Substack requires a recent sign-in for this action (reauthentication_required). The session still works for other reads; run substack-mcp login --subscriber-access and enter the code Substack sends.",
  forbidden: `Substack refused this request (forbidden). ${SESSION_CHECK}`,
  forbidden_non_json: `This request was refused with a response not labelled as JSON (forbidden_non_json), which often means a proxy such as Cloudflare blocked it before Substack handled it. ${SESSION_CHECK}`,
};
const ANONYMOUS_REFUSAL = "This public read sends no session, so signing in again will not help. The content may not be public, or Substack or a proxy in front of it blocked the request.";
/** What marked a non-JSON 403 as an edge block. `none_detected` means nothing matched in what was read, which can be part of the body. */
export type EdgeSignal = "cloudflare_challenge" | `cloudflare_${number}` | "none_detected";
export class AuthenticationError extends SubstackAPIError {
  /** Set only for `forbidden_non_json`. */
  edgeSignal?: EdgeSignal;
  /** Set when the request carried no session, so session advice would be wrong. */
  anonymous?: boolean;
  constructor(endpoint: string, status = 401, public reason: AuthenticationReason = status === 403 ? "forbidden" : "invalid_or_expired") {
    super(status, AUTHENTICATION_MESSAGES[reason], endpoint);
    this.name = "AuthenticationError";
  }
  /** Static advice for this reason: no endpoint and no upstream text, so it is safe in a tool result. */
  get guidance(): string { return this.anonymous ? ANONYMOUS_REFUSAL : AUTHENTICATION_MESSAGES[this.reason]; }
}

/** Validate these labels when they come back through a tool result, so nothing else is ever printed. */
export function refusalLabels(auth_reason: unknown, edge_signal: unknown): { auth_reason?: AuthenticationReason; edge_signal?: EdgeSignal } {
  return {
    ...(typeof auth_reason === "string" && Object.hasOwn(AUTHENTICATION_MESSAGES, auth_reason) ? { auth_reason: auth_reason as AuthenticationReason } : {}),
    ...(typeof edge_signal === "string" && /^(?:none_detected|cloudflare_(?:challenge|1\d{3}))$/.test(edge_signal) ? { edge_signal: edge_signal as EdgeSignal } : {}),
  };
}

/** Finds Cloudflare's 1xxx code in a block page. Returns only the four digits, never page text. */
export function cloudflareErrorCode(body: string): EdgeSignal | undefined {
  const code = /\berror code:\s*(1\d{3})\b/i.exec(body)?.[1] ?? /class="cf-error-code"[^>]*>\s*(1\d{3})\s*</i.exec(body)?.[1];
  return code ? `cloudflare_${Number(code)}` : undefined;
}

/** Substack's 403 for sensitive admin reads (for example subscriber-stats) on a session it does not treat as recent:
 * {"error":"For your security, please sign out and sign back in to do this.","type":"reauthentication_required"} */
export function isReauthenticationDetail(detail: string): boolean {
  return /reauthentication_required|sign out and sign back in/i.test(detail);
}

/** HTTP 429 — too many requests against the Substack API. */
export class RateLimitError extends SubstackAPIError {
  constructor(endpoint: string, detail: string, retryAfter?: string) {
    super(429, "Rate limited by Substack: " + detail + ". Slow down requests and try again shortly." + (retryAfter ? ` Retry-After: ${retryAfter}.` : ""), endpoint, retryAfter);
    this.name = "RateLimitError";
  }
}

/** HTTP 400 — malformed or invalid request parameters. */
export class ValidationError extends SubstackAPIError {
  constructor(endpoint: string, detail: string) {
    super(400, "Validation error: " + detail + ". Check the arguments passed to this tool.", endpoint);
    this.name = "ValidationError";
  }
}

/** HTTP 404 — the requested draft, post, or note does not exist. */
export class NotFoundError extends SubstackAPIError {
  constructor(endpoint: string, detail: string) {
    super(404, "Not found: " + detail + ". The draft, post, or note may not exist or may have been deleted.", endpoint);
    this.name = "NotFoundError";
  }
}

/** HTTP 5xx — failure on Substack's side. */
export class ServerError extends SubstackAPIError {
  constructor(endpoint: string, detail: string, status = 500, retryAfter?: string) {
    super(status, "Server error: " + detail + ". Substack may be having issues — try again later." + (retryAfter ? ` Retry-After: ${retryAfter}.` : ""), endpoint, retryAfter);
    this.name = "ServerError";
  }
}

/**
 * The client's deadline fired before the full response was received.
 *
 * There is no real status here — 408 is synthetic,
 * chosen only so this fits the `SubstackAPIError` shape every tool handler
 * already renders. Without it, an aborted fetch surfaces as a bare
 * `DOMException: The operation was aborted due to timeout`, which says nothing
 * about which request died or how to fix it.
 */
export class TimeoutError extends SubstackAPIError {
  constructor(endpoint: string, timeoutMs: number) {
    super(
      408,
      `Request timed out after ${timeoutMs}ms before the full response was received. The host may be unreachable, ` +
        "or behind a proxy that drops packets instead of refusing the connection. " +
        "Set SUBSTACK_REQUEST_TIMEOUT_MS to raise the limit if the publication is just slow.",
      endpoint,
      undefined,
      "client",
    );
    this.name = "TimeoutError";
  }
}

/**
 * True when a rejected `fetch` was aborted rather than failing on its own.
 *
 * Shape varies by runtime: `AbortSignal.timeout()` rejects with a DOMException
 * named `TimeoutError`, older undici builds substitute a generic `AbortError`
 * instead of propagating the signal's reason, and some wrap the abort in a
 * `TypeError` with the real reason on `.cause`. All three mean the same thing,
 * so all three are matched.
 */
export function isAbortError(err: unknown): boolean {
  const isAbortNamed = (e: unknown): boolean => {
    const name = (e as { name?: unknown } | null | undefined)?.name;
    return name === "TimeoutError" || name === "AbortError";
  };
  return (
    isAbortNamed(err) ||
    isAbortNamed((err as { cause?: unknown } | null | undefined)?.cause)
  );
}

/**
 * Maps an HTTP status code + error detail string to the appropriate typed
 * error. 401/403 route to AuthenticationError with `detail` intentionally
 * discarded: AuthenticationError carries static guidance per reason, so no
 * upstream text reaches the message. The request layer classifies 403s from
 * response headers itself; here a 403 without that context is `forbidden`.
 * Falls back to the base
 * `SubstackAPIError` for status codes outside the mapped classes.
 */
export function mapHttpStatusToError(status: number, detail: string, endpoint: string, retryAfter?: string, bodyIssue?: ResponseBodyIssue): SubstackAPIError {
  let error: SubstackAPIError;
  if (status === 403 && isReauthenticationDetail(detail)) error = new AuthenticationError(endpoint, status, "reauthentication_required");
  else if (status === 401 || status === 403) error = new AuthenticationError(endpoint, status);
  else if (status === 429) error = new RateLimitError(endpoint, detail, retryAfter);
  else if (status === 400) error = new ValidationError(endpoint, detail);
  else if (status === 404) error = new NotFoundError(endpoint, detail);
  else if (status >= 500) error = new ServerError(endpoint, detail, status, retryAfter);
  else error = new SubstackAPIError(status, detail, endpoint);
  error.retryAfter = retryAfter;
  error.responseBodyIssue = bodyIssue;
  return error;
}

/**
 * Pulls a human-readable detail string out of a Substack error response
 * body. Substack error bodies are inconsistent: some are JSON objects
 * (`{"error": "..."}` or `{"errors": [...]}`), some are plain text, and
 * some — notably a Cloudflare block page on custom domains, see README's
 * "403 error code: 1010" section — are large HTML documents. This function
 * tries JSON first, then falls back to the raw text (trimmed and capped so
 * a multi-KB Cloudflare HTML blob doesn't become the entire error message).
 */
export function extractErrorDetail(responseData: string, fallback: string, redact = (value: string) => value): string {
  const MAX_LENGTH = 500;
  const cap = (value: string) => { const safe = redact(value); return safe.length > MAX_LENGTH ? safe.slice(0, MAX_LENGTH) + "..." : safe; };

  try {
    const parsed = JSON.parse(responseData);
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.error === "string" && parsed.error.length > 0) {
        return cap(parsed.error);
      }
      if (typeof parsed.message === "string" && parsed.message.length > 0) {
        return cap(parsed.message);
      }
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        return cap(parsed.errors
          .map((e: unknown) => (typeof e === "string" ? e : JSON.stringify(e)))
          .join("; "));
      }
    }
  } catch {
    // Not JSON — fall through to raw-text handling below.
  }

  const trimmed = responseData.trim();
  if (trimmed.length > 0) {
    return cap(trimmed);
  }

  return cap(fallback);
}

export type ResponseErrorCode = "response_too_large" | "unexpected_html" | "malformed_json" | "redirect_rejected" | "request_cancelled";
export class ResponseError extends SubstackAPIError {
  constructor(endpoint: string, public code: ResponseErrorCode) {
    const messages: Record<ResponseErrorCode, string> = {
      response_too_large: "Response exceeds the byte limit; no partial result was returned.",
      unexpected_html: "Expected JSON but received HTML, possibly a sign-in or blocking page.",
      malformed_json: "Response is not valid JSON; no result can be verified.",
      redirect_rejected: "Redirect rejected by the request policy. Configure the publication origin that serves the requested endpoint directly.",
      request_cancelled: "Request cancelled before completion.",
    };
    super(502, messages[code], endpoint, undefined, "client");
    this.name = "ResponseError";
  }
}
