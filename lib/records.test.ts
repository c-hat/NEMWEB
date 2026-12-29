import { describe, expect, it } from 'vitest';
import { buildLiveOnlyDayData } from './liveDay';
import { atMinute, buildHighlights, compareSeries, nearRecord, type Comparison } from './records';

const date = '2026-01-27';
const record = { date: '2024-01-01', value: 10000, source: 'https://www.aemo.com.au/' };
function comparison(): Comparison {
  return {
    date, metric: 'demand',
    reference: {
      rules: { high: { record } }, thresholds: [], season: 'Summer', since: '2024-12-01',
      days: 401, yearDays: 365, allowance: 25, excluded: [],
    },
  };
}

describe('tracker comparisons', () => {
  it('marks the 7 January tracker high before 330 days without claiming the AEMO peak', () => {
    const c = comparison();
    c.date = '2026-01-07';
    const tracker = { date: '2025-07-01', value: 33100 };
    const peak = { ...record, date: '2009-01-29', value: 35796 };
    c.reference.rules.high = { record: peak, tracker, breakOnly: true };
    c.current = {
      changes: { high: [peak] }, durations: {},
      trackerChanges: { high: [tracker, { date: c.date, value: 33645 }] },
    };
    const [event] = compareSeries(c, [33099, 33645, 33100], 'actual');
    expect(event).toMatchObject({
      title: 'High demand', major: true, trackerOnly: true, summary: 'New record',
      start: 1, end: 1, history: ['Still stands'],
      benchmark: { amount: '33,100 MW', gap: '545 MW' },
      widerRecord: { label: 'AEMO peak', amount: '35,796 MW' },
    });
    expect(compareSeries(c, [33100], 'actual')).toEqual([]);
    expect(compareSeries(c, [33645], 'forecastLine')).toEqual([]);
    c.reference.rules.high.breakOnly = false;
    expect(compareSeries(c, [33099], 'forecastLine')[0].trackerOnly).toBe(true);
    const both = compareSeries(c, [35800], 'actual');
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ trackerOnly: false, benchmark: { amount: '35,796 MW' } });
  });

  it('identifies calculated PV archive highs separately from published records', () => {
    const c = comparison();
    c.metric = 'rooftopPv';
    c.reference.rules.high.record = { ...record, value: 3670.717, archiveSince: '2018-03' };
    expect(compareSeries(c, [3818.713], 'actual')[0]).toMatchObject({
      title: 'High rooftop PV', archiveSince: '2018-03', trackerOnly: false,
      benchmark: { amount: '3,671 MW', gap: '148 MW' },
    });
  });

  it('uses an inclusive one-sided margin for positive, zero and negative records', () => {
    const forecast = (value: number) => compareSeries(comparison(), [value], 'forecastLine')[0];
    expect(forecast(9799)).toBeUndefined();
    expect(forecast(9800)).toMatchObject({
      title: 'High demand', amount: '9,800 MW', summary: '200 MW below record', trackerOnly: false,
    });
    expect(forecast(10000).summary).toBe('Matches record');
    expect(forecast(10500).summary).toBe('Forecast to break record');
    expect(forecast(10500).benchmark).toMatchObject({ direction: 'Above record', gap: '500 MW' });
    expect(nearRecord(5, -20, true, 25)).toBe(true);
    expect(nearRecord(-200, -20, true, 25)).toBe(true);
    expect(nearRecord(6, -20, true, 25)).toBe(false);
    expect(nearRecord(0, 0, true, 0)).toBe(true);
    expect(nearRecord(1020, 1000, true, 1)).toBe(true);
  });

  it('combines daily ranks and seasonal results, including ties', () => {
    const c = comparison();
    c.reference.rules = { low: { top: [-80, -70, -60, -50, -40], season: -40 } };
    expect(compareSeries(c, [-39], 'actual')).toEqual([]);
    const events = compareSeries(c, [-39, -40, -40], 'actual');
    expect(events).toHaveLength(1);
    expect(events[0].summary).toBe('Joint lowest summer demand');
    expect(events[0].detail).toContain('Joint fifth-lowest in 12 months');
  });

  it('uses neutral seasonal comparisons and keeps tracker scope separate from the description', () => {
    const c = comparison();
    c.reference.rules = { up1: { season: 3700 } };
    expect(compareSeries(c, [24838, 26000, 28812], 'actual')[0]).toMatchObject({
      title: 'Demand rise', amount: '+3,974 MW in 1 h', trackerOnly: true,
      summary: 'Largest 1 h rise in summer',
    });
  });

  it('keeps ramps within an unbroken run and points at its end', () => {
    const c = comparison();
    c.reference.rules = { down3: { record: { ...record, value: 10 } } };
    const values = [10, 80, 100, 90, 40, 20, 0];
    const events = compareSeries(c, values, 'actual');
    expect(events[0]).toMatchObject({ start: 0, end: 6, pivot: 6, value: 0 });
    expect(atMinute(events, 120)[0]).toMatchObject({ title: 'Demand fall', amount: '−10 MW in 3 h' });
    expect(compareSeries(c, [10, 80, 100, null, 40, 20, 0], 'actual')).toEqual([]);
  });

  it('demotes a sixth common crossing, counts tied days, and keeps exceptional durations', () => {
    const c = comparison();
    const threshold = { key: 'below0', mw: 0, below: true, stat: false,
      days: 4, last: '2025-01-01', top: [1, 1, 1, 1] };
    c.reference.thresholds.push(threshold);
    const run = () => compareSeries(c, [-2, null, -1], 'actual');
    expect(run()[0].summary).toContain('Rare crossing');
    threshold.days++;
    threshold.top.push(1);
    expect(run()).toHaveLength(2);
    expect(run()[0].summary).toBeUndefined();
    expect(run()[0].detail).toContain('Same duration on 5 earlier days');
    const [event] = compareSeries(c, [-1, -1, -1, -1, 0], 'actual');
    expect(event.amount).toBe('2 h below 0 MW');
    expect(event.trackerOnly).toBe(true);
  });

  it('retains a past record after it was surpassed, independent of later history', () => {
    const c = comparison();
    const earlier = compareSeries(c, [10500], 'actual')[0];
    c.current = { changes: { high: [
      { date, value: 10500 }, { date: '2026-02-01', value: 10600 }, { date: '2026-06-02', value: 10700 },
    ] }, durations: {} };
    const [event] = compareSeries(c, [10500], 'actual');
    expect(event.title).toBe(earlier.title);
    expect(event.history).toContain('Surpassed 1 Feb 2026');
    expect(event.history?.join(' ')).toContain('10,700 MW');
  });

  it('transitions to comparable observations and preserves a missed original forecast', () => {
    const c = comparison();
    const m = buildLiveOnlyDayData(date).regions.VIC1.demand;
    const ts = m.intervals[0], t = Date.parse(ts);
    m.poe50[0] = 9900;
    const latest = { intervals: [ts], poe50: [9650], issuedAt: null };
    const before = (stale = false) => buildHighlights(c, m, t - 300000, true, stale, latest);
    expect(before().events[0]).toMatchObject({
      summary: 'Revised down', memory: { run: 'Day ahead', result: '9,650 MW', difference: '−250 MW' },
    });
    expect(before().original[0].summary).toBe('100 MW below record');
    expect(before(true).events[0].channel).toBe('poe50');
    latest.poe50[0] = 10500;
    expect(before().events[0].channel).toBe('forecastLine');
    const ended = () => buildHighlights(c, m, t, true, false, latest, [{ ts, value: 10500 }]);
    expect(ended().events[0].summary).toBe('Awaiting actuals');
    expect(ended().awaiting).toEqual([0]);
    c.metric = 'rooftopPv';
    expect(ended().events[0].channel).toBe('live');
    m.actual[0] = 9500;
    expect(buildHighlights(c, m, t, false, false)).toEqual({ events: [], original: [], awaiting: [] });
    m.actual[0] = 10500;
    expect(buildHighlights(c, m, t, false, false).events[0].channel).toBe('actual');
    c.reference.excluded.push(0);
    expect(buildHighlights(c, m, t, false, false).events).toEqual([]);
    c.date = '2026-01-28';
    expect(before().events).toEqual([]);
  });
});
