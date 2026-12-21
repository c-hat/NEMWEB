'use client';

import { useEffect, useMemo, useState } from 'react';
import { fetchToday, type DayData } from './dataClient';
import { buildLiveOnlyDayData, currentAestDate } from './liveDay';

const RETRY_MS = 5 * 60_000;

/** Recover late publications and roll an open live chart into the next AEST day. */
export function useTodayForecast(initialDay: DayData | null): DayData | null {
  const [date, setDate] = useState(currentAestDate);
  const [forecast, setForecast] = useState<DayData | null>(null);

  useEffect(() => {
    if (!initialDay) return;
    let cancelled = false;
    let pending = false;
    async function refresh() {
      if (cancelled || document.hidden) return;
      setDate(currentAestDate());
      if (pending) return;
      pending = true;
      try {
        const next = await fetchToday();
        if (!cancelled) {
          setDate(currentAestDate());
          if (next.tradingDate === currentAestDate()) setForecast(next);
        }
      } catch {
        // Keep the last valid plume; an unavailable publication is retried.
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), RETRY_MS);
    const onVisibility = () => void refresh();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [initialDay]);

  return useMemo(() => {
    if (!initialDay) return null;
    if (forecast?.tradingDate === date) return forecast;
    if (initialDay.tradingDate === date) return initialDay;
    return buildLiveOnlyDayData(date);
  }, [initialDay, forecast, date]);
}
