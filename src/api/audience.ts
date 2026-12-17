import { z } from "zod";

const reports = [
  "audience_overlap", "audience_locations", "retention", "retention_summary",
  "unsubscribes", "unsubscribes_timeseries", "referrals_summary", "referrals_leaderboard",
  "network_attribution", "paid_growth", "subscribers_timeseries", "followers_timeseries", "arr_timeseries",
] as const;
const report = z.enum(reports);
const day = z.iso.date();
export const audienceInput = z.object({
  report,
  from_date: day.optional().describe("UTC start for retention and unsubscribes only. Supply both dates or neither."),
  to_date: day.optional().describe("Inclusive UTC end. At most 366 days."),
  limit: z.number().int().min(1).max(500).default(100).describe("Maximum projected rows. Overlap accepts at most 100."),
}).strict();

const num = z.number().finite();
const numberLike = z.union([num, z.string().regex(/^-?\d+(?:\.\d+)?$/).transform(Number).pipe(num)]);
const count = z.number().int().nonnegative();
const date = z.string().max(40).refine(v => Number.isFinite(Date.parse(v)));
const short = z.string().min(1).max(250);
const row = z.record(z.string(), z.union([short, num, z.null()]));
export const audienceOutput = z.object({
  publication: z.string(), report, window: z.string(), units: z.string(),
  rows: z.array(row).max(500), returned: count, truncated: z.boolean(),
  status: z.enum(["available", "empty", "unsupported_shape"]),
  limitations: z.string(),
});
type Input = z.input<typeof audienceInput>;
type Read = (path: string) => Promise<unknown>;
const rate = z.object({ months_since_subscription: count, rate: numberLike.nullable() });
const cohort = z.object({
  sub_month: date, months_since_subscription: count, subscribes: count, unsubscribes: count,
  retention_rate: numberLike.nullable(), subscription_interval_cohort: z.string().regex(/^[a-zA-Z_ -]{1,60}$/),
});
const locations = z.object({ locations: count, total: count });
const series = z.array(z.array(z.unknown()).min(2).max(12)).max(10000);
const numeric = numberLike.nullable();
const reasons = new Set(["too_many_emails", "not_interested", "too_expensive", "other", "content", "frequency"]);
function safeReason(raw: string | null) {
  const key = raw?.trim().toLowerCase().replace(/[ -]+/g, "_");
  return key && reasons.has(key) ? key : "unclassified";
}
const byReason = z.object({ reason: z.string().nullable(), count });
const daily = z.object({ date, count });
const referral = z.object({ referrals: count });
const attribution = z.object({ label: short.transform(s => /^[A-Za-z][A-Za-z &-]{0,70}$/.test(s) ? s : "unclassified"), subs_count: count, pct_time_window_total: numeric });

function points(raw: unknown, kind: string) {
  const data = series.parse(raw);
  if (!data.length) return [];
  const header = typeof data[0][0] === "string" && /^(date|month|day|time|timestamp)$/i.test(data[0][0]);
  const names = header ? data[0].slice(1).map(n => z.enum(["Paid", "Free trials", "Total subscribers", "Free", "Followers", "ARR", "Total"]).parse(n)) : [kind];
  if (new Set(names).size !== names.length) throw new Error("Duplicate column");
  return data.slice(header ? 1 : 0).map(cells => {
    if (cells.length !== names.length + 1) throw new Error("Unexpected columns");
    return { date: date.parse(cells[0]), ...Object.fromEntries(names.map((n, i) => [n, numeric.parse(cells[i+1])])) };
  });
}

