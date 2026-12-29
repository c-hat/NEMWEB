import type { CurrentForecastProp } from './chartData';
import type { Metric } from './data';
import type { LivePoint } from './live';
import type { Timeline } from './recordTimeline';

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
  timeline?: Timeline;
  date: string;
  reference: Reference;
  current?: Current;
  through?: string;
  metric: 'demand' | 'rooftopPv';
}
type Channel = 'poe50' | 'forecastLine' | 'live' | 'actual';
export interface RecordEvent {
  rule: string;
  strength: number;
  earlier?: { amount: string; run: string };
  memory?: {
    state: 'revised' | 'awaiting' | 'missed' | 'pending' | 'tracking';
    run: string;
    result?: string;
    difference?: string;
    progress?: { start: number; end: number; actual: boolean }[];
  };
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

const whole = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 0 });
const fractional = new Intl.NumberFormat('en-AU', { maximumFractionDigits: 3 });
const mw = (v: number) => (Math.abs(v) < 1 ? fractional : whole).format(v) + ' MW';
const duration = (n: number) => n % 2 ? (n === 1 ? '30 min' : Math.floor(n / 2) + ' h 30 min') : n / 2 + ' h';
const dateFormat = new Intl.DateTimeFormat('en-AU', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
export const dateLabel = (d: string) => dateFormat.format(new Date(d));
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
      rule: key, strength: low ? -value : value,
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
        rule: t.key, strength: count,
        channel, start, end, pivot: end, value: values[end]!, title, detail, summary,
        major: false, trackerOnly: true, amount: duration(count) + ' ' + label,
        period: { key: t.key, statistical: t.stat, threshold: label, length: duration(count), previous },
      });
    }
  }
  return results.sort((a, b) => Number(!!b.source) - Number(!!a.source) ||
    Number(b.major) - Number(a.major) || Number(!!b.summary) - Number(!!a.summary));

}

type Earlier = { event: RecordEvent; run: string };

// Replay runs separately. A later revision must never complete a ramp or
// extend a run in an earlier forecast. Prefer the newer run on equal scores.
function strongestForecasts(c: Comparison, baseline: Reading[], now: number) {
  const strongest = new Map<string, Earlier>();
  function consider(values: Reading[], run: string, channel: Channel) {
    for (const e of compareSeries(c, values, channel)) {
      if (!(e.major || (e.period && e.summary))) continue;
      const prior = strongest.get(e.rule);
      if (!prior || e.strength >= prior.event.strength)
        strongest.set(e.rule, { event: e, run });
    }
  }
  consider(baseline, 'Day ahead', 'poe50');
  for (const { issued, available, values } of c.timeline?.runs ?? []) {
    if (available > now) continue;
    const clock = new Date(issued + 36_000_000).toISOString().slice(11, 16);
    consider(values, clock + ' run', 'forecastLine');
  }
  return strongest;
}

function retainedPoint({ event: e, run }: Earlier, finished: boolean, values: Reading[]): RecordEvent {
  // Compare the same target and, for a ramp, the same start and end.
  const start = e.ramp ? e.start : e.pivot;
  const complete = !values.slice(start, e.pivot + 1).includes(null);
  const previous = e.rule === 'low' || e.ramp === 'fall' ? -e.strength : e.strength;
  const result = complete ? values[e.pivot]! - (e.ramp ? values[start]! : 0) : null;
  const delta = result == null ? null : result - previous;
  const state = finished ? (complete ? 'missed' : 'awaiting') : (complete ? 'revised' : 'pending');
  const summary = state === 'missed' ? 'Forecast missed' : state === 'awaiting' ? 'Awaiting actuals'
    : state === 'pending' ? 'Awaiting update' : delta! < 0 ? 'Revised down' : 'Revised up';
  return {
    ...e, start, end: e.pivot, summary,
    memory: {
      state, run, result: result == null ? undefined : mw(result),
      difference: delta == null ? undefined : (delta < 0 ? '−' : '+') + mw(Math.abs(delta)),
    },
  };
}

function retainedPeriod({ event: e, run }: Earlier, threshold: Threshold,
                        actual: Reading[], future: Reading[], elapsed: number): RecordEvent {
  // Progress belongs to the original window. Keep the observed and projected
  // parts visually distinct and never rank their combination as an actual.
  const progress: NonNullable<RecordEvent['memory']>['progress'] = [];
  let missing = false, longest = 0, count = 0;
  for (let i = e.start; i <= e.end; i++) {
    const past = i < elapsed;
    const v = past ? actual[i] : future[i];
    if (v == null) missing = true;
    if (v == null || !(threshold.below ? v < threshold.mw : v > threshold.mw)) {
      count = 0;
      continue;
    }
    longest = Math.max(longest, ++count);
    const last = progress.at(-1);
    if (last && last.end === i - 1 && last.actual === past) last.end = i;
    else progress.push({ start: i, end: i, actual: past });
  }
  const complete = e.end < elapsed;
  const state = complete ? (missing ? 'awaiting' : 'missed') : missing ? 'pending'
    : longest < e.strength ? 'revised' : 'tracking';
  const summary = state === 'awaiting' ? 'Awaiting actuals' : state === 'missed' ? 'Forecast missed'
    : state === 'pending' ? 'Awaiting update' : state === 'tracking' ? 'In progress'
    : longest ? 'Shorter duration' : 'Revised away';
  return { ...e, summary, memory: { state, run, progress,
    result: missing ? undefined : longest ? duration(longest) : 'No crossing' } };
}

