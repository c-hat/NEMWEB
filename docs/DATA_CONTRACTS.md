# Data Contracts

This document records the current data shapes and the target high-level API
contracts. It is intentionally concise so future work can avoid loading
generated data files into AI context.

## Contract Principles

- Source, dataset, analysis, and visualisation are separate concepts.
- Browser-facing responses should come from the Worker API.
- R2 object layouts and D1 table layouts are implementation details.
- Missing numeric values are represented as `null`, not by dropping intervals.
- Trading dates are `YYYY-MM-DD`.
- Current AEMO interval timestamps use fixed AEST (`+10:00`) semantics.

## Normalized Dataset Contract

Source adapters should emit normalized datasets before any frontend-compatible
projection is built. The current Python contract is represented by
`NormalizedDataset` and `NormalizedDay` in `ingest/dataset_contracts.py`.

A normalized dataset describes one regional time-series dataset:

- `id`: stable dataset instance id, e.g.
  `aemo-nemweb.demand.forecast.2026-05-28`
- `source`: source adapter id, e.g. `aemo-nemweb`
- `metric`: semantic metric id such as `demand` or `rooftopPv`
- `kind`: `forecast`, `actual`, or a future normalized data kind
- `cadence`: interval cadence, currently `30m`
- `units`: currently `MW`
- `interval_timezone`: fixed `AEST+10:00` for current AEMO interval timestamps
- `intervals`: complete interval-ending grid; missing values are `null`
- `regions`: region set covered by the dataset
- `values`: region-keyed series, with named value arrays such as `poe10`,
  `poe50`, `poe90`, or `actual`

Normalized datasets are not visualization payloads. The existing
`data/YYYY-MM-DD.json` files are a compatibility projection from normalized
NEMWEB demand/rooftop forecast and actual datasets.

Current NEMWEB normalized dataset families:

- `aemo-nemweb.demand.forecast.DATE`: `poe10`, `poe50`, `poe90`
- `aemo-nemweb.demand.actual.DATE`: `actual`
- `aemo-nemweb.rooftopPv.forecast.DATE`: `poe10`, `poe50`, `poe90`
- `aemo-nemweb.rooftopPv.actual.DATE`: `actual`

The day-ahead forecast cutoff is currently the latest run stamped at or before
D-1 17:00 AEST. The 16:00-vs-17:00 reference remains a product decision; a
future change must update this document and ingest tests in the same change.

## Current Static Data Files

Current frontend fetches are implemented in `lib/data.ts`.

### `data/index.json`

Available historical days, ascending:

```json
[{ "date": "2026-05-28" }]
```

### `data/latest.json`

Pointer to the latest historical day:

```json
{ "date": "2026-05-28", "path": "2026-05-28.json" }
```

### `data/YYYY-MM-DD.json`

Per-day forecast/actual payload:

```json
{
  "tradingDate": "2026-05-28",
  "forecastIssuedAt": "2026-05-27T16:00:00+10:00",
  "regions": {
    "NSW1": {
      "demand": {
        "intervals": ["2026-05-28T00:30+10:00"],
        "poe10": [null],
        "poe50": [null],
        "poe90": [null],
        "actual": [null]
      },
      "rooftopPv": {
        "intervals": ["2026-05-28T00:30+10:00"],
        "poe10": [null],
        "poe50": [null],
        "poe90": [null],
        "actual": [null]
      }
    }
  }
}
```

Expected region keys are `NSW1`, `VIC1`, `QLD1`, `SA1`, and `TAS1`. The current
frontend can synthesize `NEM` by summing regional series.

Each metric has 48 half-hour-ending intervals for the trading day. For POE
bands, current convention is `poe10 >= poe50 >= poe90` for both operational
demand and rooftop PV.

### `data/today.json`

The in-progress trading day's forecast plume using the same shape as a per-day
payload. Actual arrays may be all `null` until live data is overlaid.

