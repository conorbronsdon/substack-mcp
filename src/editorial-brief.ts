import { RANK_MAX_LIMIT, type RankPostsResult } from "./api/rankings.js";
import type { SubstackClient } from "./api/client.js";

type Row = RankPostsResult["rows"][number];
const DAY = 86_400_000;
const MAX_PAGES = 5;

function summarize(rows: Row[]) {
  const eligible = rows.filter(({ metrics: m }) =>
    m.views !== null && m.views > 0 && m.subscribes !== null && m.subscribes >= 0);
  const views = eligible.reduce((sum, r) => sum + r.metrics.views!, 0);
  const subscribes = eligible.reduce((sum, r) => sum + r.metrics.subscribes!, 0);
  return {
    posts: rows.length,
    eligible_posts: eligible.length,
    eligible_views: views,
    eligible_subscribes: subscribes,
    subscribes_per_1000_views: views ? 1000 * subscribes / views : null,
  };
}

function cohort(rows: Row[], start: number, end: number) {
  const selected = rows.filter(r => {
    const date = Date.parse(r.post_date!);
    return date >= start && date < end;
  });
  const types = new Set(selected.map(r => r.type));
  return {
    start_inclusive: new Date(start).toISOString(),
    end_exclusive: new Date(end).toISOString(),
    ...summarize(selected),
    by_type: [...types].map(type => ({ type: type?.slice(0, 80) ?? null, ...summarize(selected.filter(r => r.type === type)) })),
    evidence: selected.map(({ post_id, post_date, title, type, metrics, absent_metrics }) => ({
      post_id, post_date, title: title?.slice(0, 200) ?? null, type: type?.slice(0, 80) ?? null,
      views: metrics.views, subscribes: metrics.subscribes, open_rate: metrics.open_rate,
      absent_metrics: absent_metrics.filter(k => ["views", "subscribes", "open_rate"].includes(k)),
    })),
  };
}

/** Compare publication dates, never pretend current totals are historical snapshots. */
export async function editorialBrief(client: Pick<SubstackClient, "rankPosts">, publication: string, now = Date.now()) {
  const end = now - 7 * DAY;
  const middle = end - 28 * DAY;
  const start = middle - 28 * DAY;
  const rows = new Map<number, Row>();
  let offset = 0;
  let total: number | undefined;
  let duplicates = 0;
  let changed = false;
  let undated = 0;
  let truncated = true;
  let readFailed = false;
  let pages = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    let result: RankPostsResult;
    try {
      result = await client.rankPosts({ metric: "post_date", direction: "desc", offset, limit: RANK_MAX_LIMIT });
      pages++;
    } catch (error) {
      if (!pages) throw error;
      readFailed = true;
      break;
    }
    if (total !== undefined && total !== result.total) changed = true;
    total = result.total;
    let pastWindow = false;
    for (const row of result.rows) {
      if (rows.has(row.post_id)) { duplicates++; continue; }
      rows.set(row.post_id, row);
      if (!row.post_date) undated++;
      else if (Date.parse(row.post_date) < start) pastWindow = true;
    }
    if (pastWindow || result.next_offset === null) { truncated = false; break; }
    offset = result.next_offset;
  }
  const dated = [...rows.values()].filter(r => r.post_date);
  return {
    publication, source: "publication_email_stats", captured_at: new Date(now).toISOString(),
    coverage: { pages, read_failed: readFailed, unique_rows_scanned: rows.size, undated, duplicates, total_changed: changed, truncated,
      partial: truncated || changed || duplicates > 0 || undated > 0 },
    caveat: "Current totals for emailed posts grouped by publication date. Older posts have had longer to accumulate views. Excludes the last seven days. Ratios use only paired reported counts with positive views.",
    recent: cohort(dated, middle, end),
    previous: cohort(dated, start, middle),
  };
}
