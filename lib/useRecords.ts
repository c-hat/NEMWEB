import { useEffect, useState } from 'react';
import { fetchRecords } from './dataClient';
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

export function useRecords(date: string, region: string, live: boolean) {
  const [reference, setReference] = useState<RecordDay>();
  const [history, setHistory] = useState<RecordHistory>();
  const enabled = !!date && process.env.NEXT_PUBLIC_RECORDS !== 'off';
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    function load() {
      if (document.hidden) return;
      fetchRecords<RecordDay>(date).then(data => {
        if (!cancelled && data.tradingDate === date) setReference(data);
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
    return { date, metric, reference: ref, current, through: current && history?.through };
  };
}