The `forecast-plumes` workflow publishes this pointer independently of historical
actuals. Cloudflare's ten-minute cron checks forecast completeness from midnight
AEST and dispatches retries until the current day's bands are present in R2.
The plume-only publisher updates `compat/today.json`; it never overwrites a
settled `compat/day/DATE.json`. The daily ingest remains a secondary publisher.
Open live charts recheck every five minutes and on return to the browser tab,
reject stale dates, and retain the last valid same-day plume on fetch failures.

### `data/demand-error-rankings.json`

The Historical records tab shows the regional rankings by daily mean
absolute error. Selecting a ranked day opens that region and date on
Forecast tracker. The existing payload supplies these rankings.

```json
{
  "metric": "demand",
  "topN": 10,
  "regions": {
    "NEM": [
      {
        "date": "2026-05-28",
        "maeMw": 123.4,
        "meanSignedErrorMw": -12.3,
        "intervals": 48
      }
    ]
  }
}
```

## Current Live Data File

Current frontend live fetches are implemented in `lib/live.ts`.

Default URL:

```text
https://raw.githubusercontent.com/c-hat/NEMWEB/live-data/today-live.json
```

High-level shape:

```json
{
  "updatedAt": "2026-05-28T12:00:00+10:00",
  "regions": {
    "NEM": {
      "demand": [{ "ts": "2026-05-28T12:00:00+10:00", "value": 12345 }],
      "rooftopPv": [{ "ts": "2026-05-28T12:00:00+10:00", "value": 1234 }]
    }
  },
  "currentForecast": {
    "demand": {
      "issuedAt": "2026-05-28T10:00:00+10:00",
      "regions": {
        "NSW1": {
          "intervals": ["2026-05-28T12:30+10:00"],
          "poe50": [1000]
        }
      }
    },
    "rooftopPv": {
      "issuedAt": "2026-05-28T10:00:00+10:00",
      "regions": {}
    }
  }
}
```

## Target Worker API

The Worker API should become the browser data boundary. Initial responses may
mirror current static JSON to reduce migration risk.

### `GET /api/catalog`

Returns high-level dataset and analysis availability.

Suggested fields:

- `datasets`: dataset descriptors with id, label, metric, cadence, regions, and
  available date range.
- `analyses`: analysis descriptors with id, label, inputs, parameters, and
  availability.
- `updatedAt`: catalog generation timestamp.

### `GET /api/days`

Returns available trading days.

Compatibility response can match current `index.json`:

```json
[{ "date": "2026-05-28" }]
```

Future response may add metadata without removing `date`.

### `GET /api/latest`

Returns the latest available day.

Compatibility response:

```json
{ "date": "2026-05-28", "path": "2026-05-28.json" }
```

Future response may replace `path` with API links after frontend migration.

### `GET /api/day/:date`

Returns the per-day forecast/actual payload. The initial API can mirror
`data/YYYY-MM-DD.json`.

For the current AEST trading date, the compatibility API may satisfy this route
from `data/today.json` / `compat/today.json` while the settled dated payload is
not yet available. The returned payload must still have `tradingDate` equal to
the requested `:date`.

Future versions may include:

- dataset IDs
- source run IDs
- data quality flags
- generated timestamps
- links to related analyses

### `GET /api/live`

Returns live actuals and current forecast context for the active trading day.
The initial API can mirror the current live file while hiding the storage
location from the browser.

This contract is intentionally unchanged by the operational-context release.

### `GET /api/system-context`

Returns a bounded current-state product with `schemaVersion`, `updatedAt`,
`tradingDate`, per-source freshness, and these independently named sections:

- `regions`: current operational demand, 5/30/60-minute ramps, and underlying
  demand for each NEM region and the NEM aggregate.
- `currentForecast`: the current regional demand and rooftop-PV POE50 series.
- `rooftopPvAreas`: AEMO rooftop-PV actual and forecast load-area series.
- `duidScada`: current and previous-run DUID SCADA observations plus facility
  metadata where available.
