import { describe, it, expect, vi, afterEach } from 'vitest';
import { evolution, grid, half, profile, tradingSlot, type Archive } from './diagnostics';
import { noticeUpdates, outlook, sensitivePeriods, type Point } from './outlook';
import { buildLiveOnlyDayData } from './liveDay';
import type { SystemContext } from './systemContext';

const day = '2026-12-06';
const start = Date.parse(day + 'T00:00:00+10:00');
function point(i: number): Point {
  return {
    ts: new Date(start + (i + 1) * half).toISOString(),
    maxSpareCapacityMw: 1500,
    lor1Mw: 510,
    surplusReserveMw: 200,
    lorCondition: 0,
    demandPoe50Mw: 3000 + 30 * i,
    windUigfMw: 500 + 200 * Math.sin(i / 3),
    solarUigfMw: Math.max(0, 1000 - 100 * Math.abs(i - 24)),
  };
}
function context(intervals: Point[]) {
  return { reserve: { regions: { NSW1: { intervals } } } } as unknown as SystemContext;
}

afterEach(() => vi.useRealTimers());
describe('shift decisions', () => {
  it('keeps routine sensitivity periods distinct and separate from reserve warnings', () => {
    const points = grid.map(point);
    const data = context(points);
    const events = sensitivePeriods(outlook(data, 0, start), 0);
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events.length).toBeLessThanOrEqual(3);
    for (const a of events)
      for (const b of events) if (a !== b) expect(a.end < b.start || a.start > b.end).toBe(true);
    points[12] = { ...points[12], lorCondition: 1, lor1Mw: 1600 };
    const [focus] = outlook(data, 0, start);
    expect([focus.region, focus.worst, focus.lowest, focus.margins[12]]).toEqual(['NSW1', 1, 12, -100]);
  });

  it('uses PD at overlap, ST for later coverage and leaves holes unknown', () => {
    const data = context([point(0)]);
    data.outlook = { st: context([{ ...point(0), lor1Mw: 990 }, point(2), point(48)]).reserve };
    expect(outlook(data, 0, start)[0].margins.slice(0, 3)).toEqual([990, null, 990]);
    expect(outlook(data, 1, start)[0].count).toBe(1);
    expect(outlook(data, 2, start)[0].count).toBe(0);
  });

  it('keeps a cancellation instead of resurfacing the original notice', () => {
    const data = context([]);
    const n = {
      id: '147543',
      type: 'RECLASSIFY CONTINGENCY',
      title: 'Risk',
      issuedAt: new Date(start).toISOString(),
      references: [],
    };
    data.notices = [{ ...n, id: '147545', title: 'Cancellation', references: [n.id] }, n];
    expect(noticeUpdates(data, start).map((x) => x.id)).toEqual(['147545']);
  });

  it('reproduces the NSW 01:30 sequence, splitting gaps and excluding the 01:02 update', () => {
    vi.useFakeTimers().setSystemTime(start + 48 * half);
    const runs = [7318, 7328, 7318, 7365].map((value, i) => ({
      source: 'demand',
      runAt: new Date(start + i * half).toISOString(),
      generatedAt: new Date(start + (i - 1) * half + 2 * 60000).toISOString(),
      firstSeenAt: new Date().toISOString(),
      series: { demand: { NSW1: [null, null, value] } },
    }));
    const archive: Archive = { tradingDate: day, updatedAt: '', observations: {}, runs };
    const result = () => evolution(profile(day, 'NSW1', 'demand', null, null, archive), 2);
    expect(
      result()
        .rows.slice(-3)
        .map((r) => r.value),
    ).toEqual([7318, 7328, 7318]);
    expect(result().late).toHaveLength(1);
    runs.splice(1, 1);
    expect(
      result()
        .rows.slice(-3)
        .map((r) => r.value),
    ).toEqual([7318, null, 7318]);
    expect(evolution(profile(day, 'NEM', 'demand', null, null, archive), 2).eligible).toHaveLength(0);
    expect(tradingSlot('2026-12-07T00:00:00+10:00')).toEqual({ date: day, index: 47 });
  });

  it('keeps the 23 December VIC operational reading inside the plume and rejects scheduled readings', () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-23T09:00:00+10:00'));
    const { regions } = buildLiveOnlyDayData('2026-12-23');
    const { demand, rooftopPv } = regions.VIC1;
    demand.poe50[16] = 6391;
    demand.poe90[16] = 6131;
    demand.poe10[16] = 6651;
    rooftopPv.poe50[16] = 100;
    const ts = demand.intervals[16];
    const live = {
      updatedAt: ts,
      regions: { VIC1: { demand: [{ ts, value: 5810 }], rooftopPv: [{ ts, value: 100 }] } },
    };
    const readings = grid.map(i => i === 16 ? 6252 : null);
    const archive = { tradingDate: '2026-12-23', updatedAt: ts, runs: [],
      observations: { demand: { VIC1: { actual: readings } } } };
    const result = profile('2026-12-23', 'VIC1', 'demand', regions.VIC1, live, archive);
    expect(result.actual[16]! - result.baseline[16]!).toBe(-139);
    expect(result.actual[16]).toBeGreaterThan(demand.poe90[16]!);
    expect(result.actual[16]).toBeLessThan(demand.poe10[16]!);
    expect(profile('2026-12-23','VIC1','demand',regions.VIC1,live,null).actual[16]).toBeNull();
  });
});
