import { describe, expect, it } from 'vitest';
import { REGIONS } from './data';
import { buildLiveOnlyDayData } from './liveDay';
import { recordTimeline, snapshotRuns, type Timeline } from './recordTimeline';
import { buildHighlights, type Comparison } from './records';
import type { Archive, Series } from './diagnostics';

const date = '2026-12-29';
const metric = buildLiveOnlyDayData(date).regions.NSW1.demand;
const start = Date.parse(date + 'T00:00:00+10:00');
const at = (hour: number) => start + hour * 3_600_000;
const iso = (hour: number) => new Date(at(hour)).toISOString();
const readings = (first: number, ...values: number[]) => {
  const series: Series = Array(48).fill(null);
  series.splice(first, values.length, ...values);
  return series;
};

function setup() {
  const timeline: Timeline = { actual: readings(0), runs: [] };
  const c: Comparison = {
    date, metric: 'demand', timeline, reference: {
      since: '2025-05-12', days: 590, yearDays: 361, season: 'Summer', allowance: 150, excluded: [],
      rules: { high: { record: { value: 33645, date: '2026-01-07' } } }, thresholds: [],
    },
  };
  const show = (hour: number, poe50: Series = [], stale = false) =>
    buildHighlights(c, metric, at(hour), true, stale, { issuedAt: null, intervals: metric.intervals, poe50 }).events;
  const add = (hour: number, values: Series) =>
    timeline.runs.push({ issued: at(hour), available: at(hour), values });
  return { c, timeline, show, add };
}

describe('live record history', () => {
  it('replays the strongest 29 December peak, comparing revisions and actuals at 18:00', () => {
    const { c, timeline, show, add } = setup();
    add(16, readings(35, 33662));
    add(16.5, readings(35, 33790, 33774));
    add(17, readings(35, 33571, 33782));
    add(19, readings(39, 36000));
    const revised = readings(35, 32580, 32687, 32758);
    expect(show(17, readings(35, 33571, 33782))).toMatchObject([{
      pivot: 36, earlier: { amount: '33,790 MW', run: '16:30 run' },
    }]);
    expect(show(17.75, revised)).toMatchObject([{
      pivot: 35, value: 33790, summary: 'Revised down',
      memory: { run: '16:30 run', result: '32,580 MW', difference: '−1,210 MW' },
    }]);
    expect(show(17.75, revised, true)[0].memory?.state).toBe('pending');
    expect(show(17.75)[0].memory?.state).toBe('pending');
    const lagging = { issuedAt: iso(16), intervals: metric.intervals, poe50: revised };
    expect(buildHighlights(c, metric, at(17.75), true, false, lagging).events[0].memory?.state).toBe('pending');
    expect(show(18, revised)[0].memory?.state).toBe('awaiting');
    timeline.actual[35] = 32493;
    expect(show(18.25)).toMatchObject([{
      summary: 'Forecast missed', memory: { result: '32,493 MW', difference: '−1,297 MW' },
    }]);
    timeline.actual[35] = 33800;
    expect(show(18.25)).toMatchObject([{ channel: 'actual', value: 33800, earlier: { amount: '33,790 MW' } }]);
    expect(show(18.25)[0].memory).toBeUndefined();
    expect(show(24)).toEqual([]);
    expect(buildHighlights(c, metric, at(18), false, false).events).toEqual([]);
  });

  it('uses the lowest forecast for minima and compares like-for-like ramp endpoints', () => {
    const { c, add, show } = setup();
    c.reference.rules = {
      low: { record: { date, value: 1000 } },
      up1: { record: { date, value: 10000 } },
    };
    add(10, readings(24, 900, 5000, 12000));
    add(11, readings(24, 950, 5000, 11500));
    const events = show(12, readings(24, 1500, 5500, 9000));
    expect(events.find(e => e.rule === 'low')).toMatchObject({ summary: 'Revised up', value: 900 });
    expect(events.find(e => e.rule === 'up1')).toMatchObject({
      amount: '+11,100 MW in 1 h', memory: { result: '7,500 MW', difference: '−3,600 MW' },
    });
    expect(show(12, readings(24, 1500)).find(e => e.rule === 'up1')?.memory?.state).toBe('pending');
  });

  it('keeps the widest qualifying span and separates observed progress from the current projection', () => {
    const { c, timeline, show, add } = setup();
    c.reference.rules = {};
    c.reference.thresholds = [{
      key: 'above33000', mw: 33000, below: false, stat: false, days: 2, last: null, top: [4, 3],
    }];
    add(16, readings(34, 33500, 33600, 33400, 33300));
    add(17, readings(35, 33500, 33100, 32900));
    timeline.actual[34] = 33400;
    const current = readings(35, 33500, 33100, 32900);
    expect(show(17.5, current)).toMatchObject([{
      start: 34, end: 37, period: { length: '2 h' },
      memory: { state: 'revised', result: '1 h 30 min', progress: [
        { start: 34, end: 34, actual: true }, { start: 35, end: 36, actual: false },
      ] },
    }]);
    expect(show(18, current)[0].memory?.state).toBe('pending');
    expect(show(19)[0].memory?.state).toBe('awaiting');
    timeline.actual = readings(34, 32500, 31500, 32500, 32000);
    expect(show(19)[0].memory?.state).toBe('missed');
    timeline.actual = readings(34, 33300, 33600, 33500, 33100);
    expect(show(19)).toMatchObject([{ channel: 'actual', period: { length: '2 h' } }]);
  });

  it('requires five regions, ignores late intervals and isolates archived days', () => {
    const byRegion = Object.fromEntries(REGIONS.map(code => [code, readings(33, 6400, 6500)]));
    byRegion.TAS1[34] = null;
    const archive: Archive = {
      tradingDate: date, updatedAt: iso(17), observations: { demand: Object.fromEntries(
        REGIONS.map(code => [code, { actual: byRegion[code] }])) },
      runs: [{ source: 'aemo', generatedAt: iso(17), runAt: iso(17.5), firstSeenAt: iso(17.1),
        series: { demand: byRegion } }],
    };
    const nem = recordTimeline(date, 'NEM', 'demand', archive, []);
    expect(nem.actual.slice(33, 35)).toEqual([32000, null]);
    expect(nem.runs[0].values.slice(33, 35)).toEqual([null, null]);
    expect(recordTimeline(date, 'VIC1', 'demand', archive, []).runs[0].values[34]).toBe(6500);
    expect(recordTimeline('2026-12-30', 'VIC1', 'demand', archive, []).runs).toEqual([]);
    const snapshot = { issuedAt: iso(16), regions: { VIC1: { intervals: [iso(18)], poe50: [10100] } } };
    const runs = snapshotRuns(date, { updatedAt: iso(16.1), regions: {},
      currentForecast: { demand: snapshot, rooftopPv: { issuedAt: null, regions: {} } } });
    expect(recordTimeline(date, 'VIC1', 'demand', undefined, runs).runs[0].values[35]).toBe(10100);
  });
});