- `dispatch`: regional dispatch context, binding constraints and
  interconnectors.
- `reserve`: 24-hour PDPASA surplus-reserve and LOR context.
- `meteorologicalContext`: solar, wind, residual-demand and forecast products
  derived from the normalized sections above.
- `quality`: `complete` or `partial`, with per-source errors. Partial context
  does not make `/api/live` unavailable.

Semantic rules:

- Operational demand is grid-supplied demand, already net of rooftop PV.
- Underlying demand is operational demand plus the co-timed rooftop PV estimate.
- A ramp is current operational demand minus the most recent observation at or
  before the stated lookback.
- `deltaMw` on a DUID is SCADA output movement since the previous live run. It
  is not a curtailment, trip or weather-cause diagnosis.
- Estimated total solar is the latest rooftop PV estimate plus aggregated
  utility-scale solar DUID SCADA. Component observation times remain explicit
  because the rooftop and SCADA cadences differ.
- The observed solar chart series is anchored to native rooftop-PV interval
  timestamps. A utility-SCADA value at or shortly before that interval may be
  used for the co-timed total and is identified by `utilityObservedAt`.
  Rooftop-PV values are never copied onto later five-minute SCADA timestamps;
  the independent utility-solar line comes from `utilitySolar.series`.
- Residual demand is operational demand less utility-scale solar. Its forecast
  uses operational-demand POE50 less regional PDPASA solar UIGF.
- `solar UIGF - cleared MW` is a dispatch gap. It must not be labelled
  curtailment without additional unit dispatch-cap evidence.
- Fixed AEST timestamps use an explicit `+10:00` offset.

### `GET /api/briefing`

Returns the derived comparison with:

- `schemaVersion`, `generatedAt`, and `comparedWith`.
- `summary` and the first material `changes` for direct briefing display.
- `events`, the complete bounded event list for the run.

Each event contains:

- `id`, `type`, `status`, `severity` and `scope`.
- `observedAt`, `headline` and `detail`.
- typed values under `metrics`.
- `evidence` source IDs and a `confidence` label.

Current event types are `solar-ramp`, `solar-forecast-revision`,
`residual-demand-ramp`, `residual-demand-forecast-revision`, `wind-ramp`,
`renewable-unit-movement`, `reserve-risk`, and `constraint-violation`.
Ordinary binding constraints are deliberately excluded from the briefing.
Thresholds are analysis policy and must be fixture-tested when changed.

### `GET /api/events`

Returns the `events` array from the latest forecaster briefing. This is a
convenience projection; `/api/briefing` is the authoritative analysis payload.

### `GET /api/status`

Returns Worker service health and independent freshness for live, system
context, briefing and historical products. Live products older than 25 minutes
during the operating window make the service `degraded`.

### `GET /api/analyses`

Returns analysis descriptors and availability, not necessarily full payloads.

Descriptor fields:

- `id`
- `type`
- `label`
- `description`
- `inputs`
- `parameters`
- `version`
- `availableDates` or `dateRange`
- `updatedAt`

### `GET /api/analyses/:id`

Returns one analysis payload by ID. Every analysis payload includes:

- `id`
- `type`
- `version`
- `inputs`
- `parameters`
- `generatedAt`
- `data`

IDs identify the analysis definition, never a source file. Payloads are
versioned derived datasets with declared inputs and parameters.

## Analysis Families

Representative analysis types:

- `forecast-vs-actual`
- `forecast-error-ranking`
- `band-breach`
- `regional-contribution`
- `weather-correlation`
- `price-market-overlay`

Analysis IDs should identify the analysis definition, not a source file.

Initial analysis definitions:

