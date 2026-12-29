import type { CurrentForecastProp } from './chartData';
import type { Metric } from './data';
import type { LivePoint } from './live';

type Reading = number | null;
type Benchmark = { date: string; value: number; source?: string; archiveSince?: string };
type Rule = {
  record?: Benchmark; tracker?: Benchmark; breakOnly?: boolean;
  top?: number[]; fifthCount?: number; season?: number;
};
type Threshold = {
  key: string; mw: number; below: boolean; stat: boolean;
  days: number; last: string | null; top: number[]; counts?: Record<number, number>;
};
export interface Reference {
  since: string | null;
  days: number;
  yearDays: number;
  season: string;
  allowance: number;
  excluded: number[];
  rules: Record<string, Rule>;
  thresholds: Threshold[];
}
interface Current {
  changes: Record<string, Benchmark[]>;
  trackerChanges?: Record<string, Benchmark[]>;
  durations: Record<string, { date: string; slots: number }>;
}
type Regions<T> = Record<string, { demand: T; rooftopPv: T }>;
export type RecordDay = { tradingDate: string; regions: Regions<Reference> };
export type RecordHistory = { through: string; regions: Regions<Current> };
export interface Comparison {
  date: string;
  reference: Reference;
  current?: Current;
  through?: string;
  metric: 'demand' | 'rooftopPv';
}
type Channel = 'poe50' | 'forecastLine' | 'live' | 'actual';
export interface RecordEvent {
  channel: Channel;
  start: number;
  end: number;
  pivot: number;
  value: number;
  title: string;
  amount: string;
  detail: string[];
  benchmark?: { amount: string; date: string; gap: string; direction: string };
  widerRecord?: { label: string; amount: string };
  archiveSince?: string;
  period?: { key: string; statistical: boolean; threshold: string; length: string; previous?: string };
  history?: string[];
  major: boolean;
  ramp?: 'rise' | 'fall';
  summary?: string;
  trackerOnly: boolean;
  source?: string;
}
export interface Highlights {
  events: RecordEvent[];
  original: RecordEvent[];
  awaiting: number[];
}

const mw = (v: number) =>
  v.toLocaleString('en-AU', { maximumFractionDigits: Math.abs(v) < 1 ? 3 : 0 }) + ' MW';
