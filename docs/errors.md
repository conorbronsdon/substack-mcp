# Typed errors

API failures are mapped to a typed error hierarchy (`SubstackAPIError` base, with `AuthenticationError`, `RateLimitError`, `ValidationError`, `NotFoundError`, and `ServerError` subclasses keyed off HTTP status) in `src/utils/errors.ts`. Every tool call still surfaces the same error response shape on failure — the typed hierarchy just makes the message specific to what went wrong instead of a single generic "Substack API error" string.

| Class | Status | Triggered by |
|---|---|---|
| `AuthenticationError` | 401/403 | A rejected session or a refused request; `auth_reason` says which (see [Authentication reasons](#authentication-reasons)) |
| `RateLimitError` | 429 | Too many requests against the Substack API in a short window |
| `ValidationError` | 400 | Malformed or invalid arguments passed to a tool (e.g. a missing required field) |
| `NotFoundError` | 404 | The referenced draft, post, or note doesn't exist |
| `ServerError` | 5xx | Failure on Substack's side |
| `TimeoutError` | 408 (synthetic) | The request hit the client's own deadline — no response arrived, so there is no real status to report (see [Request timeout](../README.md#request-timeout)) |
| `SubstackAPIError` | any other status | Fallback for unmapped status codes |

## Authentication reasons

Tool errors for a 401 or 403 carry an `auth_reason`. These labels are this server's own, not Substack's wording. The two `forbidden` labels go by the declared `Content-Type`, not by checking the body. The response body is never repeated.

A 401 or 403 is a definite answer: the refused request was not applied, and an error with `auth_reason` says so. When a tool makes several requests, an earlier one may have succeeded; `create_note_with_link` can leave an unused link attachment, for example.

Some tools report a refused write as a result with its own status, without `auth_reason`: `update_draft` explains the refusal in `message`, `add_free_subscriber` and `update_draft_tags` return `retryable`, and the experimental `create_post_comment` and `restack` stay `write_unverified` on purpose (see [community writes](community-writes.md#outcomes-readback-and-retries)).

Public reads such as `get_user_profile` send no session. If one is refused, signing in again will not help.

| `auth_reason` | Response | What to do |
|---|---|---|
| `invalid_or_expired` | Any 401 | Sign in again with `substack-mcp login`, or copy a fresh cookie |
| `reauthentication_required` | A 403 whose JSON says a recent sign-in is needed | Run `substack-mcp login --subscriber-access` |
| `forbidden` | Any other 403 with a JSON content type | Check whether other signed-in calls work (below) |
| `forbidden_non_json` | A 403 with any other content type, or none. Often a proxy such as Cloudflare blocking the request, including `error code: 1010` | Check whether other signed-in calls work (below), then see [Custom domains & Cloudflare](../README.md#custom-domains--cloudflare) |

A 403 does not say why the request was refused. Run `substack-mcp doctor --check-auth` or list your drafts with the same session:

- If those fail too, the session may have expired, or it may belong to a different host. A custom domain answers 403 to a `substack.com` session.
- If they work, the session is probably fine and Substack or a proxy refused that one action. A new token is unlikely to help. When reporting it, include `auth_reason` and the tool name, never the cookie.

### Edge signals

`forbidden_non_json` errors also carry `edge_signal`, which says whether the response was recognizably a Cloudflare block:

| `edge_signal` | Meaning |
|---|---|
| `cloudflare_challenge` | The response had [`cf-mitigated: challenge`](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/): Cloudflare wanted a browser check, which this server cannot complete |
| `cloudflare_1010`, `cloudflare_1020`, … | The body carried that [Cloudflare error code](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/). 1010 is a block on the browser signature, 1006 on the IP address, 1009 on the country or region |
| `none_detected` | Neither was found in what was read: at most 64 KB and two seconds of the response. The refusal may come from Substack itself or from a block page this server does not recognize |

Only the signal is returned, never the page. Include it when you report a refused request.

Up to and including 1.7.0, every 403 except `reauthentication_required` was reported as `invalid_or_expired`.

Substack error response bodies are inconsistent — sometimes JSON (`{"error": "..."}` or `{"errors": [...]}`), sometimes plain text, and sometimes a large Cloudflare HTML block page. `extractErrorDetail` handles all three: it tries `JSON.parse` first, falls back to the raw text (trimmed and capped at ~500 characters so a multi-KB HTML page doesn't become the whole error message), and only uses a generic fallback string if the body is empty.
