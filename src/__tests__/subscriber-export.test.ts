import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSubscriberExport } from "../subscriber-export-cli.js";
import { csvCell, SUBSCRIBER_EXPORT_FLAG, type ExportDeps } from "../api/subscriber-export.js";
import { exportToFile } from "../subscriber-export-run.js";
import { SubstackClient } from "../api/client.js";
import type { PublicationCredentials } from "../auth/resolve-publications.js";
import recorded from "./fixtures/subscriber-export-pages.json" with { type: "json" };

type Page = { count: number; subscribers: Record<string, unknown>[] };
const pages = recorded.pages as Record<string, Page>;
const all = Object.values(pages).flatMap(page => page.subscribers);
const emails = Object.values(pages).flatMap(page => page.subscribers.map(row => String(row.user_email_address)));
const credentials: PublicationCredentials = { key: "example", label: "Example", publicationUrl: "https://example.substack.com", userId: "1", sessionToken: "example-session-token", source: "env", missing: [] };
const enabled = { [SUBSCRIBER_EXPORT_FLAG]: "1" };
const directories: string[] = [];
const scratch = async () => { const path = await mkdtemp(join(tmpdir(), "substack-subscriber-export-test-")); directories.push(path); return path; };
const io = () => ({ out: vi.fn(), error: vi.fn() });
const printed = (output: ReturnType<typeof io>) => [...output.out.mock.calls, ...output.error.mock.calls].map(call => String(call[0])).join("\n");
const clock = (step = 0) => { let t = Date.parse("2026-10-14T00:00:00Z"); return () => (t += step); };
const deps = (overrides: Partial<ExportDeps> = {}): ExportDeps & { sleep: ReturnType<typeof vi.fn> } =>
  ({ sleep: vi.fn(async () => {}), now: clock(), pageSize: recorded.page_size, ...overrides }) as never;

