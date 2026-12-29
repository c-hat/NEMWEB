import { minuteLabel, type ChartPoint } from '@/lib/chartData';
import { atMinute, channelName, dateLabel, type Highlights, type RecordEvent } from '@/lib/records';

const time = (i: number) => minuteLabel((i + 1) * 30);
const range = (e: RecordEvent) => e.period ? time(e.start - 1) + '–' + time(e.end)
  : e.ramp ? time(e.start) + '–' + time(e.end) : time(e.pivot);
const title = (e: RecordEvent) => e.title + (e.trackerOnly ? '*' : '');
const channel = (e: RecordEvent) => e.channel === 'poe50' ? 'Day ahead fallback' : channelName[e.channel];

function Pair({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return <div className={'tt-row' + (accent ? ' record-gap' : '')}>
    <span>{label}</span><span>{value}</span>
  </div>;
}

export function RecordDetails({ highlights, point, focused }: {
  highlights: Highlights;
  point: ChartPoint;
  focused?: RecordEvent;
}) {
  const current = focused ?? atMinute(highlights.events, point.t)[0];
  const original = focused?.period ? undefined : atMinute(highlights.original, point.t)[0];
  const e = current ?? original;
  if (!e) return null;
  const previous = e.benchmark;
  const awaiting = highlights.awaiting.includes(Math.ceil(point.t / 30) - 1);
  const reading = point.actual ?? point.live ?? point.forecastLine ?? point.poe50;
  const showReading = !focused?.period && (!current || e.period || e.ramp || point.t !== (e.pivot + 1) * 30);
  return (
    <div className="record-details">
      <div className="record-heading"><strong>{title(e)}</strong><time>{range(e)}</time></div>
      {e.period ? <>
        <Pair label={channel(e)} value={e.period.threshold} />
        <Pair label="Duration" value={e.period.length} accent />
        <small>{e.detail[0]}</small>
        {e.period.previous && <small>Previous longest · {e.period.previous} in 12 months</small>}
      </> : <>
        <Pair label={current ? channel(e) : 'Day ahead'} value={e.amount} />
        {previous ? <>
          <Pair label={e.channel === 'actual' ? 'Previous record' : 'Record'} value={previous.amount} />
          <Pair label={previous.direction} value={previous.gap} accent />
          <small>Record set {previous.date}{e.source && !e.archiveSince && ' · AEMO'}</small>
          {e.archiveSince && <small>AEMO archive from {new Date(e.archiveSince + '-01').toLocaleDateString('en-AU', {
            month: 'short', year: 'numeric', timeZone: 'UTC',
          })}</small>}
          {e.history?.map(line => <small key={line}>{line}</small>)}
          {e.widerRecord && <Pair label={e.widerRecord.label} value={e.widerRecord.amount} />}
        </> : e.detail.map(line => <small key={line}>{line}</small>)}
      </>}
      {original && current && current.channel !== 'poe50' &&
        <Pair label="Day ahead" value={original.amount} />}
      {showReading && reading != null && (
        <Pair label={point.time + (point.actual != null ? ' actual' : point.live != null ? ' live' : ' forecast')}
          value={Math.round(reading).toLocaleString('en-AU') + ' MW'} />
      )}
      {awaiting && <small>Awaiting half-hour actuals</small>}
    </div>
  );
}

// Duration colours and shapes are shared by the cap, curve midpoint and summary.
const styles = [
  { color: '#3068a1', shape: 'circle' }, { color: '#804988', shape: 'square' },
  { color: '#99601b', shape: 'triangle' }, { color: '#43694b', shape: 'cross' },
];
const styleFor = (index: number) => styles[index % styles.length];
export const recordKey = (e: RecordEvent) =>
  [e.channel, e.period?.key ?? e.title, e.start, e.end, e.pivot].join('/');
export const spanHeight = 21;

export function visiblePeriods(events: RecordEvent[]) {
  return events.filter(e => e.period && e.summary).sort((a, b) =>
    a.start - b.start || b.end - a.end || Number(b.period?.statistical) - Number(a.period?.statistical));
}

function SymbolMark({ index }: { index: number }) {
  switch (styleFor(index).shape) {
    case 'circle': return <circle r={4} />;
    case 'square': return <rect x={-4} y={-4} width={8} height={8} />;
    case 'triangle': return <path d="M0 -5L5 4H-5Z" />;
    default: return <path d="M-5 0H5M0 -5V5" stroke={styleFor(index).color} strokeWidth={3} />;
  }
}

interface LinkProps {
  periods: RecordEvent[];
  active?: RecordEvent;
  onHover: (key: string | null) => void;
  onSelect: (key: string | null) => void;
}

// Use the same interaction for every representation of an event. A shared
// time alone is ambiguous when two durations straddle the same peak.
function link(e: RecordEvent, { onHover, onSelect }: LinkProps) {
  const key = recordKey(e);
  return {
    'data-record-key': key,
    onPointerEnter: (ev: React.PointerEvent) => {
      if (ev.pointerType !== 'touch') onHover(key);
    },
    onPointerLeave: () => onHover(null),
    onFocus: () => onHover(key),
    onBlur: (ev: React.FocusEvent) => {
      // Keep the mobile detail panel in place while a tap moves focus
      // between linked controls. Removing it early shifts the target.
      const next = ev.relatedTarget;
      if (next instanceof Element && next.closest('[data-record-key]') &&
          next.closest('.chart-card') === ev.currentTarget.closest('.chart-card')) return;
      onSelect(null);
    },
    onClick: () => onSelect(key),
    onKeyDown: (ev: React.KeyboardEvent) => {
      if (ev.key === 'Escape') onSelect(null);
      if (ev.currentTarget.tagName === 'g' && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        onSelect(key);
      }
    },
  };
}

interface SummaryProps extends LinkProps {
  highlights: Highlights;
  since: string | null;
}

export function RecordSummaries(props: SummaryProps) {
  const { highlights, periods, active, since } = props;
  const lines = highlights.events.filter(e => e.summary && !e.period)
    .sort((a, b) => Number(b.major) - Number(a.major) || a.pivot - b.pivot).concat(periods);
  const note = lines.some(e => e.trackerOnly || e.history?.some(s => s.includes('*')));
  const hoverNote = [...highlights.events, ...highlights.original].some(e => e.trackerOnly);
  if (!lines.length && !hoverNote) return null;
  return (
    <div className="record-summaries">
      {lines.map(e => {
        const index = periods.indexOf(e);
        const key = recordKey(e);
        const contents = <>
          <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true" fill="currentColor">
            {e.period ? <SymbolMark index={index} /> : e.major ? <path d="M0 -5L5 0L0 5L-5 0Z" />
              : e.ramp ? <path d={e.ramp === 'rise' ? 'M-5 4L5 -4' : 'M-5 -4L5 4'} stroke="currentColor" strokeWidth={2} />
              : <circle r={3} />}
          </svg>
          <strong>{title(e)}</strong>
          <span className="record-amount">{e.amount}
            {e.summary !== 'Rare crossing' && <small>{e.summary}</small>}
          </span>
          <time>{e.channel !== 'actual' && channel(e) + ' · '}{range(e)}</time>
        </>;
        return e.period || e.major ? (
          <button type="button" key={key} className="record-row" {...link(e, props)}
            style={e.period ? { color: styleFor(index).color } : undefined}
            aria-pressed={active === e}>
            {contents}
          </button>
        ) : <div className="record-row" key={key}>{contents}</div>;
      })}
      {(note || hoverNote) && <small className={'record-note' + (note ? '' : ' on-inspection')}>
        * Based on tracker data{since && ' since ' + dateLabel(since)}.
      </small>}
    </div>
  );
}

type Axes = Record<number, { scale: (value: number) => number }>;
interface OverlayProps extends LinkProps {
  xAxisMap?: Axes;
  yAxisMap?: Axes;
  events: RecordEvent[];
  offset?: { top: number; height: number };
  points: ChartPoint[];
}

// Geometry only. Reading times mark interval ends, so a 90-minute run
// has its centre between samples. Never use that visual position for ranking.
function periodCentre(e: RecordEvent, points: ChartPoint[]) {
  const minute = (e.start + e.end + 1) * 15;
  const before = Math.floor(minute / 30) * 30;
  const after = Math.ceil(minute / 30) * 30;
  const a = points.find(p => p.t === before)?.[e.channel];
  const b = points.find(p => p.t === after)?.[e.channel];
  const value = a != null && b != null ? (a + b) / 2 : b ?? a ?? e.value;
  return { minute, value };
}

export function RecordOverlay(props: OverlayProps) {
  const { xAxisMap, yAxisMap, offset, events, points, periods, active } = props;
  const x = xAxisMap?.[0]?.scale, y = yAxisMap?.[0]?.scale;
  if (!x || !y) return null;
  const major = events.filter(e => e.major);
  // A peak and a ramp may terminate at the same point. Keep one diamond
  // there and reveal the comparison for the row being inspected.
  const markers = major.filter((e, i) => !major.slice(0, i).some(other =>
    other.channel === e.channel && other.pivot === e.pivot));
  const occupied = markers.map(e => ({ x: x((e.pivot + 1) * 30), y: y(e.value) }));
  const centres = periods.map(e => {
    const { minute, value } = periodCentre(e, points);
    const cx = x(minute), cy = y(value);
    // Preserve the exact horizontal centre even if two periods and a
    // diamond coincide. Leave enough space for independent hit targets.
    const step = cy < (offset?.top ?? 0) + 48 ? 22 : -22;
    let top = cy;
    while (occupied.some(p => Math.hypot(p.x - cx, p.y - top) < 21)) top += step;
    occupied.push({ x: cx, y: top });
    return { cx, cy, top };
  });
  return (
    <g className="record-overlay">
      {periods.map((e, index) => {
        const left = x(e.start * 30), right = x((e.end + 1) * 30);
        const rowY = 12 + index * spanHeight;
        const color = styleFor(index).color;
        const selected = e === active;
        const { cx, cy, top } = centres[index];
        return (
          <g key={recordKey(e)} className="record-span" fill={color} opacity={!active || selected ? 1 : 0.35}>
            {selected && offset && <rect x={left} y={offset.top} width={right - left} height={offset.height}
              opacity={0.08} pointerEvents="none" />}
            <g className="record-cap" transform={`translate(0,${rowY})`} {...link(e, props)} aria-hidden="true">
              <rect x={left - 8} y={-10} width={right - left + 16} height={20} fill="transparent" />
              <path d={`M${left} 0H${right}M${left} -5v10M${right} -5v10`}
                fill="none" stroke={color} strokeWidth={selected ? 2.5 : 1.7} />
              <g transform={`translate(${cx},0)`}><SymbolMark index={index} /></g>
            </g>
            {top !== cy && <line x1={cx} x2={cx} y1={top} y2={cy}
              stroke={color} pointerEvents="none" />}
            <g className="record-period-marker" transform={`translate(${cx},${top})`}
              {...link(e, props)} role="button" tabIndex={0} aria-pressed={selected}
              aria-label={[title(e), range(e), e.amount].join('. ')}>
              <circle r={10} fill="transparent" />
              <g transform={selected ? 'scale(1.35)' : undefined}><SymbolMark index={index} /></g>
            </g>
          </g>
        );
      })}
      {markers.map(e => {
        const t = (e.pivot + 1) * 30;
        const selected = active?.major && active.channel === e.channel && active.pivot === e.pivot;
        return (
          <g key={recordKey(e)} className="record-marker"
            transform={`translate(${x(t)},${y(e.value)})`} {...link(e, props)}
            tabIndex={0} role="button" aria-pressed={!!selected}
            aria-label={[title(e), channel(e), range(e), e.amount, e.summary, ...(e.history ?? []), ...e.detail].join('. ')}>
            <circle r={10} fill={selected ? '#00696024' : 'transparent'} />
            <path d="M0 -6L6 0L0 6L-6 0Z" fill="#006960" stroke="#fcfbf8" strokeWidth={1.5}
              transform={selected ? 'scale(1.3)' : undefined} />
          </g>
        );
      })}
    </g>
  );
}
