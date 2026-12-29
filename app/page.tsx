'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import ForecastErrorChart from '@/components/ForecastErrorChart';
import ForecastChart from '@/components/ForecastChart';
import Vulnerability from '@/components/Vulnerability';
import Diagnostics from '@/components/Diagnostics';
import { type Measure, tradingSlot } from '@/lib/diagnostics';
import './shift.css';
import { downloadCsv, regionDataToCsv } from '@/lib/csv';
import {
  buildNemRegion,
  fetchDay,
  fetchIndex,
  fetchLatest,
  fetchRankings,
  fetchToday,
  formatDisplayDate,
  formatIssued,
  REGION_LABELS,
  REGIONS,
  SELECTABLE_REGIONS,
  type DayData,
  type Rankings,
  type SelectableRegion,
} from '@/lib/dataClient';
import { useRecords } from '@/lib/useRecords';
import { useLiveData } from '@/lib/useLiveData';
import { useSystemContext } from '@/lib/useSystemContext';
import { fetchLiveFile, type CurrentForecast, type ForecastSeries, type LiveFile } from '@/lib/live';
import { buildLiveOnlyDayData, currentAestDate, liveTradingDate } from '@/lib/liveDay';
import { useTodayForecast } from '@/lib/useTodayForecast';

/** Sum the 5 AEMO regions' POE50 forecast to produce a NEM aggregate series. */
function sumNemForecast(cf: CurrentForecast): ForecastSeries | undefined {
  const base = cf.regions[REGIONS[0]];
  if (!base || REGIONS.some(r => !cf.regions[r])) return undefined;
  const series = REGIONS.map(r => {
    const { intervals, poe50 } = cf.regions[r];
    return new Map(intervals.map((ts, i) => [Date.parse(ts), poe50[i]]));
  });
  const poe50 = base.intervals.map(ts => {
    let total = 0;
    for (const values of series) {
      const v = values.get(Date.parse(ts));
      if (v == null) return null;
      total += v;
    }
    return total;
  });
  return { intervals: base.intervals, poe50 };
}

const tabs = [
  ['forecast', 'Forecast tracker'],
  ['system', 'System vulnerability'],
  ['diagnostics', 'Forecast diagnostics'],
] as const;

