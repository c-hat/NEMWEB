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

Precomputed analysis output for largest demand forecast errors:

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
  data/diagnostics/. No dependency on this endpoint for the tracker.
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
