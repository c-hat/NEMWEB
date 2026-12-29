import { REGIONS } from './data';
import { grid, half, type Archive, type Series } from './diagnostics';
import type { LiveFile } from './live';

type Measure = 'demand' | 'rooftopPv';
type Run = Archive['runs'][number];
export type Timeline = {
  actual: Series;
  runs: { issued: number; available: number; values: Series }[];
};

// The live poll can arrive before the diagnostics collector. Keep just the
// forecasts (not five-minute demand) until the corresponding runs arrive.
export function snapshotRuns(date: string, file: LiveFile): Run[] {
  const start = Date.parse(date + 'T00:00:00+10:00');
  const runs: Run[] = [];
  for (const metric of ['demand', 'rooftopPv'] as const) {
    const forecast = file.currentForecast?.[metric];
    if (!forecast?.issuedAt) continue;
    const series: Record<string, Series> = {};
    for (const code of REGIONS) {
      const s = forecast.regions[code];
      if (!s) continue;
      const slots: Series = grid.map(() => null);
      s.intervals.forEach((ts, i) => {
        const slot = (Date.parse(ts) - start) / half - 1;
        if (Number.isInteger(slot) && slot >= 0 && slot < 48) slots[slot] = s.poe50[i] ?? null;
      });
      series[code] = slots;
    }
    runs.push({ runAt: forecast.issuedAt, firstSeenAt: file.updatedAt,
      generatedAt: file.updatedAt, source: 'live', series: { [metric]: series } });
  }
  return runs;
}

export function recordTimeline(date: string, region: string, metric: Measure,
                               archive: Archive | undefined, snapshots: Run[]): Timeline {
  const start = Date.parse(date + 'T00:00:00+10:00');
  const codes = region === 'NEM' ? REGIONS : [region];
  const aggregate = (series: (r: string) => Series | undefined) => grid.map(i => {
    let value = 0;
    for (const r of codes) {
      const reading = series(r)?.[i];
      if (reading == null || !Number.isFinite(reading)) return null;
      value += reading;
    }
    return Number(value.toFixed(4));
  });
  const day = archive?.tradingDate === date ? archive : undefined;
  const actual = aggregate(r => day?.observations?.[metric]?.[r]?.actual);
  const runs = new Map<number, Timeline['runs'][number]>();
  for (const run of [...snapshots, ...(day?.runs ?? [])]) {
    const series = run?.series?.[metric];
    if (!series || run.timing === 'monthly-proxy') continue;
    const available = Date.parse(run.generatedAt);
    const issued = Date.parse(run.runAt);
    if (!(available >= start && available < start + 48 * half && Number.isFinite(issued))) continue;
    // A run label can be later than its actual publication time.
    const values = aggregate(r => series[r]).map((v, i) => start + (i + 1) * half > available ? v : null);
    runs.set(issued, { issued, available, values });
  }
  return { actual, runs: [...runs.values()].sort((a, b) => a.available - b.available) };
}
