/**
 * Suite-level offline guard (vitest setupFiles). Any `fetch` that a test has not stubbed and that
 * targets a non-loopback host is refused and fails the test, even if the code under test swallows
 * the rejection. Tests still stub fetch with vi.stubGlobal or vi.spyOn as before; restoring those
 * stubs restores this guard, not the real network. Loopback servers started by a test remain reachable.
 */
import { afterEach } from "vitest";

const marker = Symbol.for("substack-mcp.offline-fetch");
type Guarded = typeof fetch & { [marker]?: { real: typeof fetch; blocked: string[] } };

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
function target(input: Parameters<typeof fetch>[0]) {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return { allowed: ["data:", "blob:"].includes(url.protocol) || loopback.has(url.hostname), origin: url.origin };
  } catch {
    return { allowed: false, origin: "an unparseable URL" };
  }
}

const current = globalThis.fetch as Guarded;
const state = current[marker] ?? { real: current, blocked: [] };
if (!current[marker]) {
  const guard = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { allowed, origin } = target(input);
    if (allowed) return state.real(input, init);
    state.blocked.push(origin);
    return Promise.reject(new TypeError(`Offline test guard refused a live request to ${origin}. Stub fetch in this test.`));
  }) as Guarded;
  guard[marker] = state;
  globalThis.fetch = guard;
}

/** Drain refused requests. Only the guard's own test should call this. */
export function takeBlockedFetches(): string[] {
  return state.blocked.splice(0);
}

afterEach(() => {
  const blocked = takeBlockedFetches();
  if (blocked.length) {
    throw new Error(`Offline test guard refused ${blocked.length} live request(s) to ${[...new Set(blocked)].join(", ")}. Stub fetch in this test.`);
  }
});
