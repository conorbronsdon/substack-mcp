# Audience reports

Call `get_audience_report` with `{"report":"audience_overlap","limit":6}`.
For multiple publications add the required publication key. Each call reads
one private dashboard report and returns aggregate rows. Compare only matching
windows. A null value is unknown. Empty results differ from an unsupported
response shape, which means the data could not be interpreted.

| Report | Meaning |
| --- | --- |
| audience_overlap | Publication names, subdomains and reported overlap |
| audience_locations | Global and US location counts and totals |
| retention_summary | Rates by month since signup |
| retention | Cohort, interval and months since signup with counts and retention |
| unsubscribes, unsubscribes_timeseries | Aggregate reasons or counts by date |
| referrals_summary, referrals_leaderboard | Gifts and anonymized referral counts in response order |
| network_attribution | Subscription counts and reported shares over 90 days |
| paid_growth | New subscriptions, expirations and growth in the reported period |
| subscribers_timeseries, followers_timeseries, arr_timeseries | Dashboard observations in upstream order |

Retention always requests a 12-month follow-up horizon for the selected cohorts. Network category labels are upstream text. US locations are included in global counts. Summary rows with zero counts are still reported.

Retention defaults to the last 365 UTC days and churn to 30. Both accept
`from_date` and `to_date` together, for example 2026-01-01 and 2026-01-31.
The maximum inclusive span is 366 days. Other reports use dashboard windows.
Limit defaults to 100 and caps at 500 (100 for overlap). Time series keep the
last rows, other reports the first. Truncation describes local cuts only.
Rates preserve the source scale. ARR units and currency are unverified.

Live checks returned empty churn, referral leaderboard and ARR samples.
Nonempty shapes for these reports have synthetic coverage only. Unknown
reason labels become unclassified. Never infer zero churn from unavailable data.