- `demand-forecast-error-ranking`
  - type: `forecast-error-ranking`
  - inputs: `aemo-nemweb.demand.forecast`,
    `aemo-nemweb.demand.actual`
  - compatibility projection: current `data/demand-error-rankings.json`
- `band-breach`
  - type: `band-breach`
  - inputs: forecast and actual datasets for a metric
  - data: intervals where actual is above `poe10` or below `poe90`
- `regional-contribution`
  - type: `regional-contribution`
  - inputs: actual or forecast dataset for a metric
  - data: interval total plus per-region shares

## Future Storage Metadata

D1 should eventually track:

- source definitions
- source runs
- raw object references
- normalized dataset availability
- derived analysis availability
- data quality summaries
- schema/contract versions

Initial D1 migration: `worker/migrations/0001_storage_catalog.sql`.

Catalog tables:

- `sources`: source adapter definitions.
- `source_runs`: one fetch/parse/write attempt with params, timing, status,
  error, and internal R2 refs.
- `datasets`: normalized dataset definitions.
- `dataset_availability`: per-dataset, per-date availability and internal
  payload pointer.
- `analyses`: derived analysis definitions.
- `analysis_availability`: generated analysis payload availability.
- `data_quality`: quality summaries by scope/date/metric.
- `schema_versions`: schema and contract version records.

The Worker storage module (`worker/src/storage.ts`) is the owner of R2 key
construction and D1 SQL. Frontend responses must continue to use Worker API
contracts, not D1 rows or R2 object keys.

R2 should eventually store:

- raw source payloads
- normalized dataset payloads
- generated frontend-compatible payloads during migration
- derived analysis payloads

Current live object keys are internal implementation details:

- `compat/live.json`
- `context/system/latest.json`
- `analysis/forecaster-briefing/latest.json`

Do not expose R2 object keys as frontend contracts unless they are explicitly
documented as stable public API fields.

## Shift views

- The Forecast tracker retains its existing live series and error calculation.
  Diagnostics reads half-hourly operational demand from
  `observations.demand[region].actual` in its separate archive, matching
  ACTUAL_HH by exact interval end. It never substitutes five-minute demand.
- System context v1.3 retains the compatibility reserve summary and adds
  `outlook.{pd,st}` PASA LOR reports with runAt, horizonHours and regional
  intervals including lor1Mw and lor2Mw. Use PD before ST for the same target.
  Recent `notices` are publication updates, including cancellations, with no
  inference of continuing validity.
- GET /api/diagnostics/YYYY-MM-DD reads R2 diagnostics/YYYY-MM-DD.json.
  A missing object returns 404. Static mode can serve the same file under
  data/diagnostics/. The live tracker optionally reads today's runs and
  half-hour observations. Charts and settled comparisons work without it.
  Each object includes tradingDate, updatedAt, runs, observations and coverage.
  Runs carry source, runAt (report label), generatedAt (AEMO header), firstSeenAt
  (collector receipt), and regional series by metric. All series are MW indexed
  by 48 half-hour endings from 00:30 through next midnight in fixed AEST.
  Null means unavailable. AEMO generation time is an availability proxy for
  retrospective analysis. Only runs generated by interval start qualify.
  Same-interval updates are retained separately from eligible comparisons.
  Demand and rooftop use POE50. Wind and solar use semi-scheduled UIGF.
  Regional dispatch targets and identified plant measurements are separate.
  The demand/rooftop day-ahead and settled actuals still come from /api/day.

### Recovery and publication

The Worker dispatches the independent forecast diagnostics workflow at :10
and :40 every hour after the half-hour reports are published. Each pass
reads existing dated objects via the Worker, fills missing reports from AEMO
and retains their original collection timestamps. Deploy the read route first.
The rolling job includes tomorrow once reports start covering it and revisits
yesterday in the first six hours of the day. It uses the existing API and R2
variables and respects the existing D1 publication switch. The catalog stores
per-measure regional run and interval counts. Explicit date ranges support
backfills. A failed source leaves other records intact and fails the job for
retry. Older monthly imports should use a separate batch of at most 31 days.