function liveEvents(c: Comparison, metric: Metric, now: number, elapsed: number,
                    actual: Reading[], future: Reading[], fallback: Reading[]) {
  const earlier = strongestForecasts(c, metric.poe50, now);
  const measured = compareSeries(c, actual, c.metric === 'demand' ? 'actual' : 'live');
  const forecast = compareSeries(c, future, 'forecastLine');
  const backup = compareSeries(c, fallback, 'poe50');
  const active = [...measured, ...forecast, ...backup];
  const events: RecordEvent[] = [];
  const keys = new Set([...earlier.keys(), ...active.filter(e => e.summary).map(e => e.rule)]);
  for (const key of keys) {
    const prior = earlier.get(key);
    const observed = measured.find(e => e.rule === key && e.summary);
    const latest = forecast.find(e => e.rule === key && e.summary);
    const dayAhead = backup.find(e => e.rule === key && e.summary);
    const current = latest?.major && !observed?.major ? latest : observed ?? latest ?? dayAhead;
    if (!prior) {
      if (current) events.push(current);
      continue;
    }
    const e = prior.event;
    const finished = e.pivot < elapsed;
    const previous = { amount: e.period?.length ?? e.amount, run: prior.run };
    if (e.period) {
      const settled = finished && !actual.slice(e.start, e.end + 1).includes(null);
      if (observed && (settled || observed.strength >= e.strength)) {
        events.push({ ...observed, earlier: previous });
      } else if (latest && latest.strength >= e.strength) {
        events.push(latest);
      } else if (!latest && dayAhead && e.channel === 'poe50' && dayAhead.strength >= e.strength) {
        events.push(dayAhead);
      } else {
        const threshold = c.reference.thresholds.find(t => t.key === key)!;
        events.push(retainedPeriod(prior, threshold, actual, future, elapsed));
      }
    } else if (observed?.major) {
      events.push({ ...observed, earlier: previous });
    } else if (latest?.major) {
      events.push(latest.strength < e.strength ? { ...latest, earlier: previous } : latest);
    } else if (dayAhead?.major && e.channel === 'poe50') {
      events.push(dayAhead);
    } else {
      events.push(retainedPoint(prior, finished, finished ? actual : future));
    }
  }
  // Ordinary crossings are still available on inspection.
  return events.concat(active.filter(e => !e.summary && !keys.has(e.rule)));
}

export function buildHighlights(
  c: Comparison, metric: Metric, now: number, live: boolean, stale: boolean,
  latest?: CurrentForecastProp, pv?: LivePoint[],
): Highlights {
  const times = metric.intervals.map(t => Date.parse(t));
  const midnight = Date.parse(c.date + 'T00:00:00+10:00');
  if (times.length !== 48 || times.some((t, i) => t !== midnight + (i + 1) * 1_800_000))
    return { events: [], original: [], awaiting: [] };
  if (!live || now >= midnight + 86_400_000) {
    const actual = times.map((_, i) => c.reference.excluded.includes(i) ? null : metric.actual[i] ?? null);
    return { events: compareSeries(c, actual, 'actual'), original: [], awaiting: [] };
  }
  const observed = new Map(pv?.map(p => [Date.parse(p.ts), p.value]));
  // The archive and live file are published independently. An older live
  // file must not look like a downward revision of a newer archived run.
  const issued = latest?.issuedAt ? Date.parse(latest.issuedAt) : NaN;
  const behind = c.timeline?.runs.some(run => run.available <= now && run.issued > issued);
  const updated = new Map(latest?.intervals.map((t, i) => [Date.parse(t), latest.poe50[i]]));
  const actual = times.map((t, i) => {
    if (t > now || c.reference.excluded.includes(i)) return null;
    return c.timeline?.actual[i] ?? (c.metric === 'rooftopPv' ? observed.get(t) ?? null : null);
  });
  const future = times.map(t => !stale && !behind && t > now ? updated.get(t) ?? null : null);
  const fallback = times.map((t, i) => t > now && future[i] == null ? metric.poe50[i] ?? null : null);
  return {
    events: liveEvents(c, metric, now, times.filter(t => t <= now).length, actual, future, fallback),
    original: compareSeries(c, metric.poe50, 'poe50').filter(e => e.major),
    awaiting: times.flatMap((t,i) => t <= now && actual[i] == null ? [i] : []),
  };
}

export function atMinute(events: RecordEvent[], t: number) {
  const slot = Math.ceil(t / 30) - 1;
  // A withdrawn forecast is inspected on its hollow marker, span or row.
  // Hovering the current curve should still show the values under the cursor.
  return events.filter(e => !e.memory && slot >= e.start && slot <= e.end)
    .sort((a,b) => Number(b.major) - Number(a.major) || Number(!!b.summary) - Number(!!a.summary));
}