// Project only aggregate fields. Never return the enclosing publication, a
// subscriber object, arbitrary reason text, or an upstream validation error.
function project(kind: typeof reports[number], raw: unknown): z.output<typeof row>[] {
  switch (kind) {
    case "audience_overlap":
      return z.array(z.object({ pub: z.object({ name: short, subdomain: short }), percentOverlap: numberLike }))
        .parse(raw).map(({ pub, percentOverlap }) => ({ name: pub.name, subdomain: pub.subdomain, percent_overlap: percentOverlap }));
    case "audience_locations": {
      const v = z.object({ global: locations, usa: locations }).parse(raw);
      return [{ region: "global", ...v.global }, { region: "usa", ...v.usa }];
    }
    case "retention_summary": return z.object({ rates: z.array(rate) }).parse(raw).rates;
    case "retention": return Object.values(z.object({ cohortStats: z.record(z.string(), z.array(cohort)) }).parse(raw).cohortStats).flat();
    case "unsubscribes": {
      const totals = new Map<string, number>();
      for (const item of z.object({ rows: z.array(byReason) }).parse(raw).rows) {
        const key = safeReason(item.reason);
        totals.set(key, count.parse((totals.get(key) ?? 0) + item.count));
      }
      return Array.from(totals, ([reason, count]) => ({ reason, count }));
    }
    case "unsubscribes_timeseries": return z.object({ rows: z.array(daily) }).parse(raw).rows;
    case "referrals_summary": return [z.object({ gifts_sent: count, gifts_accepted: count, gifts_converted: count }).parse(raw)];
    case "referrals_leaderboard": return z.object({ rows: z.array(referral) }).parse(raw).rows.map((r,i) => ({ position_in_response: i+1, referrals: r.referrals }));
    case "network_attribution": return z.object({ rows: z.array(attribution) }).parse(raw).rows;
    case "paid_growth": return [z.object({ growth_rate: numeric, period_length: count, period: short, total_new_subs: count, num_expirations: count }).parse(raw)];
    case "arr_timeseries": return points(raw, "arr");
    case "followers_timeseries": return points(raw, "followers");
    case "subscribers_timeseries": return points(raw, "subscribers");
  }
}

export function reportRequest(input: Input, now = new Date()) {
  const { report, from_date, to_date, limit } = audienceInput.parse(input);
  const ranged = ["retention", "unsubscribes", "unsubscribes_timeseries"].includes(report);
  if ((from_date || to_date) && (!ranged || !from_date || !to_date)) return;
  const end = to_date ?? now.toISOString().slice(0,10);
  const start = from_date ?? new Date(Date.parse(end) - (report === "retention" ? 364 : 29) * 86400000).toISOString().slice(0,10);
  if (start > end || Date.parse(end) > now.getTime() || Date.parse(end)-Date.parse(start) > 365 * 86400000) return;
  if (report === "audience_overlap" && limit > 100) return;
  const range = "from_date=" + start + "&to_date=" + end;
  const paths = {
    audience_overlap: "audience_insights/overlap?limit=" + limit,
    audience_locations: "audience_insights/location/total",
    retention_summary: "subscriber_retention/summary?is_subscribed=false",
    retention: "subscriber_retention?months=12&is_subscribed=false&start=" + start + "T00:00:00Z&end=" + end + "T23:59:59Z",
    unsubscribes: "unsubscribes?" + range,
    unsubscribes_timeseries: "unsubscribes/timeseries?" + range,
    referrals_summary: "referrals/summary", referrals_leaderboard: "referrals/leaderboard",
    network_attribution: "network_attribution?time_window=90%20days&is_subscribed=false",
    paid_growth: "paid_subscriber_growth/summary",
    subscribers_timeseries: "subscribers/timeseries?period=month",
    followers_timeseries: "followers/timeseries", arr_timeseries: "arr/timeseries",
  };
  return { report, limit, path: "/api/v1/publication/stats/" + paths[report],
    window: ranged ? start + " through " + end + " UTC" : report === "network_attribution" ? "90 days" : "Substack dashboard default" };
}

export async function audienceReport(input: Input, read: Read) {
  const req = reportRequest(input);
  if (!req) throw new Error("Invalid report parameters");
  const { report, limit, path, window } = req;
  const raw = await read(path);
  const units = report === "arr_timeseries" ? "ARR as reported, currency and scale unspecified" :
    "Counts, months and rates as reported. No rate scaling or denominator assumed.";
  const limitations = "Only returned rows are counted. No missing observations are filled. Referral positions follow response order. Network labels come from Substack. Summary rows with zero activity are available observations. US locations are a subset of global locations. Retention requests a 12-month horizon.";
  try {
    const all = project(report, raw);
    const rows = report.endsWith("_timeseries") ? all.slice(-limit) : all.slice(0, limit);
    return { report, window, units, rows, returned: rows.length, truncated: all.length > limit,
      status: rows.length ? "available" : "empty", limitations };
  } catch (error) {
    const detail = error instanceof z.ZodError && error.issues.some(i => i.code === "too_big")
      ? "The response exceeded a field or series size limit." : "The response did not match the supported report format.";
    return { report, window, units, rows: [], returned: 0, truncated: false, status: "unsupported_shape", limitations: detail };

  }
}
