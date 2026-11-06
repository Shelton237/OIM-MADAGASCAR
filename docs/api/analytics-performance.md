# Analytics: performance, indexes and execution plans (R-NF-6, R-NF-7)

Owner: `backend-analytics`. Test: `apps/worker/analytics/test/perf.test.ts` (heavy, off by default).
Reproduce: `ANALYTICS_PERF=1 DATABASE_URL_TEST=... pnpm --filter @mdp/analytics test -- perf` (optional `ANALYTICS_PERF_N`, default 100000; `ANALYTICS_PERF_OUT=<file>` writes the full report with every `EXPLAIN (ANALYZE, BUFFERS)`). End-to-end HTTP load test with one million synthetic records: `docs/runbooks/test-de-charge.md`.

## Principle

Screens never read submissions. They read `indicator_aggregates`, a table of **additive** components (value, denominator, record count) per indicator, grain (day, week, month), period, unit level (country, region, district, commune, site), unit, site, data state and category. A worker job updates it incrementally; ratios are divided at read time, so every roll-up (period, unit, state filter, "validated only") stays exact and needs no recomputation.

## Measurements (100,000 submissions)

Data set: synthetic, loaded in the **real** tables (`submissions` partitioned by month, `dataset_submissions`, `datasets`, `forms`, `admin_units`, `sites`) and read through the production views of migration 0045: 100,000 submissions over 120 days, 110 districts in 22 regions, 30 sites, 18 weekly lots in mixed states, 6 indicators (2 filtered counts, 1 count, 1 sum, 1 ratio, 1 multi-answer breakdown). Machine: developer laptop, PostgreSQL 18 beta embedded (the target is PostgreSQL 16; the plans below use the same operators), no tuning, everything in cache. Network time is not included: payloads are small (choropleth of 110 districts about 20 KB, series of 90 points about 5 KB).

| Operation | Time |
|---|---|
| Load 100,000 submissions + lot links (test fixture) | 11 s |
| **First build** of 6 indicators, 3 grains, 5 levels (one time per indicator or after a definition change; also the nightly reconcile) | 12 s |
| Rows in `indicator_aggregates` for the project after the build | 48,436 (18 MB with indexes) |
| **Incremental refresh**: one weekly lot changes state (7 days) + 500 new records | 1.6 s (48 day-recomputations, 6 indicators) |
| Refresh with nothing changed (runs every minute) | 80 ms |
| **Whole dashboard + map screen** (5 key figures with 7-day delta, choropleth of 110 districts, site symbols, time-slider timeline, 2 series, side panel, breakdown) | median 40-50 ms, worst 76 ms over 7 runs (target: 3 s including the network, R-NF-6) |
| Choropleth (1 day, 110 districts), service time | 7 ms |
| Timeline (national, all days) | 3 ms |
| Series grouped by site, 90 days | 2.5 ms |
| Field-filtered query (served from observations, R-DB-3), first call / cached call | 235-665 ms / 1 ms |

The margin is two orders of magnitude, so the 3 s objective holds with 100 times more submissions on the read path, because its cost depends on the number of aggregate rows (days x units x sites), not on the number of submissions. The costs that do grow with submissions are the first build and the field-filtered queries (linear, a few seconds at one million records) and are off the page-load path.

## Indexes

On `indicator_aggregates` (migration 0042):

| Index | Serves |
|---|---|
| `indicator_aggregates_key` unique (indicator_id, grain, unit_level, period_start, coalesce(unit_id), coalesce(site_id), state, category) | Natural key; integrity; range reads by level and period |
| `indicator_aggregates_period_idx` (indicator_id, grain, period_start) | **Chosen by the planner for map and series reads** and for the delete step of the incremental refresh |
| `indicator_aggregates_unit_idx` (indicator_id, grain, unit_level, unit_id, period_start) | One unit over time (side panel, thresholds on a unit) |
| `indicator_aggregates_site_idx` (indicator_id, grain, site_id, period_start) where site_id is not null | One site over time |

Others: `indicators (project_id, code)` unique, `indicators_rebuild_idx` partial on `rebuild_pending`, `alerts_active_uq` partial unique (one live alert per condition), `alerts (project_id, status, raised_at desc)`, `alert_notifications_pending_idx` partial on `status = 'pending'`, `dashboard_widgets (dashboard_id, sort_order)`, `analytics_feed_*` indexes (test seam only).

Watch point: with the data above the planner reads `(indicator, grain, period range)` and filters `unit_level` afterwards, so a read touches the rows of the five levels of the requested periods (about 5 times the useful rows, 7 to 50 buffers). That is microseconds today. If the table passes about 5 million rows (many years, hundreds of sites), put `unit_level` before `period_start` in `indicator_aggregates_period_idx` or partition the table by `indicator_id` hash; no application change is needed.

