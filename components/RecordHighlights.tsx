import { minuteLabel, type ChartPoint } from '@/lib/chartData';
import { channelName, dateLabel, type Highlights, type RecordEvent } from '@/lib/records';

const time = (i: number) => minuteLabel((i + 1) * 30);
const range = (e: RecordEvent) => e.period ? time(e.start - 1) + '–' + time(e.end)
  : e.ramp ? time(e.start) + '–' + time(e.end) : time(e.pivot);
const title = (e: RecordEvent) => e.title + (e.trackerOnly ? '*' : '');
const channel = (e: RecordEvent) => e.memory ? 'Earlier forecast'
  : e.channel === 'poe50' ? 'Day ahead fallback' : channelName[e.channel];

function Pair({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return <div className={'tt-row' + (accent ? ' record-gap' : '')}>
    <span>{label}</span><span>{value}</span>
  </div>;
}

export function RecordDetails({ highlights, point, focused, current, original }: {
  highlights: Highlights;
  point: ChartPoint;
  focused?: RecordEvent;
  current?: RecordEvent;
  original?: RecordEvent;
}) {
  const e = current ?? original;
  if (!e) return null;
  const previous = e.benchmark;
  if (e.memory) {
    const { run, state, result, difference } = e.memory;
    const observed = state === 'missed';
    return <div className="record-details">
      <div className="record-heading"><strong>{title(e)}</strong><time>{range(e)}</time></div>
      {e.period && <small>{e.period.threshold}</small>}
      <Pair label={run} value={e.period?.length ?? e.amount} />
      {result && <Pair label={observed ? 'Actual' : e.period ? 'Projected in span' : 'Latest forecast'} value={result} />}
      {difference && <Pair label={observed ? 'Difference' : 'Revision'} value={difference} accent />}
      {previous && <Pair label="Record" value={previous.amount} />}
      <small>{e.summary}</small>
    </div>;
  }
  const awaiting = highlights.awaiting.includes(Math.ceil(point.t / 30) - 1);
  const reading = point.actual ?? point.live ?? point.forecastLine ?? point.poe50;
  const showReading = !focused?.period && !focused?.ramp && (!current || e.period || e.ramp || point.t !== (e.pivot + 1) * 30);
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
      {e.earlier && <Pair label={e.earlier.run} value={e.earlier.amount} />}
      {!e.earlier && original && current && current.channel !== 'poe50' &&
        <Pair label="Day ahead" value={original.amount} />}
      {showReading && reading != null && (
        <Pair label={point.time + (point.actual != null ? ' actual' : point.live != null ? ' live' : ' forecast')}
          value={Math.round(reading).toLocaleString('en-AU') + ' MW'} />
      )}
      {awaiting && <small>Awaiting half-hour actuals</small>}
    </div>
  );
}

// Keep the same accent across the cap, curve, summary and tooltip.
const styles = [
  { color: '#42698d', shape: 'circle' }, { color: '#79567e', shape: 'square' },
  { color: '#88612e', shape: 'triangle' }, { color: '#506b54', shape: 'cross' },
];
const styleFor = (index: number) => styles[index % styles.length];
const isSpan = (e: RecordEvent) => !!(e.period || e.ramp);
export const isPoint = (e: RecordEvent) => !!e.summary && !isSpan(e);
// Ramps run between two readings. A duration includes the full first interval.
export const spanStart = (e: RecordEvent) => (e.start + (e.ramp ? 1 : 0)) * 30;
export const spanEnd = (e: RecordEvent) => (e.end + 1) * 30;
export function recordColor(e: RecordEvent, spans: RecordEvent[]) {
  if (e.memory && !isSpan(e) && e.memory.state !== 'awaiting') return '#6f6a60';
  if (isPoint(e)) return e.major ? '#006960' : '#43736e';
  const index = spans.indexOf(e);
  return index >= 0 ? styleFor(index).color : '#52676a';
}
export const recordKey = (e: RecordEvent) =>
  [e.channel, e.rule, e.start, e.end, e.pivot].join('/');
export const spanHeight = 21;

export function visibleSpans(events: RecordEvent[]) {
  return events.filter(e => isSpan(e) && e.summary).sort((a, b) =>
    spanStart(a) - spanStart(b) || b.end - a.end || Number(!!b.period?.statistical) - Number(!!a.period?.statistical));
}

function SpanSymbol({ index, event }: { index: number; event: RecordEvent }) {
  if (event.ramp) return (
    <g stroke="currentColor" strokeWidth={2} fill="none">
      <path d={event.ramp === 'rise' ? 'M-5 4L5 -4' : 'M-5 -4L5 4'} stroke="var(--card)" strokeWidth={5} />
      <path d={event.ramp === 'rise' ? 'M-5 4L5 -4' : 'M-5 -4L5 4'} />
    </g>
  );
  switch (styleFor(index).shape) {
    case 'circle': return <circle r={4} />;
    case 'square': return <rect x={-4} y={-4} width={8} height={8} />;
    case 'triangle': return <path d="M0 -5L5 4H-5Z" />;
    default: return <path d="M-5 0H5M0 -5V5" stroke={styleFor(index).color} strokeWidth={3} />;
  }
}