/** Replays the recorded rows as one ordered list sliced by request offset and limit; `override` can replace any call by index or change `list`. */
function replay(override: (call: number, offset: number, list: Record<string, unknown>[]) => Response | undefined = () => undefined, list = [...all]) {
  let call = 0;
  const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const { offset, limit } = JSON.parse(String(init!.body)) as { offset: number; limit: number };
    return override(call++, offset, list) ?? Response.json({ count: list.length, subscribers: list.slice(offset, offset + limit) });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const run = (args: string[], output = io(), env: NodeJS.ProcessEnv = enabled, d = deps()) => runSubscriberExport(args, () => [credentials], output, env, d);
const base = (path: string) => ["--output", path, "--purpose", "Migrate the free list to a self-hosted list", "--confirm-subscriber-pii"];

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

describe("subscriber export gate", () => {
  it("refuses to run without the experimental flag and makes no request", async () => {
    const fetch = replay(), output = io(), dir = await scratch();
    for (const env of [{}, { [SUBSCRIBER_EXPORT_FLAG]: "true" }, { [SUBSCRIBER_EXPORT_FLAG]: "0" }]) {
      expect(await run(base(join(dir, "out.csv")), output, env)).toBe(2);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({ ok: false, code: "export_disabled", file_written: false });
    expect(await readdir(dir)).toEqual([]);
  });
  it.each([
    ["no consent flag", (p: string) => ["--output", p, "--purpose", "x"]],
    ["no purpose", (p: string) => ["--output", p, "--confirm-subscriber-pii"]],
    ["blank purpose", (p: string) => ["--output", p, "--purpose", "   ", "--confirm-subscriber-pii"]],
    ["no output", () => ["--purpose", "x", "--confirm-subscriber-pii"]],
    ["stdout output", () => ["--output", "-", "--purpose", "x", "--confirm-subscriber-pii"]],
    ["unknown include", (p: string) => [...base(p), "--include", "names"]],
    ["unknown option", (p: string) => [...base(p), "--segment", "x"]],
    ["row cap above hard limit", (p: string) => [...base(p), "--max-rows", "100001"]],
    ["both --columns and --include", (p: string) => [...base(p), "--columns", "user_email_address", "--include", "flags"]],
    ["an unknown column", (p: string) => [...base(p), "--columns", "user_email_address,favorite_color"]],
    ["a duplicate column", (p: string) => [...base(p), "--columns", "user_email_address,user_email_address"]],
    ["an activity rating above 5", (p: string) => [...base(p), "--activity-min", "6"]],
    ["an inverted activity range", (p: string) => [...base(p), "--activity-min", "4", "--activity-max", "2"]],
    ["an impossible date", (p: string) => [...base(p), "--created-before", "2026-02-30"]],
    ["an inverted date range", (p: string) => [...base(p), "--created-on-or-after", "2026-06-01", "--created-before", "2026-01-01"]],
    ["a blank search", (p: string) => [...base(p), "--search", "   "]],
  ])("rejects %s before any request", async (_name, args) => {
    const fetch = replay(), output = io(), dir = await scratch();
    expect(await run(args(join(dir, "out.csv")), output)).toBe(2);
    expect(JSON.parse(output.error.mock.calls[0][0]).code).toBe("invalid_arguments");
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["a UNC share", "\\\\host\\share\\out.csv"],
    ["an extended UNC path", "\\\\?\\UNC\\host\\share\\out.csv"],
    ["a device path", "\\\\.\\pipe\\out"],
    ["a slash-form share", "//host/share/out.csv"],
    ["a mixed-separator share", "\\/host/share/out.csv"],
  ])("refuses %s as the output before any request", async (_name, path) => {
    const fetch = replay(), output = io();
    expect(await run(base(path), output)).toBe(2);
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({ ok: false, code: "network_output", file_written: false });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("refuses an existing output file without --force before reading subscribers", async () => {
    const fetch = replay(), output = io(), dir = await scratch(), path = join(dir, "out.csv");
    await writeFile(path, "keep", "utf8");
    expect(await run(base(path), output)).toBe(2);
    expect(JSON.parse(output.error.mock.calls[0][0]).code).toBe("output_unavailable");
    expect(fetch).not.toHaveBeenCalled(); expect(await readFile(path, "utf8")).toBe("keep");
  });
});

describe("subscriber export", () => {
  it("pages oldest-first with a one-row overlap and writes only the default projection", async () => {
    const fetch = replay(), output = io(), dir = await scratch(), path = join(dir, "out.csv"), d = deps();
    expect(await run(base(path), output, enabled, d)).toBe(0);
    const bodies = fetch.mock.calls.map(call => JSON.parse(String(call[1]!.body)));
    expect(bodies.map(body => body.offset)).toEqual([0, 2, 4]);
    for (const body of bodies) expect(body).toMatchObject({ limit: 3, filters: { order_by: "subscription_created_at" } });
    expect(fetch.mock.calls.every(call => new URL(String(call[0])).pathname === "/api/v1/subscriber-stats" && call[1]!.method === "POST")).toBe(true);
    expect(d.sleep.mock.calls).toEqual([[1000], [1000]]);
    const csv = await readFile(path, "utf8"), lines = csv.trimEnd().split("\r\n");
    expect(lines[0]).toBe("user_email_address,subscription_id,subscription_interval");
    expect(lines).toHaveLength(8);
    expect(lines[1]).toBe("example-ada@example.org,1001,free");
    expect(lines[3]).toBe("'+example-formula@example.org,1003,free");
    expect(csv).not.toMatch(/Private Name|private\.jpg|900\d|activity|revenue/);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["out.csv"]);
    const summary = JSON.parse(output.out.mock.calls[0][0]);
    expect(summary).toMatchObject({ ok: true, publication: "example", rows: 7, total_matching: 7, completeness: "best_effort", pages: 3, retries: 0, file: path, purpose: "Migrate the free list to a self-hosted list" });
    for (const email of emails) expect(printed(output)).not.toContain(email);
  });
  it("adds requested field groups and forwards the type filter", async () => {
    const fetch = replay(), dir = await scratch(), path = join(dir, "out.csv");
    expect(await run([...base(path), "--include", "flags,revenue,created_at,activity_rating", "--types", "free,paid"])).toBe(0);
    expect(JSON.parse(String(fetch.mock.calls[0][1]!.body)).filters.subscription_type_in).toEqual(["free", "paid"]);
    const lines = (await readFile(path, "utf8")).trimEnd().split("\r\n");
    expect(lines[0]).toBe("user_email_address,subscription_id,subscription_interval,activity_rating,created_at,revenue,is_comp,is_founding,is_gift,is_free_trial");
    expect(lines[6]).toBe("example-eve@example.org,1006,month,5,2026-06-15T12:00:00.123456789+00:00,800,false,false,true,false");
  });
  it("honors a bounded Retry-After on 429 and then completes", async () => {
    replay(call => call === 1 ? new Response("slow down", { status: 429, headers: { "retry-after": "7" } }) : undefined);
    const output = io(), dir = await scratch(), d = deps();
    expect(await run(base(join(dir, "out.csv")), output, enabled, d)).toBe(0);
    expect(d.sleep.mock.calls).toEqual([[1000], [7000], [1000]]);
    expect(JSON.parse(output.out.mock.calls[0][0])).toMatchObject({ rows: 7, retries: 1 });
  });
  it.each([
    ["exhausted retries", () => new Response("", { status: 429 }), "rate_limited"],
    ["an oversized Retry-After", () => new Response("", { status: 429, headers: { "retry-after": "3600" } }), "rate_limited"],
    ["persistent server errors", () => new Response("{\"error\":\"example-ada@example.org failed\"}", { status: 503 }), "upstream_unavailable"],
    ["an expired session", () => new Response("", { status: 401 }), "authentication"],
    ["a malformed page", () => Response.json({ count: 7, subscribers: [{ user_email_address: "example-ada@example.org" }] }), "invalid_subscriber_response"],
  ])("fails closed on %s without writing or printing subscriber data", async (_name, response, code) => {
    replay(call => call >= 1 ? response() : undefined);
    const output = io(), dir = await scratch(), d = deps();
    expect(await run(base(join(dir, "out.csv")), output, enabled, d)).toBe(1);
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({ ok: false, code, pages_read: 1, file_written: false });
    expect(await readdir(dir)).toEqual([]);
    expect(d.sleep.mock.calls.length).toBeLessThanOrEqual(4);
    for (const email of emails) expect(printed(output)).not.toContain(email);
  });
  it("does not retry authentication failures", async () => {
    const fetch = replay(() => new Response("", { status: 403 }));
    expect(await run(base(join(await scratch(), "out.csv")))).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("refuses to truncate when more rows match than --max-rows", async () => {
    const fetch = replay(), output = io(), dir = await scratch();
    expect(await run([...base(join(dir, "out.csv")), "--max-rows", "5"], output)).toBe(1);
    expect(JSON.parse(output.error.mock.calls[0][0]).code).toBe("row_limit_exceeded");
    expect(fetch).toHaveBeenCalledTimes(1); expect(await readdir(dir)).toEqual([]);
  });
  it.each([
    ["count drift on a middle page", (call: number, offset: number) => call === 1 ? Response.json({ count: 8, subscribers: all.slice(offset, offset + 3) }) : undefined],
    ["rows shifting back past the overlap anchor", (call: number) => call === 1 ? Response.json({ count: 7, subscribers: all.slice(3, 6) }) : undefined],
    ["a removal before the cursor offset by an append", (call: number, _offset: number, list: Record<string, unknown>[]) => {
      // Read 1001-1003, then 1001 unsubscribes and 1008 signs up: the count stays 7 and plain offsets would skip 1004.
      if (call === 1) list.shift(), list.push({ ...all[6], subscription_id: 1008, user_email_address: "example-late@example.org" });
      return undefined;
    }],
  ])("treats %s as an inconsistent snapshot and writes nothing", async (_name, override) => {
    replay(override);
    const output = io(), dir = await scratch();
    expect(await run(base(join(dir, "out.csv")), output)).toBe(1);
    expect(JSON.parse(output.error.mock.calls[0][0]).code).toBe("inconsistent_snapshot");
    expect(await readdir(dir)).toEqual([]);
  });
  it("aborts a request that outlives the remaining time budget", async () => {
    const fetch = replay(call => call === 1 ? new Promise<Response>(() => {}) as never : undefined);
    const output = io(), dir = await scratch(), t = Date.parse("2026-10-14T00:00:00Z");
    let paused = false;
    // After the pause between pages only 50 ms of the one-minute budget is left, and the second request never answers.
    const now = () => (paused ? t + 60_000 - 50 : t);
    const sleep = vi.fn(async () => { paused = true; });
    expect(await run([...base(join(dir, "out.csv")), "--max-minutes", "1"], output, enabled, deps({ now, sleep }))).toBe(1);
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({ code: "deadline_exceeded", pages_read: 1, file_written: false });
    expect((fetch.mock.calls[1][1]!.signal as AbortSignal).aborted).toBe(true);
    expect(await readdir(dir)).toEqual([]);
  });
  it("does not publish when the final page lands after the time budget", async () => {
    const t = Date.parse("2026-10-14T00:00:00Z");
    let late = false;
    replay(call => { if (call === 2) late = true; return undefined; });
    const output = io(), dir = await scratch();
    const now = () => (late ? t + 61_000 : t);
    expect(await run([...base(join(dir, "out.csv")), "--max-minutes", "1"], output, enabled, deps({ now }))).toBe(1);
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({ code: "deadline_exceeded", file_written: false });
    expect(await readdir(dir)).toEqual([]);
    for (const email of emails) expect(printed(output)).not.toContain(email);
  });
  it("stops at the time budget", async () => {
    replay();
    const output = io(), dir = await scratch();
    expect(await run([...base(join(dir, "out.csv")), "--max-minutes", "1"], output, enabled, deps({ now: clock(40_000) }))).toBe(1);
    expect(JSON.parse(output.error.mock.calls[0][0]).code).toBe("deadline_exceeded");
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("subscriber export filters and columns", () => {
  it("forwards every search filter, picks columns in the requested order and never echoes the search term", async () => {
    const fetch = replay(), output = io(), dir = await scratch(), path = join(dir, "out.csv");
    const args = [...base(path), "--types", "free,paid", "--activity-min", "0", "--activity-max", "5", "--created-on-or-after", "2026-01-01",
      "--created-before", "2026-12-01", "--search", "example-ada@example.org", "--columns", "activity_rating,user_email_address,created_at"];
    expect(await run(args, output)).toBe(0);
    for (const call of fetch.mock.calls) {
      expect(JSON.parse(String(call[1]!.body)).filters).toEqual({
        order_by: "subscription_created_at", subscription_type_in: ["free", "paid"], activity_rating_gte: 0, activity_rating_lte: 5,
        subscription_created_at_gte: "2026-01-01", subscription_created_at_is_on_or_before: "2026-12-01", search: "example-ada@example.org",
      });
    }
    const lines = (await readFile(path, "utf8")).trimEnd().split("\r\n");
    expect(lines[0]).toBe("activity_rating,user_email_address,created_at");
    expect(lines[1]).toBe("0,example-ada@example.org,2026-01-15T12:00:00.123456789+00:00");
    const summary = JSON.parse(output.out.mock.calls[0][0]);
    expect(summary.columns).toEqual(["activity_rating", "user_email_address", "created_at"]);
    expect(summary.filters).toMatchObject({ subscription_types: ["free", "paid"], activity_rating_min: 0, search: "redacted" });
    expect(summary.verification).toEqual({ overlap_checks: 2, total_matching_stable: true, duplicate_ids: 0, rows_equal_total: true });
    for (const email of emails) expect(printed(output)).not.toContain(email);
  });
  it("can leave the email column out while still verifying rows by subscription ID", async () => {
    replay();
    const dir = await scratch(), path = join(dir, "out.csv");
    expect(await run([...base(path), "--columns", "subscription_id,subscription_interval"])).toBe(0);
    const csv = await readFile(path, "utf8");
    expect(csv.split("\r\n")[0]).toBe("subscription_id,subscription_interval");
    expect(csv).not.toContain("@");
  });
  it("refuses known-but-unavailable columns with a reason before any request", async () => {
    const fetch = replay(), output = io(), dir = await scratch();
    expect(await run([...base(join(dir, "out.csv")), "--columns", "user_email_address,open_rate,name"], output)).toBe(2);
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({
      ok: false, code: "column_unavailable", file_written: false, unknown_columns: [],
      unavailable_columns: [{ column: "open_rate", reason: "not_in_verified_source" }, { column: "name", reason: "excluded_by_policy" }],
    });
    expect(fetch).not.toHaveBeenCalled(); expect(await readdir(dir)).toEqual([]);
  });
  it("names unknown columns only when they look like column identifiers", async () => {
    const output = io(), dir = await scratch();
    replay();
    expect(await run([...base(join(dir, "out.csv")), "--columns", "user_email_address,favorite_color,example-ada@example.org"], output)).toBe(2);
    expect(JSON.parse(output.error.mock.calls[0][0])).toMatchObject({ code: "invalid_arguments", unknown_columns: ["favorite_color", "<invalid>"] });
    expect(printed(output)).not.toContain("example-ada@example.org");
  });
  it("counts blank cells per column so a missing value is distinguishable from an unavailable column", async () => {
    const list = all.map(row => row.subscription_id === 1002 ? { ...row, activity_rating: null } : row);
    replay(undefined, list);
    const output = io(), dir = await scratch(), path = join(dir, "out.csv");
    expect(await run([...base(path), "--columns", "user_email_address,activity_rating,revenue"], output)).toBe(0);
    expect((await readFile(path, "utf8")).split("\r\n")[2]).toBe("example-ben@example.org,,0");
    expect(JSON.parse(output.out.mock.calls[0][0]).null_cells).toEqual({ activity_rating: 1, revenue: 0 });
  });
  it("lists available and unavailable columns offline, without the flag or credentials", async () => {
    const fetch = replay(), output = io(), load = vi.fn();
    expect(await runSubscriberExport(["--list-columns"], load, output, {}, deps())).toBe(0);
    const catalog = JSON.parse(output.out.mock.calls[0][0]);
    expect(catalog.default).toEqual(["user_email_address", "subscription_id", "subscription_interval"]);
    expect(catalog.available.map((c: { column: string }) => c.column)).toContain("activity_rating");
    expect(catalog.unavailable).toContainEqual({ column: "open_rate", reason: "not_in_verified_source" });
    expect(fetch).not.toHaveBeenCalled(); expect(load).not.toHaveBeenCalled();
  });
  it("reports a step-up requirement distinctly and does not retry it", async () => {
    const fetch = replay(() => Response.json({ error: "For your security, please sign out and sign back in to do this.", type: "reauthentication_required" }, { status: 403 }));
    const output = io(), dir = await scratch();
    expect(await run(base(join(dir, "out.csv")), output)).toBe(1);
    const envelope = JSON.parse(output.error.mock.calls[0][0]);
    expect(envelope).toMatchObject({ ok: false, code: "reauthentication_required", status: 403, pages_read: 0, file_written: false });
    expect(envelope.message).toContain("login --subscriber-access");
    expect(fetch).toHaveBeenCalledTimes(1); expect(await readdir(dir)).toEqual([]);
  });
});

describe("subscriber export cancellation", () => {
  const plan = (output: string) => ({ output, purpose: "Backup", force: false, filters: {}, columns: ["user_email_address" as const], maxRows: 100, maxMinutes: 5 });
  const client = () => new SubstackClient(credentials.publicationUrl, credentials.sessionToken, credentials.userId);

  it("aborts the in-flight page and writes nothing when the caller cancels", async () => {
    const fetch = replay(call => call === 1 ? new Promise<Response>(() => {}) as never : undefined);
    const dir = await scratch(), controller = new AbortController(), substack = client();
    const progress: unknown[] = [];
    const outcome = exportToFile(plan(join(dir, "out.csv")), "example", (input, request) => substack.subscribers.search(input, request), deps(),
      { signal: controller.signal, onPage: p => progress.push(p) });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    controller.abort();
    expect(await outcome).toMatchObject({ ok: false, code: "cancelled", pages_read: 1, file_written: false });
    expect((fetch.mock.calls[1][1]!.signal as AbortSignal).aborted).toBe(true);
    expect(progress).toEqual([{ pages: 1, rows: 3, total_matching: 7 }]);
    expect(await readdir(dir)).toEqual([]);
  });
  it("makes no request when already cancelled", async () => {
    const fetch = replay(), dir = await scratch(), controller = new AbortController(), substack = client();
    controller.abort();
    expect(await exportToFile(plan(join(dir, "out.csv")), "example", (input, request) => substack.subscribers.search(input, request), deps(), { signal: controller.signal }))
      .toMatchObject({ ok: false, code: "cancelled", pages_read: 0, file_written: false });
    expect(fetch).not.toHaveBeenCalled(); expect(await readdir(dir)).toEqual([]);
  });
});

describe("permission wording", () => {
  it("qualifies owner-only as POSIX-only wherever the export is described", async () => {
    const changelog = await readFile(new URL("../../CHANGELOG.md", import.meta.url), "utf8");
    const entry = changelog.slice(changelog.indexOf("`subscribers export`"), changelog.indexOf("docs/subscriber-export-design.md"));
    expect(entry).toMatch(/owner-only \(`0600`\) on POSIX; on Windows it inherits/);
    for (const doc of ["../../PRIVACY.md", "../../docs/subscriber-export-design.md", "../../docs/subscriber-export.md"]) {
      const text = await readFile(new URL(doc, import.meta.url), "utf8");
      for (const match of text.matchAll(/owner-only/g)) expect(text.slice(match.index - 80, match.index + 80)).toMatch(/POSIX/);
    }
  });
});

describe("csv cells", () => {
  it.each([["=SUM(A1)", "'=SUM(A1)"], ["+1", "'+1"], ["-x", "'-x"], ["@x", "'@x"], ["a,b", "\"a,b\""], ["say \"hi\"", "\"say \"\"hi\"\"\""], [null, ""], [-5, "-5"], [false, "false"],
    [" =1+1", "' =1+1"], ["\t1", "'\t1"], ["\n=x", "\"'\n=x\""], ["a\nb", "\"a\nb\""], ["2026-01-15T12:00:00+00:00", "2026-01-15T12:00:00+00:00"]])("encodes %j", (value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });
});
