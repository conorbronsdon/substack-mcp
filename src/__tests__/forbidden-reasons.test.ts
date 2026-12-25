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
type Reply = { status: number; type?: string; body: string };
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
      response.writeHead(reply.status, reply.type ? { "content-type": reply.type } : {});
      response.end(reply.body);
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
  it("sends a Note and a draft with the same origin and request headers", async () => {
    await client().createDraft("Example", undefined, "Body");
    await client().createNote(body);
    const posts = seen.filter(request => request.method === "POST");
    expect(posts.map(request => request.path)).toEqual(["/api/v1/drafts", "/api/v1/comment/feed"]);
    // Every received header, except the one that depends on body size.
    const all = ({ headers }: Seen) => ({ ...headers, "content-length": undefined });
    expect(all(posts[1])).toEqual(all(posts[0]));
    expect(posts[1].headers).toMatchObject({ "x-test-origin": origin, cookie: "connect.sid=example-token; substack.sid=example-token;", referer: `${origin}/publish/home` });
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

  it("reports the refusal reason through the create_note tool", async () => {
    note = { status: 403, type: "text/html", body: "<html>private-detail</html>" };
    const mcp = createMcpServer([{ key: "example", label: "Example", client: client() }]);
    const caller = new Client({ name: "example-forbidden-test", version: "1" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([caller.connect(near), mcp.connect(far)]);
    try {
      const result = await caller.callTool({ name: "create_note", arguments: { body: "Example" } });
      expect(result.isError).toBe(true);
      const text = (result.content as Array<{ text: string }>)[0].text;
      expect(JSON.parse(text)).toMatchObject({ code: "upstream_error", status: 403, auth_reason: "forbidden_non_json" });
      expect(text).not.toContain("private-detail");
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
