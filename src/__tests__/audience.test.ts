import { expect, it, vi } from "vitest";
import { audienceReport, audienceOutput, reportRequest, audienceInput } from "../api/audience.js";
import type { z } from "zod";

type Report = z.input<typeof audienceInput>["report"];
const fixtures: [Report, unknown][] = [
  ["audience_overlap", [{ pub: { name: "Example", subdomain: "example", owner: "omit" }, percentOverlap: "2.5" }]],
  ["audience_locations", { global: { locations: 10, total: 100 }, usa: { locations: 2, total: 6 } }],
  ["retention_summary", { rates: [{ months_since_subscription: 1, rate: 0.9 }] }],
  ["retention", { cohortStats: { sample: [{ sub_month: "2026-01-01", months_since_subscription: 1, subscribes: 10,
    unsubscribes: 1, retention_rate: "0.9", subscription_interval_cohort: "free" }] } }],
  ["unsubscribes", { rows: [{ reason: "omit", count: 1 }] }],
  ["unsubscribes_timeseries", { rows: [{ date: "2026-01-01", count: 0 }] }],
  ["referrals_summary", { gifts_sent: 2, gifts_accepted: 1, gifts_converted: 0 }],
  ["referrals_leaderboard", { rows: [{ referrals: 1, email: "omit" }] }],
  ["network_attribution", { rows: [{ label: "Network", subs_count: 1, pct_time_window_total: 1 }] }],
  ["paid_growth", { growth_rate: null, period_length: 1, period: "month", total_new_subs: 0, num_expirations: 0 }],
  ["subscribers_timeseries", [["Date", "Paid", "Free trials", "Total subscribers"], ["2026-01-01", 1, 0, null]]],
  ["followers_timeseries", [["2026-01-01", 0]]],
  ["arr_timeseries", [["2026-01-01", "12.50"]]],
];
it.each(fixtures)("projects only known fields for %s", async (report, data) => {
  const read = vi.fn(async () => data);
  const result = audienceOutput.parse({ ...await audienceReport({ report }, read), publication: "example" });
  expect(result.status).toBe("available");
  expect(JSON.stringify(result)).not.toContain("omit");
  expect(read).toHaveBeenCalledTimes(1);
});
it("counts both UTC endpoints and rejects tomorrow", () => {
  const now = new Date("2026-09-23T12:00:00Z");
  const query = { report: "retention", from_date: "2025-09-23", to_date: "2026-09-23" } as const;
  expect(reportRequest(query, now)).toBeDefined();
  expect(reportRequest({ ...query, from_date: "2025-09-22" }, now)).toBeUndefined();
  expect(reportRequest({ ...query, from_date: "2026-09-21", to_date: "2026-09-24" }, now)).toBeUndefined();
  expect(reportRequest({ report: "retention" }, now)?.window).toBe("2025-09-24 through 2026-09-23 UTC");
});
it("normalizes known labels and drops free text", async () => {
  const result = await audienceReport({report:"unsubscribes"}, async () => ({rows:[
    {reason:"Too many emails",count:1}, {reason:"example comment",count:1}, {reason:null,count:1}
  ]}));
  expect(result.rows).toEqual([{reason:"too_many_emails",count:1},{reason:"unclassified",count:2}]);
});
it("refuses invalid windows before reading", async () => {
  const read = vi.fn();
  await expect(audienceReport({ report: "retention", from_date: "2026-01-01" }, read)).rejects.toThrow();
  expect(reportRequest({ report: "paid_growth", from_date: "2026-01-01", to_date: "2026-01-02" })).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});
it("distinguishes unsupported, absent and truncated observations", async () => {
  const run = (data: unknown) => audienceReport({report: "followers_timeseries", limit: 1}, async () => data);
  expect((await run([])).status).toBe("empty");
  expect((await run([["2026-01-01", "omit"]])).status).toBe("unsupported_shape");
  expect(await run([["2026-01-01", 1], ["2026-01-02", null]])).toMatchObject({truncated:true, rows:[{followers:null}]});
});
