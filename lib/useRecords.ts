import { useEffect, useMemo, useState } from 'react';
import { fetchRecords } from './dataClient';
import { fetchArchive, type Archive } from './diagnostics';
import type { LiveFile } from './live';
import { recordTimeline, snapshotRuns } from './recordTimeline';
import type { Comparison, RecordDay, RecordHistory, Reference } from './records';

function usable(ref: Reference, date: string) {
  if (!ref.rules || !Array.isArray(ref.thresholds) || !Array.isArray(ref.excluded)) return false;
  if (!Number.isFinite(ref.allowance) || (ref.since && ref.since >= date)) return false;
  return Object.entries(ref.rules).every(([key, rule]) =>
    /^(high|low|up[13]|down[13])$/.test(key) && rule &&
    (!rule.record || (Number.isFinite(rule.record.value) && rule.record.date < date &&
      (!rule.record.source || typeof rule.record.source === 'string') &&
      (!rule.record.archiveSince || /^\d{4}-(0[1-9]|1[0-2])$/.test(rule.record.archiveSince)))) &&
    (!rule.tracker || (Number.isFinite(rule.tracker.value) && rule.tracker.date < date && !rule.tracker.source)) &&
    (!rule.top || (Array.isArray(rule.top) && rule.top.length === 5 && rule.top.every(Number.isFinite)))
  ) && ref.thresholds.every(t => t && Number.isFinite(t.mw) && Array.isArray(t.top) && t.top.every(Number.isFinite));
}

export function useRecords(date: string, region: string, live: boolean, file?: LiveFile) {
  const [reference, setReference] = useState<RecordDay>();
  const [history, setHistory] = useState<RecordHistory>();
  const [archive, setArchive] = useState<Archive>();
  const [snapshots, setSnapshots] = useState<{date: string; runs: Archive['runs']}>();
  const enabled = !!date && process.env.NEXT_PUBLIC_RECORDS !== 'off';
  useEffect(() => {
    if (!enabled || !live || !file?.currentForecast) return;
    setSnapshots(prev => {
      const runs = prev?.date === date ? prev.runs.slice() : [];
      for (const run of snapshotRuns(date, file)) {
        const metric = run.series.demand ? 'demand' : 'rooftopPv';
        if (!runs.some(r => r.runAt === run.runAt && r.series[metric])) runs.push(run);
      }
      return { date, runs };
    });
  }, [enabled, live, date, file]);
  const timelines = useMemo(() => {
    if (!enabled || !live) return;
    const runs = snapshots?.date === date ? snapshots.runs : [];
    return {
      demand: recordTimeline(date, region, 'demand', archive, runs),
      rooftopPv: recordTimeline(date, region, 'rooftopPv', archive, runs),
    };
  }, [enabled, live, date, region, archive, snapshots]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    function load() {
      if (document.hidden) return;
      fetchRecords<RecordDay>(date).then(data => {
        if (!cancelled && data.tradingDate === date) setReference(data);
      }).catch(() => undefined);
      if (live) fetchArchive(date).then(data => {
        if (!cancelled) setArchive(prev => prev?.tradingDate === date &&
          prev.updatedAt >= data.updatedAt ? prev : data);
      }).catch(() => undefined);
      // A live day can only use the pre-day reference. The progression is
      // needed when inspecting an archived record, independently of its marker.
      if (!live) fetchRecords<RecordHistory>().then(data => {
        if (!cancelled && data.through >= date) setHistory(data);
      }).catch(() => undefined);
    }
    load();
    const timer = live ? setInterval(load, 300_000) : undefined;
    document.addEventListener('visibilitychange', load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [date, enabled, live]);
  return (metric: Comparison['metric']): Comparison | undefined => {
    const ref = reference?.tradingDate === date && reference.regions?.[region]?.[metric];
    if (!ref || !usable(ref, date)) return;
    const current = !live && history && history.through >= date ? history.regions?.[region]?.[metric] : undefined;
    return { date, metric, reference: ref, current, through: current && history?.through,
      timeline: timelines?.[metric] };
  };
}