On `submissions` (migration 0079): stored generated column `observed_on` = `COALESCE(event_date, (submitted_at AT TIME ZONE 'Indian/Antananarivo')::date)`, the exact expression the view used to compute, now read by `analytics_observations`, `analytics_dirty_days` and the submission count of reports; `submissions_project_observed_idx (project_id, observed_on)` serves every day or period predicate of the observations (bitmap index scan on each partition). Partitions are still selected by `submitted_at` only: an event date may precede the submission by any delay, so no partition can be excluded from a day filter. Change detection uses `submissions_project_ingested_idx (project_id, ingested_at)` and `submissions_project_normalised_idx (project_id, normalised_at)` (partial, non-null) instead of scanning the project. Also present: `submissions_project_event_idx (project_id, event_date)` (kept for compatibility, candidate for removal in a later version once unused), `dataset_submissions` primary key `(dataset_id, submission_id)`, `datasets_project_state_idx`.

`indicator_aggregates` has lowered autovacuum thresholds (migration 0079: vacuum at 5 % of dead rows, analyse at 2 %, both with a 1,000-row floor): the nightly reconcile rewrites every row of each indicator and the one-minute refresh rewrites days continuously.

## Execution plans (excerpts of the measured report)

Read plans are identical in shape and all below 2 ms execution time.

**Choropleth: one day, all districts** (`buildFactsSql`, 0.11 ms, 7 buffers)
```
GroupAggregate (rows=12)  Group Key: unit_id, state
  -> Sort (quicksort, 25kB)
     -> Index Scan using indicator_aggregates_period_idx on indicator_aggregates f
          Index Cond: indicator_id = ... AND grain = 'day' AND period_start >= '2026-04-29' AND period_start <= '2026-04-29'
          Filter: unit_level = 'district' AND project_id = ... AND state = ANY (...)
```
**Legend scale: all periods, all districts** (1.5 ms, 48 buffers, 661 groups): same index scan, incremental sort on `period_start`. This is what keeps colours stable while the time slider moves.

**National series, 90 days** (0.33 ms, 28 buffers) and **monthly total** (0.32 ms): index scan on `(indicator, grain, period range)` then grouping by period and state.

**One district over time** (side panel, threshold target, 0.36 ms, 48 buffers): index scan on `(indicator, grain)` with `unit_id` filter. For very large tables `indicator_aggregates_unit_idx` becomes the better path; both exist.

**Threshold window, 7 days by site** (0.08 ms).

**Incremental change detection on production tables.** `analytics_dirty_days(project, since)` (migration 0046) looks at submissions ingested or normalised since the watermark, and at the submissions of lots whose state changed. Worst case with every record and every lot changed in the last five minutes (as just after a bulk import): 195 ms for 100,000 records, hash joins. Filtering the view on `updated_at` costs 180 ms **every minute** because that column is a `GREATEST(...)` over three tables; the function costs about 40 ms when idle thanks to a one-time filter on the lots branch. A first version with a nested loop on `submissions.id` probed the 73 monthly partitions once per record (11.7 s in the worst case); `enable_nestloop = off` on the function and a semi-join removed it. Primary lesson for the ingestion team: any lookup of `submissions` by `id` alone fans out over every partition.

**Daily recompute of one day for one indicator** (the INSERT source, 70-190 ms before migration 0079): scan of the project's records through the view with the filter on the day. Since 0079 the view exposes the stored column `observed_on`, so the day filter is an index condition of `submissions_project_observed_idx` on each partition instead of a filter applied after reading the whole project.

**Field-filtered query, 90 days** (observations path, 235 ms): parallel append over the monthly partitions, hash/nested loops on `forms`, `sites`, `admin_units`, `dataset_submissions`; result cached 60 s in memory (key: query, indicator version, aggregate timestamp). Identical computations that arrive while one is running share it (single flight, `queryFacts`): ten users opening the same filtered view at once cost one scan, not ten. A failed computation is not cached.

## Costs that were avoided on purpose

- No recomputation on a page view; no join to `submissions` on a screen read.
- A change of lot state re-aggregates only the days of that lot.
- Weeks and months are rolled up from the daily rows, not recomputed from submissions.
- The nightly reconcile (02:00 Indian/Antananarivo) rebuilds everything, a safety net behind the incremental detection (the day a record leaves is detected since migration 0087), at the cost of the first-build figure above per project. It commits **one transaction per indicator** (`rebuildProject`): locks, dead rows and transaction size are bounded by the largest indicator, the other indicators stay readable and a failure loses one indicator's work, not the night's. Each transaction waits for the project lock of the one-minute refresh; the watermark is left to the incremental refresh.
- Several workers can run: refresh takes a transaction-level advisory lock per project; a second worker skips a locked project.
