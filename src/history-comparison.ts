import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const historyMetric = z.enum(["views", "sent", "opened", "signups", "subscribes"]);
const timestamp = z.string().datetime({ offset: true });
export const comparisonInput = z.object({
  start: timestamp.describe("Inclusive capture time, ISO 8601 with offset"),
  end: timestamp.describe("Exclusive capture time, ISO 8601 with offset"),
  metric: historyMetric.default("views"),
  limit: z.number().int().min(1).max(50).default(10),
}).strict();
const count = z.number().int().nonnegative();
export const comparisonOutput = z.object({
  publication: z.string(), source: z.literal("published_feed"),
  start: z.string(), end: z.string(), metric: historyMetric,
  observed_posts: count, single_observation_posts: count, missing_endpoint_posts: count,
  eligible_posts: count, increased: count, unchanged: count, decreased: count,
  total_change: z.number().int().nullable(), truncated: z.boolean(),
  rows: z.array(z.object({
    post_id: count, first_capture: z.string(), last_capture: z.string(),
    first_count: count, last_count: count, change: z.number().int(),
  })).max(50),
  caveat: z.string(),
});

type Evidence = z.output<typeof comparisonOutput>["rows"][number];

export function compareHistory(db: DatabaseSync | null, publication: string, input: z.input<typeof comparisonInput>) {
  const parsed = comparisonInput.parse(input);
  const { metric, limit } = parsed;
  const start = new Date(parsed.start).toISOString(), end = new Date(parsed.end).toISOString();
  if (start >= end) throw new Error("Use an increasing capture window");
  // The metric is an allowlisted column name. All values are bound parameters.
  // Select endpoints before inspecting counts so a missing value cannot silently move the window.
  const observations = db?.prepare(`WITH spans AS (
    SELECT post_id, min(captured) AS first_capture, max(captured) AS last_capture
    FROM observations WHERE captured>=? AND captured<? GROUP BY post_id
  ) SELECT spans.*, first.${metric} AS first_count, last.${metric} AS last_count
    FROM spans JOIN observations first ON first.post_id=spans.post_id AND first.captured=spans.first_capture
    JOIN observations last ON last.post_id=spans.post_id AND last.captured=spans.last_capture`)
    .iterate(start, end) ?? [];
  const rows: Evidence[] = [];
  let single = 0, missing = 0, increased = 0, decreased = 0, unchanged = 0, total = 0;
  for (const entry of observations) {
    const { post_id, first_capture, last_capture, first_count, last_count } = entry;
    if (first_capture === last_capture) { single++; continue; }
    if (typeof first_count !== "number" || typeof last_count !== "number") { missing++; continue; }
    const change = last_count - first_count;
    if (change > 0) increased++;
    else if (change < 0) decreased++;
    else unchanged++;
    total += change;
    if (!Number.isSafeInteger(total)) throw new Error("Count outside numeric bounds");
    rows.push({ post_id: Number(post_id), first_capture: String(first_capture), last_capture: String(last_capture),
      first_count, last_count, change });
    rows.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.post_id - b.post_id);
    if (rows.length > limit) rows.pop();
  }
  const eligible = increased + decreased + unchanged;
  return comparisonOutput.parse({
    publication, source: "published_feed", start, end, metric,
    observed_posts: eligible + single + missing, single_observation_posts: single, missing_endpoint_posts: missing,
    eligible_posts: eligible, increased, decreased, unchanged, total_change: eligible ? total : null,
    truncated: eligible > limit, rows,
    caveat: "First and last captures per post can cover different intervals. Only synced posts with two reported endpoints contribute. Counts can be revised. This is not a publication-wide event total.",
  });
}
