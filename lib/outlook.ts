import { REGIONS, type Region } from './data';
import type { ReserveRegion, SystemContext } from './systemContext';
import { diff, half, mw, tradingSlot } from './diagnostics';

export type Point = ReserveRegion['intervals'][number];
export const periods = ['Next 24 h', '24–48 h', 'Days 3–7'];
export const margin = (p?: Point) => (p ? diff(p.maxSpareCapacityMw, p.lor1Mw ?? null) : null);
export const shortDate = (t: number) =>
  new Date(t).toLocaleDateString('en-AU', {
    timeZone: 'Australia/Brisbane',
    day: 'numeric',
    month: 'short',
  });
export const time = (t: number) => new Date(t + 20 * half).toISOString().slice(11, 16);

export function outlook(context: SystemContext, range: number, now: number) {
  const from = Math.floor(now / half) * half + range * 48 * half;
  const stamps = Array.from({ length: range === 2 ? 240 : 48 }, (_, i) => from + (i + 1) * half);
  const { pd = context.reserve, st } = context.outlook ?? {};
  return REGIONS.map((region) => {
    const points = new Map<number, Point>();
    for (const source of [st, pd]) {
      for (const p of source?.regions[region]?.intervals ?? []) points.set(Date.parse(p.ts), p);
    }
    const series = stamps.map((t) => points.get(t));
    const margins = series.map(margin);
    const lowest = margins.reduce<number>(
      (ix, m, i) => (m != null && (ix < 0 || m < margins[ix]!) ? i : ix),
      -1,
    );
    const worst = Math.max(...series.map((p) => p?.lorCondition ?? -1));
    const count = margins.filter((m) => m != null).length;
    return { region, series, stamps, margins, lowest, worst, count };
  }).sort(
    (a, b) => b.worst - a.worst || (a.margins[a.lowest] ?? Infinity) - (b.margins[b.lowest] ?? Infinity),
  );
}

interface Window {
  region: Region;
  start: number;
  end: number;
  score: number;
  title: string;
  detail: string;
  demandChange?: number;
  metric: 'demand' | 'wind' | 'solar';
  ts: string;
  significant: boolean;
}

export function sensitivePeriods(regions: ReturnType<typeof outlook>, range: number) {
  const events: Window[] = [];
  for (const { region, series, stamps } of regions) {
    const peak = Math.max(0, ...series.map((p) => p?.demandPoe50Mw ?? 0));
    if (!peak) continue;
    for (const [i, p] of series.entries()) {
      if (!p || p.demandPoe50Mw == null || p.solarUigfMw == null || p.windUigfMw == null) continue;
      const reserve = margin(p);
      const proximity = reserve == null ? 0 : 1 / (1 + Math.max(0, reserve) / (0.1 * peak));
      const reliance = (p.solarUigfMw + p.windUigfMw) / peak;
      const low = p.demandPoe50Mw / peak < 0.22;
      const common = { region, end: stamps[i], ts: p.ts };
      if (low || reliance > 0.6)
        events.push({
          ...common,
          start: stamps[i] - half,
          metric: 'demand',
          title: low ? 'Low grid demand' : 'Strong reliance on wind and solar',
          detail: `Demand is forecast at ${mw(p.demandPoe50Mw)} with ${mw(p.windUigfMw + p.solarUigfMw)} of wind and utility solar available. ${low ? 'Extra rooftop production could lower grid demand further.' : 'Lower renewable output would increase the need for other supply.'}`,
          score: (low ? 0.19 : 0.1) * reliance + 0.04 * proximity,
          significant: low,
        });
      for (const length of [1, 2, 4]) {
        const q = series[i - length];
        if (
          !q ||
          series
            .slice(i - length, i)
            .some((v) => v?.demandPoe50Mw == null || v.windUigfMw == null || v.solarUigfMw == null)
        )
          continue;
        const demand = p.demandPoe50Mw - q.demandPoe50Mw!;
        const wind = p.windUigfMw - q.windUigfMw!;
        const solar = p.solarUigfMw - q.solarUigfMw!;
        const residual = demand - wind - solar;
        const size = Math.max(Math.abs(residual), Math.abs(wind), Math.abs(solar), Math.abs(demand));
        if (size < 1) {
          if (length === 4 && range === 0)
            events.push({
              ...common,
              start: stamps[i - length],
              metric: 'demand',
              title: 'Steady demand and renewable availability',
              detail: `Grid demand is ${mw(p.demandPoe50Mw)} with ${mw(p.windUigfMw + p.solarUigfMw)} of wind and solar available. Lower output would raise demand for other supply.`,
              score: 0.0001 * (1 + reliance + proximity),
              significant: false,
            });
          continue;
        }
        const metric =
          Math.abs(wind) > Math.max(Math.abs(solar), Math.abs(demand))
            ? 'wind'
            : Math.abs(solar) > Math.abs(demand)
              ? 'solar'
              : 'demand';
        const change = metric === 'wind' ? wind : metric === 'solar' ? solar : demand;
        const subject = {
          wind: 'Wind availability',
          solar: 'Utility solar availability',
          demand: 'Grid demand',
        }[metric];
        const score = (size / peak) * (1 + 1 / length) * (1 + 0.4 * reliance + 0.5 * proximity);
        events.push({
          ...common,
          start: stamps[i - length],
          score,
          metric,
          demandChange: demand,
          significant: size / peak >= 0.35 || (reserve != null && reserve < 0),
          title: `${subject} ${change > 0 ? 'rises' : 'falls'} by ${mw(Math.abs(change))}`,
          detail: `Demand after available wind and utility solar changes by ${mw(residual, true)}. ${change > 0 && metric !== 'demand' ? 'A slower rise would leave more demand for other generators.' : residual > 0 ? 'Other supply or imports may need to increase over this period.' : 'Other generators may need to reduce output or export more.'}`,
        });
      }
    }
  }
  const selected: Window[] = [];
  for (const e of events.sort((a, b) => b.score - a.score)) {
    if (range === 2 && !e.significant) continue;
    if (
      selected.some(
        (s) => s.region === e.region && s.start <= e.end + 2 * half && s.end >= e.start - 2 * half,
      )
    )
      continue;
    if (selected.some((s) => s.start < e.end && s.end > e.start)) continue;
    selected.push(e);
    if (selected.length === (range === 0 ? 3 : 2)) break;
  }
  return selected;
}

export function rampContext(event: Window, context: SystemContext) {
  if (event.metric !== 'demand' || event.demandChange == null) return null;
  const { index } = tradingSlot(event.ts);
  const start = index - (event.end - event.start) / half;
  if (start < 0) return null;
  const sample = (context.recentDemand?.[event.region] ?? []).flatMap((values) => {
    const change = diff(values[index], values[start]);
    return change == null ? [] : [Math.abs(change)];
  });
  if (sample.length < 20) return null;
  const bigger = sample.filter((change) => change >= Math.abs(event.demandChange!)).length;
  return `${bigger} of ${sample.length} recent days had a demand change this large or larger at this time.`;
}

export function noticeUpdates(context: SystemContext, now: number) {
  const items = context.notices ?? [];
  const superseded = new Set(items.flatMap((n) => n.references));
  return items
    .filter(
      (n) =>
        !superseded.has(n.id) &&
        now - Date.parse(n.issuedAt) <= 24 * 60 * 60 * 1000 &&
        /reserve|LOR[123]?\b|minimum (system )?load|MSL|reclassif|contingency|network/i.test(
          n.type + ' ' + n.title,
        ),
    )
    .slice(0, 3);
}
