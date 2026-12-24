import { describe, it, expect, vi, afterEach } from 'vitest';
import { clock, comparisonSlot, evolution, grid, half, profile, tradingSlot, type Archive } from './diagnostics';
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
  it('uses the same completed interval even when PV arrives after other measures', () => {
    vi.useFakeTimers().setSystemTime(start + 20 * half + 60_000);
    const demand = grid.map(i => i <= 19 ? 100 : null);
    const pv = grid.map(i => i === 17 ? 0 : null);
    const archive: Archive = { tradingDate: day, updatedAt: '', runs: [], observations: {
      demand: { VIC1: { actual: demand } }, rooftopPv: { VIC1: { actual: pv } },
    }};
    const live = { updatedAt: '', regions: { VIC1: { demand: [], rooftopPv: [
      { ts: point(18).ts, value: 1565 }, { ts: point(17).ts, value: 100 },
      { ts: new Date(start + 20 * half - 300000).toISOString(), value: 1900 },
    ] } } };
    const { actual } = profile(day, 'VIC1', 'rooftopPv', null, live, archive);
    expect(actual.slice(17, 20)).toEqual([0, 1565, null]);
    expect(comparisonSlot(start, demand, actual)).toBe(18);
    expect(comparisonSlot(start, demand, actual, start + 18 * half)).toBe(17);
    expect([-1, 17, 18, 47].map(clock)).toEqual(['00:00', '09:00', '09:30', '24:00']);
  });

  it('pairs 09:30 end samples with the dispatch target and excludes even slightly late runs', () => {
    vi.useFakeTimers().setSystemTime(start + 20 * half);
    const target = grid.map(i => i === 18 ? 2118 : null);
    const unit = grid.map(i => i === 18 ? 2337 : null);
    const obs = { target, plants: { OLD: target }, unitsAtEnd: { A: unit } };
    const runs = [0, 1000].map(delay => ({
      source: 'pd', runAt: point(17).ts, firstSeenAt: point(18).ts,
      generatedAt: new Date(start + 18 * half + delay).toISOString(),
      series: { wind: { VIC1: target } },
    }));
    const archive = { tradingDate: day, updatedAt: '', runs, observations: { wind: { VIC1: obs } } };
    const p = profile(day, 'VIC1', 'wind', null, null, archive);
    expect(p.actual.slice(17, 20)).toEqual([null, 2337, null]);
    expect(p.dispatch[18]).toBe(2118);
    expect(evolution(p, 18).eligible).toHaveLength(1);
    expect(evolution(p, 18).late).toHaveLength(1);
    const nem = profile(day, 'NEM', 'wind', null, null, archive);
    expect(nem.actual[18]).toBeNull();
    expect(nem.missingRegions).toContain('TAS1');
    const legacy = { ...archive, observations: { wind: { VIC1: { target, plants: obs.plants } } } };
    expect(profile(day, 'VIC1', 'wind', null, null, legacy).actual[18]).toBeNull();
  });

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