For local static review, supply the system context generated by fetch_live.py
for facility tags. Keep the upstream cache outside the served directory.

```sh
uv run scripts/diagnostics.py --out public/data/diagnostics --cache /tmp/nem-reports \
  --context system-context.json --start 2026-12-06 --end 2026-12-07
uv run scripts/diagnostics.py --out public/data/diagnostics --cache /tmp/nem-reports \
  --context system-context.json --monthly --start 2025-06-02 --end 2025-06-30
```

Normal recovery uses timestamped CURRENT and ARCHIVE NEMWEB files. The optional
MMSDM monthly mode uses rooftop PV, PD PASA, dispatch targets and unit SCADA.
It omits operational demand vintages because the monthly data does not establish
the full revision sequence. In this mode `timing: monthly-proxy` marks a
conservative estimate using the later of run time and LASTCHANGED in
`generatedAt`. The separate `firstSeenAt` is the collector timestamp.

Regional wind and utility solar `observations` have a `target` array and
`unitsAtEnd` keyed by DUID. A 09:30 dispatch target uses the 09:30
DISPATCH_REGIONSUM. The matching instantaneous reading is the start of the
09:35 DISPATCH_UNIT_SCADA interval. This includes next-day 00:05 for 24:00.
Ignore legacy `plants` arrays, which sample five minutes earlier.
Actuals* sum tagged units with complete readings. Coverage of the forecast
and dispatch fleet is unverified. Differences from UIGF alone cannot
establish a weather forecast error.

For recent days `observations.demand` and `observations.rooftopPv` store
regional `actual` arrays keyed by INTERVAL_DATETIME. A rooftop measurement
published at 10:00 typically describes the 09:30 end. Missing data remains
null. An eligible forecast may overlap its actual for comparison.

System context includes `recentDemand` for the previous 60 days when available.
The outlook compares absolute operational demand changes over the same window.
Dated diagnostic `referenceErrors` use prior absolute day-ahead errors for the
same region, measure and half-hour. Both require at least 20 valid samples.

### Forecast Tracker record comparisons (v1.0.0)

`GET /api/analyses/forecast-records?date=YYYY-MM-DD` serves a dated reference
for the selected AEST day. Without a date it serves current record progressions.
Both use the versioned analysis envelope above. Static equivalents live under
`data/forecast-records/{YYYY-MM-DD,current}.json`, generated at build time.
Missing analysis is optional. Do not substitute the current baseline on an old day.

- Dated data has `tradingDate` and `regions[code][demand|rooftopPv]`. Each
  measure includes the first valid date, complete day counts, excluded interval
  indices, MW allowance, a seasonal label, rules and duration thresholds.
- Rule IDs are `high`, demand-only `low`, and positive magnitudes `up1`, `down1`,
  `up3`, `down3`. Each rule can include a prior record (MW, date and source),
  same-season best and up to five daily extremes in the preceding year.
  A record without an external citation is limited to tracker observations.
  Optional `tracker` holds a distinct prior tracker extreme. With
  `breakOnly`, only a strictly stronger archived actual qualifies against
  that tracker comparison. Published comparisons take priority at the same
  point. A single marker can describe both scopes.
- Thresholds carry MW, direction, origin, prior crossing day count, last
  occurrence and the six longest daily runs (in half-hours, sixth for ties).
  Compare each day against the same cutoff. Gaps break runs and exclude
  incomplete days from daily ranks. No display interpolation enters the analysis.
- Current data has `through` and `regions[code][measure]` with chronological
  record changes, optional `trackerChanges` for the separate tracker
  standings, and latest duration records. Updated benchmarks can add tooltip
  context but cannot cause historical markers. A corrected day rebuilds all
  affected references. No existing day, live or forecast-error contract changes.

#### Comparison rules and coverage

