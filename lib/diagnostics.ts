import { REGIONS, type RegionData, type SelectableRegion } from './data';
import { getDiagnostics } from './api';
import { USE_API_DATA } from './dataSource';
import type { LiveFile } from './live';

export const measures = {
  demand: 'Demand',
  rooftopPv: 'Rooftop PV',
  wind: 'Wind',
  solar: 'Utility solar',
};
export type Measure = keyof typeof measures;
export type Series = (number | null)[];
export const half = 1800000;
export const grid = Array.from({ length: 48 }, (_, i) => i);
export const clock = (i: number) =>
  String(Math.floor((i + 1) / 2)).padStart(2, '0') + ((i + 1) % 2 ? ':30' : ':00');

// Keep the same default across measures. Rooftop is normally published one
// interval later. Don't follow a stale feed back through the trading day.
export function comparisonSlot(start: number, demand: Series, rooftop: Series, now = Date.now()) {
  if (now < start) return 34;
  const end = Math.min(47, Math.max(0, Math.floor((now - start) / half) - 1));
  if (now >= start + 49 * half) return end;
  for (let i = end; i >= Math.max(0, end - 2); i--) {
    if (demand[i] != null && rooftop[i] != null) return i;
  }
  return end;
}
export function tradingSlot(ts: string) {
  const d = new Date(Date.parse(ts) + 20 * half - 1);
  return {
    date: d.toISOString().slice(0, 10),
    index: d.getUTCHours() * 2 + Math.floor(d.getUTCMinutes() / 30),
  };
}
export const mw = (x: number | null, signed = false) =>
  x == null
    ? '—'
    : (Math.round(x) || 0).toLocaleString('en-AU', { signDisplay: signed ? 'exceptZero' : 'auto' }) + ' MW';
export const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b);

interface Run {
  runAt: string;
  generatedAt: string;
  timing?: 'monthly-proxy';
  firstSeenAt: string;
  source: string;
  series: Partial<Record<Measure, Record<string, Series>>>;
}
interface Observation {
  actual?: Series;
  target?: Series;
  unitsAtEnd?: Record<string, Series>;
}
export interface Archive {
  tradingDate: string;
  updatedAt: string;
  runs: Run[];
  observations: Partial<Record<Measure, Record<string, Observation>>>;
  referenceErrors?: Partial<Record<Measure, Record<string, number[][]>>>;
}

export async function fetchArchive(date: string): Promise<Archive> {
  const archive: Archive = USE_API_DATA || process.env.NEXT_PUBLIC_API_BASE_URL
    ? await getDiagnostics(date)
    : await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/data/diagnostics/${date}.json`, {
        cache: 'no-store',
      }).then((res) => (res.ok ? res.json() : null));
  if (!archive || archive.tradingDate !== date || !Array.isArray(archive.runs))
    throw Error('Archive unavailable');
  return archive;
}

function sum(values: (number | null | undefined)[]) {
  if (!values.length || values.some((x) => x == null)) return null;
  return values.reduce<number>((n, x) => n + (x ?? 0), 0);
}

export function profile(
  date: string,
  region: SelectableRegion,
  metric: Measure,
  data: RegionData | null,
  live: LiveFile | null,
  archive: Archive | null,
) {
  const codes = region === 'NEM' ? REGIONS : [region];
  const start = Date.parse(date + 'T00:00:00+10:00');
  const cutoff = start - 14 * half;
  const tracked = metric === 'demand' || metric === 'rooftopPv' ? data?.[metric] : null;
  const runs = (archive?.runs ?? [])
    .filter((r) => r.series[metric])
    .map((run) => {
      const generated = Date.parse(run.generatedAt);
      const stamp = Date.parse(run.runAt);
      const values = grid.map((i) => sum(codes.map((c) => run.series[metric]?.[c]?.[i])));
      return { ...run, stamp, generated, values };
    })
    .sort((a, b) => a.generated - b.generated);
  // The tracker picks a run stamped by 17:00. A later published version
  // is never presented as an earlier intraday forecast.
  const beforeCutoff = Date.now() < cutoff;
  const baseline = grid.map((i) =>
    beforeCutoff
      ? null
      : (tracked?.poe50[i] ??
        runs.filter((r) => r.stamp <= cutoff && r.generated <= cutoff && r.values[i] != null).at(-1)
          ?.values[i] ??
        null),
  );
  const observations = codes.map((c) => archive?.observations[metric]?.[c]);
  // Legacy plants are five minutes early. Never mix those samples into comparisons.
  const plants = observations.flatMap((obs) => Object.entries(obs?.unitsAtEnd ?? {}));
  const missingRegions = codes.filter((_, i) => !Object.keys(observations[i]?.unitsAtEnd ?? {}).length);
  const dispatch = grid.map((i) => sum(observations.map((obs) => obs?.target?.[i])));
  const actual = grid.map((i) => {
    const end = start + (i + 1) * half;
    if (end > Date.now()) return null;
    if (metric === 'wind' || metric === 'solar') {
      if (missingRegions.length) return null;
      return sum(plants.map(([, values]) => values[i]));
    }

    return (
      tracked?.actual[i] ??
      sum(observations.map((obs, j) => obs?.actual?.[i] ??
        (metric === 'rooftopPv'
          ? live?.regions[codes[j]]?.rooftopPv.find((p) => Date.parse(p.ts) === end)?.value
          : null)))
    );
  });
  return { start, cutoff, beforeCutoff, runs, baseline, actual, dispatch, plants, missingRegions };
}

export function evolution(p: ReturnType<typeof profile>, index: number) {
  const deadline = p.start + index * half;
  const after = p.runs.filter((r) => (p.beforeCutoff || r.stamp > p.cutoff) && r.values[index] != null);
  const late = after.filter((r) => r.generated > deadline && r.generated <= deadline + half);
  const eligible = after.filter((r) => r.generated <= deadline && r.generated <= Date.now());
  const first = p.beforeCutoff && eligible.length ? eligible[0].stamp - half : p.cutoff;
  const rows = [
    { stamp: first, value: p.baseline[index], run: null as (typeof eligible)[number] | null },
  ];
  for (const run of eligible) {
    // A missing publication must break the line, including gaps just after the baseline.
    const previous = rows[rows.length - 1].stamp;
    for (let t = previous + half; t < run.stamp; t += half)
      rows.push({ stamp: t, value: null, run: null });
    rows.push({ stamp: run.stamp, value: run.values[index], run });
  }
  return { rows, late, eligible };
}

export function plantChange(plants: [string, Series][], i: number) {
  const changes = plants
    .flatMap(([name, values]) => {
      const change = diff(values[i], values[i - 1]);
      return change == null ? [] : [{ name, change }];
    })
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  const total = changes.reduce((v, c) => v + Math.abs(c.change), 0);
  if (!total) return null;
  const largest = changes[0];
  return `${largest.name} moved ${mw(largest.change, true)} in 30 minutes, ${Math.round((100 * Math.abs(largest.change)) / total)}% of absolute movement across ${changes.length} matched units.`;
}
