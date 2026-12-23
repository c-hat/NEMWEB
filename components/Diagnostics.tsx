'use client';

import { useEffect, useState } from 'react';
import { formatIssued, REGION_LABELS, type RegionData, type SelectableRegion } from '@/lib/data';
import type { LiveFile } from '@/lib/live';
import {
  clock,
  diff,
  evolution,
  fetchArchive,
  grid,
  half,
  measures,
  mw,
  plantChange,
  profile,
  type Archive,
  type Measure,
} from '@/lib/diagnostics';
import ShiftChart from './ShiftChart';

export default function Diagnostics({
  date,
  region,
  measure,
  setMeasure,
  target,
  setTarget,
  data,
  live,
}: {
  date: string;
  region: SelectableRegion;
  measure: Measure;
  setMeasure: (m: Measure) => void;
  target: number | null;
  setTarget: (index: number) => void;
  data: RegionData | null;
  live: LiveFile | null;
}) {
  const [archive, setArchive] = useState<Archive | null>(null);
  const [status, setStatus] = useState('Loading revisions…');
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => {
    let stopped = false;
    const poll = () =>
      fetchArchive(date).then(
        (a) => {
          if (!stopped) {
            setArchive(a);
            setStatus('');
          }
        },
        () => {
          if (!stopped) setStatus('Revision archive unavailable');
        },
      );
    void poll();
    const timer = setInterval(poll, 10 * 60000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [date]);

  const p = profile(date, region, measure, data, live, archive);
  const generation = measure === 'wind' || measure === 'solar';
  const last = p.actual.findLastIndex((v) => v != null);
  const i = target ?? (last < 0 ? 34 : last);
  const { rows, late, eligible } = evolution(p, i);
  const selected = picked == null || rows[picked]?.value == null ? rows.length - 1 : picked;
  const { run, value } = rows[selected];
  const base = p.baseline[i],
    actual = p.actual[i];
  const pending = p.start + (i + 1) * half > Date.now();
  const gap = diff(actual, value);
  const revision = run ? diff(value, base) : null;
  const missing = rows.slice(1).some((row) => row.value == null);
  const runLabel = (r: typeof run) =>
    !r ? 'Day ahead' : (r.stamp < p.start ? 'Prev ' : '') + r.runAt.slice(11, 16);
  function selectInterval(index: number) {
    setTarget(index);
    setPicked(null);
  }
  const traces = [
    ...(p.beforeCutoff
      ? []
      : [{ name: 'Day ahead', color: 'var(--hot)', dashed: true, values: p.baseline }]),
    ...(run
      ? [
          {
            name: runLabel(run) + (generation ? ' availability' : ' forecast'),
            color: 'var(--teal)',
            values: run.values.map((v, j) => (run.generated <= p.start + j * half ? v : null)),
          },
        ]
      : []),
    ...(generation
      ? [{ name: 'Dispatch target', color: '#766397', values: p.dispatch, dashed: true }]
      : []),
    { name: generation ? 'Mapped output' : 'Actual', color: 'var(--ink)', values: p.actual },
  ];
  function error(metric: Measure) {
    const companion = profile(date, region, metric, data, live, archive);
    return diff(companion.actual[i], companion.baseline[i]);
  }
  const demand = error('demand'),
    rooftop = error('rooftopPv');
  const sample = archive?.referenceErrors?.[measure]?.[region]?.[i] ?? [];
  const dayGap = diff(actual, base);
  const label = REGION_LABELS[region] + ' · ' + measures[measure];
  const historical = dayGap != null && sample.length >= 20 && !generation;
  const lastStamp = archive && Date.parse(archive.updatedAt);
  const stale = lastStamp && lastStamp < p.start + 48 * half && Date.now() - lastStamp > 60 * 60000;
  return (
    <>
      <div className="ns-row ns-head">
        <h2>{label}</h2>
        <div className="ns-group" role="group" aria-label="Measure">
          {(Object.keys(measures) as Measure[]).map((m) => (
            <button key={m} aria-pressed={measure === m} onClick={() => setMeasure(m)}>
              {measures[m]}
            </button>
          ))}
        </div>
      </div>
      <div className="ns-sheet ns-charts">
        <div className="ns-row">
          <h3>{generation ? 'Available generation and output' : 'Daily profile'} · MW</h3>
          <small>
            {last < 0 ? 'No actuals yet' : `Actuals through ${clock(last)} AEST`}
            {run?.timing && ' · Estimated publication times'}
            {status
              ? ' · ' + status
              : stale
                ? ' · Archive delayed'
                : !eligible.length || missing
                  ? ' · Partial archive'
                  : ''}
          </small>
        </div>
        <div className="ns-key">
          {traces.map((t) => (
            <span key={t.name}>
              <i style={{ borderColor: t.color, borderTopStyle: t.dashed ? 'dashed' : 'solid' }} />
              {t.name}
            </span>
          ))}
        </div>
        <ShiftChart
          title={label + ' daily profile in MW'}
          traces={traces}
          selected={i}
          labels={grid.map(clock)}
          onSelect={selectInterval}
          height={224}
        />
        <div id="ns-controls" className="ns-row">
          <label>
            Interval ending
            <select value={i} onChange={(e) => selectInterval(+e.target.value)}>
              {grid.map((j) => (
                <option key={j} value={j}>
                  {clock(j)}
                </option>
              ))}
            </select>
          </label>
          <span id="ns-pick" className="ns-muted">
            Select a half-hour above or a run below
          </span>
          <label>
            Forecast run
            <select
              value={selected}
              disabled={!eligible.length}
              onChange={(e) => setPicked(+e.target.value)}
            >
              {rows.map(
                (r, j) =>
                  (r.value != null || !j) && (
                    <option key={j} value={j} disabled={r.value == null}>
                      {runLabel(r.run)}
                      {r.value == null && ' unavailable'}
                    </option>
                  ),
              )}
            </select>
          </label>
        </div>
        <div className="ns-split">
          <div>
            <h3>Forecast revisions for {clock(i)} · MW</h3>
            {eligible.length ? (
              <ShiftChart
                title="Run labels from the previous day through the target interval"
                selected={selected}
                height={164}
                labels={rows.map((r) => new Date(r.stamp + 20 * half).toISOString().slice(11, 16))}
                traces={[
                  { name: 'Forecast', color: 'var(--teal)', values: rows.map((r) => r.value) },
                  ...(actual == null || generation
                    ? []
                    : [
                        {
                          name: 'Actual',
                          color: 'var(--ink)',
                          dashed: true,
                          values: rows.map(() => actual),
                        },
                      ]),
                ]}
                onSelect={(j) => {
                  if (rows[j].value != null) setPicked(j);
                }}
              />
            ) : (
              <p className="ns-blank">No intermediate forecasts available for this half-hour.</p>
            )}
            <small>
              {missing && 'Gaps in the archive. '}
              {p.beforeCutoff
                ? 'Day-ahead cut-off pending. '
                : eligible.length > 0 && 'Run times from 17:00 the previous day. '}
              {late.length > 0 && `${late.length} update during the interval excluded.`}
            </small>
          </div>
          <div id="ns-readout" aria-live="polite">
            <div>
              Day ahead<b>{p.beforeCutoff ? 'Pending' : mw(base)}</b>
            </div>
            {run && (
              <div>
                {runLabel(run)} run<b>{mw(value)}</b>
              </div>
            )}
            {generation && (
              <div>
                Dispatch target<b>{mw(p.dispatch[i])}</b>
              </div>
            )}
            <div>
              {generation ? 'Mapped output' : 'Actual'}
              <b>{actual == null ? (pending ? 'Pending' : 'Unavailable') : mw(actual)}</b>
            </div>
            <div>
              {actual == null
                ? 'Revision vs day ahead'
                : generation
                  ? 'Mapped output vs availability'
                  : 'Actual vs ' + runLabel(run)}
              <b>{mw(actual == null ? revision : gap, true)}</b>
            </div>
          </div>
        </div>
      </div>
      <div id="ns-context">
        {actual == null ? (
          <>
            <h3>
              {p.beforeCutoff
                ? 'Day-ahead reference pending'
                : revision == null
                  ? 'No comparable revision'
                  : `${measures[measure]} revised by ${mw(revision, true)} since day ahead`}
            </h3>
            <p>{pending ? 'Actuals are pending.' : 'The matching observation is missing.'}</p>
          </>
        ) : generation ? (
          <>
            <h3>Output at mapped plants · {mw(actual)}</h3>
            <p>
              {plantChange(p.plants, i)} Dispatch limits and differences in plant coverage can explain a
              gap. Weather attribution requires separate evidence.
            </p>
          </>
        ) : demand != null && rooftop != null ? (
          <>
            <h3>Estimated underlying consumption · {mw(demand + rooftop, true)} vs day ahead</h3>
            <p>
              Grid demand was {mw(demand, true)} and rooftop PV was {mw(rooftop, true)} relative to the
              same half-hour’s day-ahead forecasts.
            </p>
          </>
        ) : (
          <p>Both demand and rooftop PV comparisons are needed to estimate underlying consumption.</p>
        )}
        <small>
          {historical
            ? `${sample.filter((v) => v >= Math.abs(dayGap!)).length} of ${sample.length} previous days had an equal or larger absolute day-ahead error for ${label} at ${clock(i)}.`
            : 'Insufficient matching history for a comparison.'}
        </small>
      </div>
      <details>
        <summary>How to read this comparison</summary>
        <p>
          Times are half-hour endings in AEST. Day ahead uses the previous day’s 17:00 cut-off. Only
          forecasts generated by interval start appear in the revision chart. Generation time
          approximates publication. Archive collection can be later.
        </p>
        {run && (
          <p>
            Run {formatIssued(run.runAt)} · {run.timing ? 'Estimated available' : 'Generated'}{' '}
            {formatIssued(run.generatedAt)} · First collected {formatIssued(run.firstSeenAt)}.
          </p>
        )}
        {late.map((r) => (
          <p key={r.generatedAt}>
            During interval · {formatIssued(r.generatedAt)} · {mw(r.values[i])}
          </p>
        ))}
        {run?.timing && (
          <p>
            Monthly archive timing uses the later of the run label and the last recorded change. Exact
            publication time is unknown.
          </p>
        )}
        {archive && (
          <p>
            Archive updated {formatIssued(archive.updatedAt)}. Historical comparisons require at least 20
            matched days in the previous 60 calendar days.
          </p>
        )}
        {generation && (
          <p>
            PASA forecasts represent unconstrained semi-scheduled availability. Five-minute dispatch
            targets and SCADA readings are sampled at the half-hour end. Output covers units identified
            by current facility tags and may differ from the forecast fleet. Missing readings break the
            trace.
          </p>
        )}
      </details>
    </>
  );
}