Version 1.0.0 was calibrated through 23 December 2026. The comparison day
ends at 24:00 AEST. Three consecutive half-hour readings support a one-hour
ramp, seven support a three-hour ramp. The latest fresh POE50 takes precedence
for unelapsed intervals. A gap can use day-ahead POE50 but cannot join two
series into one run. Live PV stays provisional. The live five-minute demand
feed has a different definition. Only half-hour observations from the
diagnostics archive can confirm demand intraday.

#### Live forecast memory

For the open AEST day, keep the strongest qualifying point or ramp per
rule and longest qualifying span per cutoff. Evaluate each intraday POE50
run independently, using only intervals still ahead when it was issued.
Include the day-ahead baseline and snapshots observed between archive
refreshes. Require all five simultaneous regional values for the NEM.
Compare revisions and actuals at the original target interval. Missing
or stale values cannot establish a revision or a miss. A comparable
qualifying observation takes over the marker. Until then a superseded
forecast keeps its original position, time, value and run label.

For an ongoing duration, show observed progress and the remaining
forecast within the retained span. Gaps interrupt progress. A projection
never becomes a record observation. At rollover discard the forecast
markers, statuses and tooltip comparisons. Past days use only archived
actuals for record highlights, regardless of forecast history.

[Benchmark sources](../analysis/benchmarks.py) are effective from the day
after each event. AEMO Quarterly Energy Dynamics reports are identified by
quarter and PDF page. Use the reported whole MW unless the archive agrees to
rounding and has finer precision. These are retrospective comparisons, so
the confirming report can be published later than the event. Review new
reports for like-for-like half-hour operational demand and distributed PV
records. A source-free benchmark shows the tracker period. No rooftop low
is tracked. An unsupported historical comparison stays hidden.

