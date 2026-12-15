import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { takeBlockedFetches } from "./setup/offline-fetch.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("refuses an unstubbed live request and records it so a swallowed rejection still fails", async () => {
  await expect(fetch("https://example.com/api/v1/posts")).rejects.toThrow(/Offline test guard refused a live request to https:\/\/example\.com/);
  await expect(fetch(new Request("https://example.substack.com/feed"))).rejects.toBeInstanceOf(TypeError);
  // Drained here only so this test passes; anywhere else the suite-level afterEach fails the test.
  expect(takeBlockedFetches()).toEqual(["https://example.com", "https://example.substack.com"]);
});

it("restores the guard, not the network, after a stub is removed", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("stubbed")));
  expect(await (await fetch("https://example.com")).text()).toBe("stubbed");
  vi.unstubAllGlobals();
  await expect(fetch("https://example.com")).rejects.toThrow(/Offline test guard/);
  expect(takeBlockedFetches()).toEqual(["https://example.com"]);
});

it("still reaches a loopback server started by the test", async () => {
  const server = createServer((_req, res) => res.end("local"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("local");
    expect(takeBlockedFetches()).toEqual([]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
