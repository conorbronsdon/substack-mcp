import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubstackClient } from "../api/client.js";
import { describeSyncFailure, toolFailure } from "../calendar-sync.js";
import { createServer as createMcpServer } from "../server.js";
import { AuthenticationError, mapHttpStatusToError } from "../utils/errors.js";

/** A loopback server that accepts drafts and answers the Notes endpoint as each test sets it (#221). */
type Reply = { status: number; type?: string; body: string; mitigated?: string; stall?: boolean };
type Seen = { method?: string; path?: string; headers: IncomingHttpHeaders };
const origin = "https://example.substack.com";
let server: Server, seen: Seen[], note: Reply;

beforeEach(async () => {
  seen = [];
  note = { status: 200, type: "application/json", body: JSON.stringify({ id: 9 }) };
  server = createServer((request, response) => {
    seen.push({ method: request.method, path: request.url, headers: request.headers });
    request.resume().on("end", () => {
      const reply: Reply = request.url === "/api/v1/comment/feed" ? note : { status: 200, type: "application/json", body: JSON.stringify({ id: 5 }) };
      response.writeHead(reply.status, { ...(reply.type ? { "content-type": reply.type } : {}), ...(reply.mitigated ? { "cf-mitigated": reply.mitigated } : {}) });
      if (reply.stall) response.write(reply.body); else response.end(reply.body);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const real = globalThis.fetch;
  // The client only accepts HTTPS origins, so route its requests to the loopback server and record the origin it chose.
  vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    headers.set("x-test-origin", url.origin);
    return real(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { ...init, headers });
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

const client = () => new SubstackClient(origin, "example-token", "1");
const body = { type: "doc", attrs: { schemaVersion: "v1" }, content: [] } as unknown as Parameters<SubstackClient["createNote"]>[0];
const refusal = async () => await client().createNote(body).catch(error => error) as AuthenticationError;

describe("refused Notes while drafts work (#221)", () => {
  it("sends a Note to the same host with the same headers as a draft, plus Origin", async () => {
    await client().createDraft("Example", undefined, "Body");
    await client().createNote(body);
    const posts = seen.filter(request => request.method === "POST");
    expect(posts.map(request => request.path)).toEqual(["/api/v1/drafts", "/api/v1/comment/feed"]);
    // Every received header, except the one that depends on body size.
    const all = ({ headers }: Seen) => ({ ...headers, "content-length": undefined });
    expect(posts[0].headers.origin).toBeUndefined();
    expect(all(posts[1])).toEqual({ ...all(posts[0]), origin });
  });

  it("sends the same Origin with a Note link attachment", async () => {
    await client().createNoteAttachment("https://example.com/post");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", path: "/api/v1/comment/attachment", headers: { origin } });
  });

  it("keeps the session cookie and referer on the Note", async () => {
    await client().createNote(body);
    expect(seen[0].headers).toMatchObject({ "x-test-origin": origin, cookie: "connect.sid=example-token; substack.sid=example-token;", referer: `${origin}/publish/home` });
  });

  it.each([
    { name: "a JSON 403", reply: { status: 403, type: "application/json; charset=utf-8", body: '{"error":"private-detail"}' }, reason: "forbidden" },
    { name: "an HTML 403", reply: { status: 403, type: "text/html; charset=UTF-8", body: "<html>private-detail</html>" }, reason: "forbidden_non_json" },
    { name: "a plain-text 403", reply: { status: 403, type: "text/plain", body: "error code: 1010 private-detail" }, reason: "forbidden_non_json" },
    { name: "a 403 without a content type", reply: { status: 403, body: "private-detail" }, reason: "forbidden_non_json" },
    { name: "HTML labelled as JSON", reply: { status: 403, type: "application/json", body: "<html>private-detail</html>" }, reason: "forbidden" },
    { name: "JSON labelled as text", reply: { status: 403, type: "text/plain", body: '{"error":"private-detail"}' }, reason: "forbidden_non_json" },
    { name: "a problem+json 403", reply: { status: 403, type: "Application/Problem+JSON; charset=utf-8", body: '{"title":"private-detail"}' }, reason: "forbidden" },
    { name: "a 403 with two suffixes", reply: { status: 403, type: "application/vnd.example+hal+json", body: '{"title":"private-detail"}' }, reason: "forbidden" },
    { name: "a +json sign-in request", reply: { status: 403, type: "application/problem+json", body: '{"type":"reauthentication_required","detail":"private-detail"}' }, reason: "reauthentication_required" },
    { name: "a JSONP 403", reply: { status: 403, type: "application/jsonp", body: "private-detail" }, reason: "forbidden_non_json" },
    { name: "a text 403 with a JSON parameter", reply: { status: 403, type: "text/plain; note=application/json", body: "private-detail" }, reason: "forbidden_non_json" },
    { name: "a JSON 401", reply: { status: 401, type: "application/json", body: '{"error":"private-detail"}' }, reason: "invalid_or_expired" },
    { name: "an HTML 401", reply: { status: 401, type: "text/html", body: "<html>private-detail</html>" }, reason: "invalid_or_expired" },
  ])("labels $name as $reason without repeating the body", async ({ reply, reason }) => {
    note = reply;
    const error = await refusal();
    expect(error).toBeInstanceOf(AuthenticationError);
    expect({ status: error.statusCode, reason: error.reason }).toEqual({ status: reply.status, reason });
    expect(error.message).not.toContain("private-detail");
    expect(error.message.includes("Session token is invalid or expired")).toBe(reason === "invalid_or_expired");
    expect(seen.length).toBe(1);
  });

  const html = "text/html; charset=UTF-8";
  it.each([
    { name: "a challenge header", reply: { status: 403, type: html, mitigated: "challenge", body: "<html>private-detail</html>" }, signal: "cloudflare_challenge" },
    { name: "a plain-text code", reply: { status: 403, type: "text/plain", body: "error code: 1010" }, signal: "cloudflare_1010" },
    { name: "a code in a block page", reply: { status: 403, type: html, body: `<html>${"x".repeat(5000)}<span class="cf-error-code">1020</span>private-detail` }, signal: "cloudflare_1020" },
    { name: "a page with no marker", reply: { status: 403, type: html, body: "<html>private-detail 1010</html>" }, signal: "none_detected" },
    { name: "a page over the read limit", reply: { status: 403, type: html, body: "x".repeat(70_000) + "error code: 1010" }, signal: "none_detected" },
    { name: "an unknown header value", reply: { status: 403, type: html, mitigated: "private-detail", body: "" }, signal: "none_detected" },
    { name: "a JSON 403", reply: { status: 403, type: "application/json", body: '{"error":"error code: 1010"}' }, signal: undefined },
  ])("reports $name as edge signal $signal", async ({ reply, signal }) => {
    note = reply;
    const error = await refusal();
    expect(error.edgeSignal).toBe(signal);
    expect(JSON.stringify(error) + error.message).not.toContain("private-detail");
    expect(seen.length).toBe(1);
  });

  it("does not wait on a stalled block page", async () => {
    note = { status: 403, type: html, body: "error code: 10", stall: true };
    const started = performance.now();
    expect((await refusal()).edgeSignal).toBe("none_detected");
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("keeps a known refusal when the request deadline passes while its page stalls", async () => {
    note = { status: 403, type: html, body: "<html>", stall: true };
    const error = await new SubstackClient(origin, "example-token", "1", undefined, 700).createNote(body).catch(error => error) as AuthenticationError;
    expect(error).toBeInstanceOf(AuthenticationError);
    expect({ status: error.statusCode, reason: error.reason, signal: error.edgeSignal }).toEqual({ status: 403, reason: "forbidden_non_json", signal: "none_detected" });
  });

  it("does not give session advice for a read that sent no session", async () => {
    vi.stubGlobal("fetch", async () => new Response("private-detail", { status: 401 }));
    const mcp = createMcpServer([{ key: "example", label: "Example", client: client() }]);
    const caller = new Client({ name: "example-anonymous-test", version: "1" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([caller.connect(near), mcp.connect(far)]);
    try {
      const result = await caller.callTool({ name: "get_user_profile", arguments: { handle: "example" } });
      const text = (result.content as Array<{ text: string }>)[0].text;
      expect(JSON.parse(text)).toMatchObject({ status: 401, auth_reason: "invalid_or_expired" });
      expect(text).toContain("sends no session");
      expect(text).not.toMatch(/fresh token|private-detail/);
    } finally { await caller.close(); await mcp.close(); }
  });

  it("reports the refusal reason through the create_note tool", async () => {
    note = { status: 403, type: "text/html", mitigated: "challenge", body: "<html>private-detail</html>" };
    const mcp = createMcpServer([{ key: "example", label: "Example", client: client() }]);
    const caller = new Client({ name: "example-forbidden-test", version: "1" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([caller.connect(near), mcp.connect(far)]);
    try {
      const result = await caller.callTool({ name: "create_note", arguments: { body: "Example" } });
      expect(result.isError).toBe(true);
      const text = (result.content as Array<{ text: string }>)[0].text;
      expect(JSON.parse(text)).toMatchObject({ code: "upstream_error", status: 403, auth_reason: "forbidden_non_json", edge_signal: "cloudflare_challenge" });
      expect(text).not.toContain("private-detail");
      // A refusal is a definite answer, so it must not send the caller to look for a Note that was never made.
      expect(text).toContain("refused and not applied");
      expect(text).toContain("the session is probably fine");
      expect(text).not.toContain("may have occurred");
      expect(text).not.toContain("example.substack.com");
    } finally { await caller.close(); await mcp.close(); }
  });

  it("defaults a 403 with no response headers to forbidden", () => {
    expect((mapHttpStatusToError(403, "Forbidden", "/api") as AuthenticationError).reason).toBe("forbidden");
    expect(new AuthenticationError("/api", 403).reason).toBe("forbidden");
    expect(new AuthenticationError("/api").reason).toBe("invalid_or_expired");
  });

  it.each(["forbidden", "forbidden_non_json"])("gives calendar sync a specific hint for %s", reason => {
    const content = [{ type: "text", text: JSON.stringify({ code: "upstream_error", status: 403, auth_reason: reason }) }];
    const failure = describeSyncFailure(toolFailure("get_subscriber", content));
    expect(failure.reason).toBe(`substack_${reason}`);
    expect(failure.line).toContain("if other signed-in calls fail too");
  });
});