The [AEMO Summer Outlook, p. 16](https://www.aemo.com.au/-/media/files/electricity/nem/system-operations/summer-operations/2026-27-aemo-summer-outlook.pdf#page=16)
supplies regional and NEM maxima. Use the updated Queensland 11,170 MW
figure there in preference to the preliminary Q1 2025 value. For the NEM
minimum retain the Q3 report date matching actuals. On 7 January 2026
the tracker peak of 33,645 MW beats 33,100 MW on 1 July 2025, while
the AEMO peak remains 35,796 MW. The tracker marker carries an asterisk.

PV archive highs are calculated from available AEMO ROOFTOP_PV_ACTUAL
MEASUREMENT rows from March 2018. Retain the last high before tracker
coverage and each subsequent daily record. Compare regional POWER directly
and sum all five at a common interval for the NEM. Ignore missing intervals,
satellite estimates and subregions. These are archive maxima, not AEMO
declarations of all-time records. Retain QED citations for confirmed highs.
Monthly MMSDM files cover through November 2026, with December highs
checked against NEMWeb measurement files. A later unverified tracker
reading carries the tracker caveat when used as a reference.

The [January 2026 VIC peak](https://www.aemo.com.au/-/media/files/major-publications/qed/2026/qed-q1-2026.pdf#page=9)
is the reference example. Select VIC on 27 January 2026 and inspect 18:00.
The 10,736 MW reading exceeds the previous 10,576 MW by 160 MW.
Two VIC readings on 11 November 2025 conflict with the
[Q4 2025 low](https://www.aemo.com.au/-/media/files/major-publications/qed/2025/qed-q4-2025.pdf#page=11).
Exclude the 312 and 321 MW observations from comparisons and coincident NEM
totals while the archive retains those values. The chart and CSV keep them.

Peaks and ramp magnitudes qualify from 98% of the record upwards. Lows
qualify up to the previous low plus the larger of its absolute 2% margin
and the regional allowance. Fixed levels and allowances below are in MW.
All demand series also test crossings below zero.

| Region | Demand below | Demand above | PV above | Low allowance |
| --- | ---: | ---: | ---: | ---: |
| NEM | 10,000 | 33,000 | 18,000 | 150 |
| NSW | 3,000 | 13,000 | 6,500 | 50 |
| VIC | 1,500 | 10,000 | 4,300 | 50 |
| QLD | 3,000 | 10,000 | 5,500 | 50 |
| SA | 0 | 3,000 | 2,100 | 25 |
| TAS | 700 | 1,600 | 310 | 15 |

Tracker near-records and forecast comparisons require 330 complete days.
Earlier actuals can still set a tracker record against a previous observation.
An external benchmark is eligible immediately after its record date.
Seasonal comparisons require 80 complete days from earlier
Australian seasons of the same name. Ranks and thresholds require history
spanning a full calendar year and 330 complete days within it. Ranks use
one daily result and count strictly stronger results. February 29 looks
back to February 28. Half-hour levels use the outer 1% of ordered values
from complete days, rounding the sample count up at each tail. PV uses the
upper tail only. Apply the same MW threshold to every day in the comparison.

A run counts consecutive qualifying half-hours within one day. A crossing
must be strictly above or below its cutoff. Count only the longest run
per prior day. The first five crossing days can receive a summary. After
that, require a top-five duration, suppressing ties that extend past fifth.
The threshold histogram `counts` gives prior day counts by run length.
An asterisk identifies each tracker-only comparison, including every
duration and milestone. Use one note below the chart for the start date.
Use a diamond for point records and near-records, and a smaller dot for
other ranked or seasonal extremes. Durations, milestones and ramps use
capped spans above the plot only. A duration begins at the start of its
first interval. A ramp begins at its first reading and ends at its last,
so a one-hour ramp covers exactly one hour. Each span has a centred
symbol matching its summary. Hover, focus or select a span, point or row
to inspect the same comparison.
Keep the latest forecast's original dashed stroke.

#### Archive replay

The 365 dated files ending 23 December 2026 contained 363 complete demand
days (two missing slots) and 360 complete PV days (eleven missing slots)
per region, including the NEM. Of these files, 224 had enough earlier
history for annual comparisons. Each pair below counts **demand / PV**
days. Multiple means at least two visible events on that measure before
overlapping markers were combined. Tooltip-only crossings do not count.

| Region | Any highlight | Major | Multiple | Duration or milestone |
| --- | ---: | ---: | ---: | ---: |
| NEM | 15 / 38 | 2 / 21 | 9 / 21 | 3 / 11 |
| NSW | 7 / 51 | 0 / 26 | 2 / 33 | 2 / 12 |
| VIC | 19 / 39 | 4 / 17 | 5 / 19 | 4 / 10 |
| QLD | 17 / 48 | 3 / 28 | 6 / 27 | 5 / 16 |
| SA | 16 / 42 | 2 / 20 | 6 / 22 | 2 / 10 |
| TAS | 28 / 50 | 5 / 30 | 9 / 25 | 6 / 11 |

#### Publication and rollback

- `npm run records` uses the Python standard library and builds dated
  references, one next-day reference and a current summary. The static
  dev and build scripts run it automatically. Generated files are ignored.
- The ingest workflow runs `python3 scripts/publish_cloudflare.py --only-records`
  after core publication, including backfills. Dispatch with `records_only=true`
  to rebuild just these comparisons from the committed archive after a
  benchmark change. Use `--dry-run --skip-d1`
  for a local preview. Changed monthly packs go to R2 first, followed by
  the current manifest. D1 availability is per month and current summary.
  The Worker can serve this endpoint with R2 alone.
- Release the Worker and publish the archive before enabling API-mode
  highlights. Verify the example above in both modes. A missing dated
  object leaves the base chart visible. Live pages retry every five minutes.
  A missing current summary omits subsequent history only. Rebuild with
  `NEXT_PUBLIC_RECORDS=off` to disable comparisons independently.