const duration = (n: number) => n % 2 ? (n === 1 ? '30 min' : Math.floor(n / 2) + ' h 30 min') : n / 2 + ' h';
export const dateLabel = (d: string) => new Date(d).toLocaleDateString('en-AU', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
export const channelName: Record<Channel, string> = {
  actual: 'Actual', live: 'Provisional', forecastLine: 'Latest forecast', poe50: 'Day ahead',
};

export function nearRecord(value: number, record: number, low: boolean, allowance: number) {
  return low ? value <= record + Math.max(Math.abs(record) * 0.02, allowance)
    : value >= record * 0.98;
}

function ramp(values: Reading[], i: number, steps: number, sign: number) {
  if (i < steps || values.slice(i - steps, i + 1).includes(null)) return null;
  return sign * (values[i]! - values[i - steps]!);
}

function standing(changes: Benchmark[] | undefined, day: string, value: number, low: boolean, through?: string) {
  if (!Array.isArray(changes) || changes.some(b => !b || !Number.isFinite(b.value))) return [];
  const last = changes.at(-1);
  if (!last) return [];
  const beaten = changes.find(b => b.date > day && (low ? b.value < value : b.value > value));
  const latest = `${last.source ? 'Current record' : 'Current record*'} · ${mw(last.value)} · ${dateLabel(last.date)}`;
  if (beaten) return [`Surpassed ${dateLabel(beaten.date)}`, latest];
  if (last.value !== value) return [latest];
  return [through ? 'Still stands through ' + dateLabel(through) : 'Still stands'];
}

// Start, end and pivot are native half-hour indices. Never calculate on
// interpolated tooltip rows, or join a new forecast to a different run.
export function compareSeries(c: Comparison, values: Reading[], channel: Channel): RecordEvent[] {
  const ref = c.reference;
  const results: RecordEvent[] = [];
  const forecast = channel === 'poe50' || channel === 'forecastLine';
  const pv = c.metric === 'rooftopPv';
  const measure = pv ? 'Rooftop PV' : 'Demand';
  const yearStart = new Date(c.date);
  if (c.date.endsWith('-02-29')) yearStart.setUTCDate(28);
  yearStart.setUTCFullYear(yearStart.getUTCFullYear() - 1);
  const total = (Date.parse(c.date) - yearStart.getTime()) / 86_400_000;
  const coverage = `${ref.yearDays}/${total} days in 12 months`;
  for (const [key, rule] of Object.entries(ref.rules)) {
    const low = key === 'low';
    const steps = key.endsWith('1') ? 2 : key.endsWith('3') ? 6 : 0;
    const rise = key.startsWith('up');
    const direction = rise ? 'rise' : 'fall';
    const title = steps ? `${measure} ${direction}` : pv ? 'High rooftop PV' : low ? 'Low demand' : 'High demand';
    const points = steps ? values.map((_, i) => ramp(values, i, steps, rise ? 1 : -1)) : values;
    let pivot = -1;
    points.forEach((v, i) => {
      if (v !== null && (pivot < 0 || (low ? v < points[pivot]! : v > points[pivot]!))) pivot = i;
    });
    if (pivot < 0) continue;
    const value = Number(points[pivot]!.toFixed(4));
    if (steps && value <= 0) continue;
    const publishedNear = rule.record && nearRecord(value, rule.record.value, low, ref.allowance);
    const tracker = rule.tracker;
    const trackerBreak = tracker && (low ? value < tracker.value : value > tracker.value);
    const trackerNear = tracker && (rule.breakOnly ? channel === 'actual' && trackerBreak
      : nearRecord(value, tracker.value, low, ref.allowance));
    // One point, one marker. Prefer the broader comparison when both qualify.
    const old = publishedNear ? rule.record : trackerNear ? tracker : undefined;
    const major = !!old;
    const rank = rule.top && 1 + rule.top.filter(v => low ? v < value : v > value).length;
    const seasonal = rule.season != null && (low ? value <= rule.season : value >= rule.season);
    const ranked = rank != null && rank <= 5;
    if (!major && !ranked && !seasonal) continue;
    const detail: string[] = [];
    const season = ref.season.toLowerCase();
    if (seasonal) {
      const comparison = steps ? `Largest ${steps / 2} h ${direction} in ${season}`
        : `${low ? 'Lowest' : 'Highest'} ${season} ${pv ? 'PV output' : 'demand'}`;
      detail.push(value === rule.season ? 'Joint ' + comparison.toLowerCase() : comparison);
    }
    if (ranked) {
      const order = steps ? 'largest' : low ? 'lowest' : 'highest';
      const ordinal = ['First', 'Second', 'Third', 'Fourth', 'Fifth'][rank - 1];
      const placement = rank === 1 ? order : ordinal.toLowerCase() + '-' + order;
      const phrase = rule.top?.includes(value) ? 'joint ' + placement : placement;
      detail.push(phrase[0].toUpperCase() + phrase.slice(1) + ' in 12 months');
    }
    const amount = steps ? `${rise ? '+' : '−'}${mw(value)} in ${steps / 2} h` : mw(value);
    let start = pivot - steps, end = pivot;
    let summary = detail[0];
    let benchmark: RecordEvent['benchmark'];
    let history: string[] = [];
    if (old) {
      if (!steps) {
        const near = (i: number) => values[i] != null && (old === tracker && rule.breakOnly
          ? (low ? values[i]! < old.value : values[i]! > old.value)
          : nearRecord(values[i]!, old.value, low, ref.allowance));
        while (near(start - 1)) start--;
        while (near(end + 1)) end++;
      }
      const gap = value - old.value;
      const beaten = low ? gap < 0 : gap > 0;
      const gapLabel = gap === 0 ? 'Matches record' : gap < 0 ? 'Below record' : 'Above record';
      benchmark = {
        amount: mw(old.value), date: dateLabel(old.date), direction: gapLabel,
        gap: gap === 0 ? 'Equal' : mw(Math.abs(gap)),
      };
      summary = !gap ? 'Matches record' : !beaten
        ? `${benchmark.gap} ${gapLabel.toLowerCase()}`
        : forecast ? 'Forecast to break record' : channel === 'live' ? 'Possible new record' : 'New record';
      if (channel === 'actual') {
        const changes = old === tracker ? c.current?.trackerChanges?.[key] : c.current?.changes?.[key];
        if (beaten || !gap) history = standing(changes, c.date, value, low, c.through);
        else {
          const latest = Array.isArray(changes) && changes.at(-1);
          if (latest && Number.isFinite(latest.value) && latest.date > c.date)
            history.push(`Current record${latest.source ? '' : '*'} · ${mw(latest.value)} · ${dateLabel(latest.date)}`);
        }
        if (publishedNear && trackerBreak && !beaten && gap !== 0) {
          history.push('New tracker record*');
        }
      }
    }
    const widerRecord = old && old === tracker && rule.record?.source ? {
      label: rule.record.archiveSince ? 'AEMO archive high' : low ? 'AEMO low' : 'AEMO peak',
      amount: mw(rule.record.value),
    } : undefined;
    results.push({
      channel, start, end, pivot, value: values[pivot]!, major, title, detail, amount, summary, benchmark, history,
      ramp: steps ? direction : undefined,
      trackerOnly: !old?.source, source: old?.source, archiveSince: old?.archiveSince, widerRecord,
    });
  }

  for (const t of ref.thresholds) {
    const matches = (x: Reading) => x != null && (t.below ? x < t.mw : x > t.mw);
    const spans: [number, number][] = [];
    for (let i = 0; i < values.length; i++) {
      if (!matches(values[i])) continue;
      const start = i;
      while (i + 1 < values.length && matches(values[i + 1])) i++;
      spans.push([start, i]);
    }
    spans.sort(([a,b], [x,y]) => (y-x) - (b-a));
    for (const [start, end] of spans) {
      const count = end - start + 1;
      const rank = 1 + t.top.filter(n => n > count).length;
      const ties = t.counts?.[count] ?? t.top.filter(n => n === count).length;
      const unusual = rank + ties <= 5;
      const rare = t.days < 5;
      const label = `${t.below ? 'below' : 'above'} ${mw(t.mw)}`;
      const title = t.stat ? (pv ? 'Sustained PV' : t.below ? 'Sustained low demand' : 'Sustained high demand')
        : `${pv ? 'PV' : 'Demand'} milestone`;
      const latest = c.current?.durations?.[t.key];
      const detail = [`${t.days} prior crossing ${t.days === 1 ? 'day' : 'days'} · ${coverage}`];
      if (ties) detail.push(`Same duration on ${ties} earlier ${ties === 1 ? 'day' : 'days'}`);
      if (t.last) detail.push(`Last seen ${dateLabel(t.last)}`);
      const previous = t.top.length ? duration(t.top[0]) : undefined;
      if (latest && latest.date > c.date) detail.push(`Later run · ${duration(latest.slots)} · ${dateLabel(latest.date)}`);
      const order = ['longest', 'second-longest', 'third-longest', 'fourth-longest', 'fifth-longest'][rank - 1];
      const placement = ties ? 'Joint ' + order : order && order[0].toUpperCase() + order.slice(1);
      const summary = start === spans[0][0] && (rare || unusual)
        ? rare ? 'Rare crossing' : `${placement} in 12 months` : undefined;
      results.push({
        channel, start, end, pivot: end, value: values[end]!, title, detail, summary,
        major: false, trackerOnly: true, amount: duration(count) + ' ' + label,
        period: { key: t.key, statistical: t.stat, threshold: label, length: duration(count), previous },
      });
    }
  }
  return results.sort((a, b) => Number(!!b.source) - Number(!!a.source) ||
    Number(b.major) - Number(a.major) || Number(!!b.summary) - Number(!!a.summary));

}

export function buildHighlights(
  c: Comparison, metric: Metric, now: number, live: boolean, stale: boolean,
  latest?: CurrentForecastProp, pv?: LivePoint[],
): Highlights {
  const times = metric.intervals.map(t => Date.parse(t));
  const midnight = Date.parse(c.date + 'T00:00:00+10:00');
  if (times.length !== 48 || times.some((t, i) => t !== midnight + (i + 1) * 1_800_000))
    return { events: [], original: [], awaiting: [] };
  const observed = new Map(pv?.map(p => [Date.parse(p.ts), p.value]));
  const updated = new Map(latest?.intervals.map((t, i) => [Date.parse(t), latest.poe50[i]]));
  const actual = times.map((t, i) => {
    if (c.reference.excluded.includes(i)) return null;
    if (!live) return metric.actual[i] ?? null;
    return c.metric === 'rooftopPv' && t <= now ? observed.get(t) ?? null : null;
  });
  const future = times.map(t => live && !stale && t > now ? updated.get(t) ?? null : null);
  const fallback = times.map((t, i) => live && t > now && future[i] == null ? metric.poe50[i] ?? null : null);
  const events = compareSeries(c, actual, live ? 'live' : 'actual');
  if (live) events.push(...compareSeries(c, future, 'forecastLine'), ...compareSeries(c, fallback, 'poe50'));
  return {
    events,
    original: compareSeries(c, metric.poe50, 'poe50').filter(e => e.major),
    awaiting: times.flatMap((t,i) => live && t <= now && actual[i] == null ? [i] : []),
  };
}

export function atMinute(events: RecordEvent[], t: number) {
  const slot = Math.ceil(t / 30) - 1;
  return events.filter(e => slot >= e.start && slot <= e.end)
    .sort((a,b) => Number(b.major) - Number(a.major) || Number(!!b.summary) - Number(!!a.summary));
}