interface LinkProps {
  spans: RecordEvent[];
  active?: RecordEvent;
  onHover: (key: string) => void;
  onLeave: (key: string) => void;
  onSelect: (key: string | null) => void;
}

// Use the same interaction for every representation of an event. A shared
// time alone is ambiguous when two durations straddle the same peak.
function link(e: RecordEvent, { onHover, onLeave, onSelect }: LinkProps) {
  const key = recordKey(e);
  return {
    'data-record-key': key,
    onPointerEnter: (ev: React.PointerEvent) => {
      if (ev.pointerType !== 'touch') onHover(key);
    },
    onPointerLeave: () => onLeave(key),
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
  const { highlights, spans, active, since } = props;
  const lines = highlights.events.filter(isPoint)
    .sort((a, b) => Number(b.major) - Number(a.major) || a.pivot - b.pivot).concat(spans);
  const note = lines.some(e => e.trackerOnly || e.history?.some(s => s.includes('*')));
  const hoverNote = [...highlights.events, ...highlights.original].some(e => e.trackerOnly);
  if (!lines.length && !hoverNote) return null;
  return (
    <div className="record-summaries">
      {lines.map(e => {
        const index = spans.indexOf(e);
        const key = recordKey(e);
        const style = { color: recordColor(e, spans) };
        return (
          <button type="button" key={key} className="record-row" {...link(e, props)} data-state={e.memory?.state}
            style={style} aria-pressed={active === e}>
            <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true" fill="currentColor"
              className={e.memory ? 'record-outline' : undefined}>
              {isSpan(e) ? <g transform="scale(.85)"><SpanSymbol index={index} event={e} /></g>
                : e.major ? <path d="M0 -6L6 0L0 6L-6 0Z" /> : <circle r={3.5} />}
            </svg>
            <strong>{title(e)}</strong>
            <span className="record-amount">{e.amount}
              {e.summary !== 'Rare crossing' && <small>{e.summary}</small>}
            </span>
            <time>{e.channel !== 'actual' && channel(e) + ' · '}{range(e)}</time>
          </button>
        );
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
}

export function RecordOverlay(props: OverlayProps) {
  const { xAxisMap, yAxisMap, offset, events, spans, active } = props;
  const x = xAxisMap?.[0]?.scale, y = yAxisMap?.[0]?.scale;
  if (!x || !y) return null;
  const markers = events.filter(isPoint);
  return (
    <g className="record-overlay">
      {spans.map((e, index) => {
        const left = x(spanStart(e)), right = x(spanEnd(e));
        const rowY = 12 + index * spanHeight;
        const color = recordColor(e, spans);
        const selected = e === active;
        const cx = (left + right) / 2;
        return (
          <g key={recordKey(e)} className="record-span" color={color} fill={color} data-state={e.memory?.state}
            opacity={selected ? 1 : active ? 0.35 : 0.8}>
            {selected && offset && <rect x={left} y={offset.top} width={right - left} height={offset.height}
              opacity={0.08} pointerEvents="none" />}
            <g className="record-cap" transform={`translate(0,${rowY})`} {...link(e, props)}
              role="button" tabIndex={0} aria-pressed={selected}
              aria-label={[title(e), channel(e), range(e), e.amount, e.summary].join('. ')}>
              <rect x={left - 8} y={-10} width={right - left + 16} height={20} fill="transparent" />
              <path d={`M${left} 0H${right}M${left} -5v10M${right} -5v10`}
                fill="none" stroke={color} opacity={e.memory && !selected ? 0.5 : 1} strokeWidth={selected ? 2 : 1.4} />
              {e.memory?.progress?.map(segment => <line key={segment.start}
                x1={x(segment.start * 30)} x2={x((segment.end + 1) * 30)}
                stroke={color} strokeWidth={segment.actual ? 3 : 2} opacity={segment.actual ? 1 : 0.7} />)}
              <g className={e.memory ? 'record-outline' : undefined}
                transform={`translate(${cx},0) scale(${selected ? 1 : 0.8})`}><SpanSymbol index={index} event={e} /></g>
            </g>
          </g>
        );
      })}
      {markers.map(e => {
        const t = (e.pivot + 1) * 30;
        const selected = active === e;
        return (
          <g key={recordKey(e)} className="record-marker" color={recordColor(e, spans)} data-state={e.memory?.state}
            transform={`translate(${x(t)},${y(e.value)})`} {...link(e, props)}
            tabIndex={0} role="button" aria-pressed={!!selected}
            aria-label={[...new Set([title(e), channel(e), range(e), e.amount, e.summary, ...(e.history ?? []), ...e.detail])].join('. ')}>
            <circle r={10} fill="currentColor" fillOpacity={selected ? 0.18 : e.major ? 0.1 : 0} />
            {e.major ? (
              <path d="M0 -6L6 0L0 6L-6 0Z" fill="currentColor" stroke="#fcfbf8" strokeWidth={1.5}
                className={e.memory ? 'record-outline' : undefined}
                transform={selected ? 'scale(1.45)' : 'scale(1.25)'} />
            ) : <circle r={selected ? 5.5 : 4.5} fill="currentColor" stroke="#fcfbf8" strokeWidth={1.5} />}
          </g>
        );
      })}
    </g>
  );
}