export default function Home() {
  const [activeView, setActiveView] = useState<(typeof tabs)[number][0]>('forecast');
  const [measure, setMeasure] = useState<Measure>('demand');
  const [target, setTarget] = useState<number | null>(null);
  const [inspectionDate, setInspectionDate] = useState('');
  const [dates, setDates] = useState<string[]>([]);
  // Opening diagnostics inherits the tracker selection. Exploring it never
  // writes back to the tracker or alters its rollover behaviour.
  const [trackerDate, setTrackerDate] = useState('');
  const [trackerRegion, setTrackerRegion] = useState<SelectableRegion>('NEM');
  const [reviewDate, setReviewDate] = useState('');
  const [reviewRegion, setReviewRegion] = useState<SelectableRegion | null>(null);
  const reviewing = activeView === 'diagnostics';
  const selectedDate = reviewing && reviewDate ? reviewDate : trackerDate;
  const setSelectedDate = reviewing ? setReviewDate : setTrackerDate;
  const region = reviewing && reviewRegion ? reviewRegion : trackerRegion;
  const setRegion = reviewing ? setReviewRegion : setTrackerRegion;

  function switchView(view: typeof activeView) {
    if (view === activeView) return;
    if (view === 'forecast') {
      setReviewDate('');
      setReviewRegion(null);
      setInspectionDate('');
      setTarget(null);
    }
    setActiveView(view);
  }
  const [day, setDay] = useState<DayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rankings, setRankings] = useState<Rankings | null>(null);
  // today.json: the in-progress trading day's forecast plume (null until the
  // ingest has produced it). Its trading date marks the "live" day.
  const [initialTodayData, setTodayData] = useState<DayData | null>(null);
  const todayData = useTodayForecast(initialTodayData);
  const todayDate = todayData?.tradingDate ?? null;
  const previousTodayDate = useRef<string | null>(null);
  const [initialLiveDate, setInitialLiveDate] = useState<string | null>(null);

  useEffect(() => {
    if (!todayDate) return;
    const previous = previousTodayDate.current;
    previousTodayDate.current = todayDate;
    setDates((current) => (current.includes(todayDate) ? current : [...current, todayDate].sort()));
    if (previous && previous !== todayDate) {
      setTrackerDate((current) => (current === previous ? todayDate : current));
      setReviewDate((current) => (current === previous ? todayDate : current));
      setInspectionDate((current) => current === todayDate ? '' : current);
    }
  }, [todayDate]);

  // Load the precomputed demand forecast-error rankings once (optional feature;
  // a failure just leaves the "Largest demand errors" menu empty).
  useEffect(() => {
    let cancelled = false;
    fetchRankings().then(
      (r) => !cancelled && setRankings(r),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the day index, latest-day pointer, and today.json once on mount.
  // today.json is optional: if present we default to it (live view); otherwise
  // we fall back to the most recent dated day.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [index, latest, today, initialLive] = await Promise.all([
          fetchIndex(),
          fetchLatest(),
          fetchToday().catch(() => null),
          fetchLiveFile().catch(() => null as LiveFile | null),
        ]);
        if (cancelled) return;
        const todayIso = currentAestDate();
        const liveDate = liveTradingDate(initialLive);
        const usableToday =
          today && today.tradingDate === todayIso
            ? today
            : liveDate === todayIso
              ? buildLiveOnlyDayData(liveDate)
              : null;
        const ascending = index.map((e) => e.date);
        if (usableToday) {
          // today.json isn't in the index; append it so it stays navigable
          // (otherwise picking "today" would snap to the latest dated day).
          if (!ascending.includes(usableToday.tradingDate)) ascending.push(usableToday.tradingDate);
          setInitialLiveDate(liveDate);
          setTodayData(usableToday);
          setDates(ascending);
          setTrackerDate(usableToday.tradingDate);
        } else {
          setInitialLiveDate(liveDate);
          setDates(ascending);
          setTrackerDate(latest.date || ascending[ascending.length - 1] || '');
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the selected day's payload whenever the date changes. Today is served
  // from the already-loaded today.json (it has no dated file yet); past days
  // are fetched as usual.
  useEffect(() => {
    if (!selectedDate) return;
    if (todayDate && selectedDate === todayDate && todayData) {
      setDay(todayData);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const data = await fetchDay(selectedDate);
        if (data.tradingDate !== selectedDate) throw new Error('Trading date mismatch');
        if (!cancelled) {
          setDay(data);
          // A dated file may arrive before the index refreshes.
          setDates(current => current.includes(selectedDate) ? current : [...current, selectedDate].sort());
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setDay(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedDate, todayDate, todayData]);

  const dateSet = useMemo(() => new Set(dates), [dates]);

  // Keep a date chosen in the calendar even if the index has a gap. The
  // arrows still navigate between published days on either side of it.
  const previousDate = dates.findLast(d => d < selectedDate);
  const nextDate = dates.find(d => d > selectedDate);
  const todayISO = currentAestDate();
  const maxDate =
    dates.length && dates[dates.length - 1] > todayISO ? dates[dates.length - 1] : todayISO;

  const regionData = useMemo(() => {
    if (!day || day.tradingDate !== selectedDate) return null;
    return region === 'NEM' ? buildNemRegion(day.regions) : day.regions[region];
  }, [day, region, selectedDate]);

  // Live view is active only when today.json is loaded and today is selected.
  // One hook fetches the whole live-data file (all regions, both metrics); it
  // no-ops when inactive. Region switches read from the file with no refetch.
  const isLive = !!todayDate && selectedDate === todayDate && !!todayData;
  const comparisons = useRecords(activeView === 'forecast' ? selectedDate : '', region, isLive);
  const live = useLiveData(isLive);
  const systemContext = useSystemContext(activeView === 'system');
  const activeLiveDate = liveTradingDate(live.file) ?? initialLiveDate;
  const liveMatchesSelected = isLive && activeLiveDate === selectedDate;
  const liveRegion = liveMatchesSelected ? live.file?.regions[region] : undefined;

  // The plotted live aggregate may contain partial observations.
  const comparablePv = useMemo(() => {
    if (region !== 'NEM' || !live.file || !liveRegion) return liveRegion?.rooftopPv;
    const regions = live.file.regions;
    const times = REGIONS.map(r => new Set(regions[r]?.rooftopPv
      ?.filter(p => p.value != null).map(p => Date.parse(p.ts))));
    return liveRegion.rooftopPv.filter(p => times.every(t => t.has(Date.parse(p.ts))));
  }, [live.file, liveRegion, region]);

  function inspect(code: SelectableRegion, metric: Measure, ts: string) {
    const { date, index } = tradingSlot(ts);
    setMeasure(metric);
    setTarget(index);
    setReviewRegion(code);
    setReviewDate(dateSet.has(date) ? date : '');
    setInspectionDate(dateSet.has(date) ? '' : date);
    setActiveView('diagnostics');
    requestAnimationFrame(() => document.getElementById('diagnostics-tab')?.focus());
  }

  const inspecting = activeView === 'diagnostics' && !!inspectionDate;
  const diagnosticDate = inspecting ? inspectionDate : selectedDate;

  // Current NEMWEB forecast for the selected region — demand and rooftop
  // have separate issuedAt timestamps so we build them independently.
  const liveDemandForecast = useMemo(() => {
    const cf = live.file?.currentForecast?.demand;
    if (!cf || !liveMatchesSelected) return undefined;
    const series = region === 'NEM' ? sumNemForecast(cf) : cf.regions[region];
    if (!series) return undefined;
    return { issuedAt: cf.issuedAt, ...series };
  }, [live.file, liveMatchesSelected, region]);

  const liveRooftopForecast = useMemo(() => {
    const cf = live.file?.currentForecast?.rooftopPv;
    if (!cf || !liveMatchesSelected) return undefined;
    const series = region === 'NEM' ? sumNemForecast(cf) : cf.regions[region];
    if (!series) return undefined;
    return { issuedAt: cf.issuedAt, ...series };
  }, [live.file, liveMatchesSelected, region]);

  // Top demand-error days for the currently selected region.
  const rankingList = rankings?.regions[region] ?? [];

  function handleDownloadCsv() {
    if (!regionData || !selectedDate) return;
    const csv = regionDataToCsv(regionData);
    downloadCsv(`nemweb_${region}_${selectedDate}.csv`, csv);
  }

  return (
    <main className="container">
      <header className="page-header">
        <h1>NEMWEB Forecast Tracker</h1>
        <p className="subtitle">
          {activeView === 'forecast'
            ? 'Half-hourly demand & rooftop PV forecasts (POE bands) vs actuals'
            : activeView === 'system'
              ? 'Current NEM outlook · All times AEST'
              : 'Forecast revisions and actuals · All times AEST'}
        </p>
      </header>

      <nav className="workspace-tabs" role="tablist" aria-label="Workspace view">
        {tabs.map(([id, label], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${id}-tab`}
            aria-selected={activeView === id}
            aria-controls={`${id}-panel`}
            className={activeView === id ? 'active' : ''}
            tabIndex={activeView === id ? 0 : -1}
            onClick={() => switchView(id)}
            onKeyDown={(event) => {
              const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
              if (!delta) return;
              event.preventDefault();
              const next = tabs[(index + delta + tabs.length) % tabs.length][0];
              switchView(next);
              document.getElementById(`${next}-tab`)?.focus();
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      {activeView !== 'system' && (
        <section className="controls">
          <div className="control-group">
            <label htmlFor="date-select">Trading date</label>
            <div className="date-nav">
              <button
                type="button"
                className="chevron"
                onClick={() => {
                  setInspectionDate('');
                  const target = inspecting ? dates.at(-1) : previousDate;
                  if (target) setSelectedDate(target);
                }}
                disabled={inspecting ? !dates.length : !previousDate}
                aria-label="Previous day"
              >
                ‹
              </button>
              <input
                type="date"
                id="date-select"
                className="date-input"
                min={dates[0]}
                max={inspecting ? inspectionDate : maxDate}
                value={diagnosticDate}
                onChange={(e) => {
                  const { value, validity } = e.currentTarget;
                  if (!value || !validity.valid) return;
                  setInspectionDate('');
                  setSelectedDate(value);
                }}
              />
              <button
                type="button"
                className="chevron"
                onClick={() => nextDate && setSelectedDate(nextDate)}
                disabled={inspecting || !nextDate}
                aria-label="Next day"
              >
                ›
              </button>
            </div>
          </div>

          <div className="control-group">
            <label>Region</label>
            <div className="region-switcher" role="group" aria-label="Region">
              {SELECTABLE_REGIONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={r === region ? 'active' : ''}
                  onClick={() => setRegion(r)}
                >
                  {REGION_LABELS[r]}
                </button>
              ))}
            </div>
          </div>

          <div className="control-group errors-control">
            <label htmlFor="errors-select">Largest demand errors</label>
            <select
              id="errors-select"
              className="errors-select"
              value={rankingList.some((e) => e.date === diagnosticDate) ? diagnosticDate : ''}
              onChange={(e) => {
                setInspectionDate('');
                setSelectedDate(e.target.value);
              }}
              disabled={rankingList.length === 0}
            >
              <option value="" disabled>
                {rankingList.length ? `Top ${rankingList.length} — ${REGION_LABELS[region]}` : 'No data'}
              </option>
              {rankingList.map((e, i) => (
                <option key={e.date} value={e.date}>
                  {`${i + 1}. ${formatDisplayDate(e.date)} · ${Math.round(e.maeMw).toLocaleString('en-AU')} MW avg`}
                </option>
              ))}
            </select>
          </div>

          {activeView === 'forecast' && (
            <div className="control-group download-control">
              <label>&nbsp;</label>
              <button
                type="button"
                className="download-btn"
                onClick={handleDownloadCsv}
                disabled={!regionData}
                title="Download the displayed day and region as CSV"
              >
                ↓ Download CSV
              </button>
            </div>
          )}
        </section>
      )}

      {activeView === 'forecast' && day?.tradingDate === selectedDate && day.forecastIssuedAt && (
        <p
          className="forecast-issued"
          aria-label={`Day-ahead POE forecast issued ${formatIssued(day.forecastIssuedAt)}; POE50 line and POE10 to POE90 band`}
        >
          <span>Day-ahead POE forecast issued</span>
          <strong>{formatIssued(day.forecastIssuedAt)}</strong>
          <small>POE50 line · POE10–POE90 band</small>
        </p>
      )}

      {activeView === 'forecast' && error && (
        selectedDate && !dateSet.has(selectedDate) ? (
          <p className="status" role="status">
            Data for {formatDisplayDate(selectedDate)} is unavailable. Use the arrows to browse available days.
          </p>
        ) : <p className="error">Error loading data: {error}</p>
      )}
      {activeView === 'forecast' && isLive && !day?.forecastIssuedAt && (
        <p className="status" role="status">
          Day-ahead forecast bands are awaiting publication. Retrying automatically.
        </p>
      )}
      {loading && activeView === 'forecast' && !error && <p className="status">Loading…</p>}
      {activeView === 'system' && (
        <section id="system-panel" className="shift" role="tabpanel" aria-labelledby="system-tab">
          <Vulnerability {...systemContext} inspect={inspect} />
        </section>
      )}
      {activeView === 'diagnostics' && (
        <section
          id="diagnostics-panel"
          className="shift"
          role="tabpanel"
          aria-labelledby="diagnostics-tab"
        >
          {diagnosticDate ? (
            <Diagnostics
              key={`${diagnosticDate}-${region}-${measure}`}
              date={diagnosticDate}
              region={region}
              measure={measure}
              setMeasure={setMeasure}
              target={target}
              setTarget={setTarget}
              data={day?.tradingDate === diagnosticDate ? regionData : null}
              live={!inspecting && liveMatchesSelected ? live.file : null}
            />
          ) : (
            <p className="status">{error || 'Loading trading dates…'}</p>
          )}
        </section>
      )}

      {!loading && !error && activeView === 'forecast' && day && regionData && (
        <section className="charts" id="forecast-panel" role="tabpanel" aria-labelledby="forecast-tab">
          <ForecastChart
            title={`${REGION_LABELS[region]} — Demand`}
            unit="MW"
            comparison={comparisons('demand')}
            metric={regionData.demand}
            liveActual={liveMatchesSelected ? (liveRegion?.demand ?? []) : undefined}
            live={isLive}
            stale={live.stale}
            lastUpdated={live.updatedAt}
            currentForecast={isLive ? liveDemandForecast : undefined}
          />
          <ForecastChart
            title={`${REGION_LABELS[region]} — Rooftop PV`}
            unit="MW"
            comparison={comparisons('rooftopPv')}
            comparablePv={comparablePv}
            metric={regionData.rooftopPv}
            liveActual={liveMatchesSelected ? (liveRegion?.rooftopPv ?? []) : undefined}
            live={isLive}
            stale={live.stale}
            lastUpdated={live.updatedAt}
            currentForecast={isLive ? liveRooftopForecast : undefined}
            sparseActuals
          />
          <ForecastErrorChart
            regions={day.regions}
            region={region}
            liveRegions={liveMatchesSelected ? (live.file?.regions ?? {}) : undefined}
          />
          {region === 'NEM' && (
            <p className="caveat">
              NEM bands are summed across regions — not a true probabilistic band.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
