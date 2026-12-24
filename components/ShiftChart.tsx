'use client';

import { useEffect, useRef, useState } from 'react';
import { mw, type Series } from '@/lib/diagnostics';

type Trace = { name: string; color: string; values: Series; dashed?: boolean };

export default function ShiftChart({
  labels,
  traces,
  selected,
  onSelect,
  zero,
  height = 200,
  title,
}: {
  labels: string[];
  traces: Trace[];
  selected: number;
  onSelect?: (index: number) => void;
  zero?: boolean;
  height?: number;
  title: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry.contentRect.width)));
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  const values = traces.flatMap((t) => t.values).filter((v): v is number => v != null);
  if (values.length === 0) values.push(0);
  if (zero) values.push(0);
  const min = Math.min(...values),
    max = Math.max(...values);
  const rough = Math.max(1, (max - min) / 4);
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = unit * ([1, 2, 2.5, 5, 10].find((n) => n * unit >= rough) ?? 10);
  const lo = Math.floor(min / step) * step - (min === max ? step : 0);
  const hi = Math.ceil(max / step) * step + (min === max ? step : 0);
  const left = 54,
    right = width - 24;
  const x = (i: number) =>
    labels.length === 1 ? (left + right) / 2 : left + ((right - left) * i) / (labels.length - 1);
  const y = (v: number) => 13 + ((hi - v) / (hi - lo)) * (height - 43);
  const stride = Math.max(
    1,
    Math.ceil((labels.length - 1) / Math.max(1, Math.floor((right - left) / 65))),
  );
  const nearest = (pixel: number) =>
    Math.min(
      labels.length - 1,
      Math.max(0, Math.round(((pixel - left) / (right - left)) * (labels.length - 1))),
    );
  const cursor = hover != null && hover < labels.length ? hover : selected;
  return (
    <div className="ns-plot" ref={host}>
      {!traces.some((t) => t.values.some((v) => v != null)) ? (
        <div className="ns-blank">No comparable readings for this selection.</div>
      ) : (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={title}
          onPointerMove={(e) =>
            setHover(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left))
          }
          onPointerLeave={() => setHover(null)}
          onClick={(e) => onSelect?.(nearest(e.clientX - e.currentTarget.getBoundingClientRect().left))}
        >
          {Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step).map((t) => (
            <g key={t}>
              <line
                x1={left}
                x2={right}
                y1={y(t)}
                y2={y(t)}
                stroke={zero && !t ? 'var(--hot)' : 'var(--rule)'}
                strokeDasharray={zero && !t ? '5 3' : ''}
              />
              <text x={left - 7} y={y(t) + 4} textAnchor="end" fill="var(--soft)">
                {t.toLocaleString('en-AU')}
              </text>
            </g>
          ))}
          {zero && (
            <text x={right} y={y(0) - 4} textAnchor="end" fill="var(--hot)">
              LOR1
            </text>
          )}
          {labels.map(
            (label, i) =>
              i % stride === 0 && (
                <text key={i} x={x(i)} y={height - 9} textAnchor="middle" fill="var(--soft)">
                  {label}
                </text>
              ),
          )}
          <line
            x1={x(cursor)}
            x2={x(cursor)}
            y1={8}
            y2={height - 27}
            stroke="var(--muted)"
            strokeDasharray="3 3"
          />
          {traces.map(({ name, color, dashed, values: series }) => (
            <g key={name}>
              <path
                d={series
                  .map((v, i) =>
                    v == null ? '' : `${series[i - 1] == null ? 'M' : 'L'}${x(i)} ${y(v)}`,
                  )
                  .join(' ')}
                fill="none"
                stroke={color}
                strokeWidth="2"
                strokeDasharray={dashed ? '6 4' : ''}
              />
              {series.map(
                (v, i) =>
                  v != null &&
                  (i === cursor ||
                    i === selected ||
                    series[i - 1] == null ||
                    series[i + 1] == null ||
                    labels.length < 36) && (
                    <circle
                      key={i}
                      cx={x(i)}
                      cy={y(v)}
                      r={i === cursor || i === selected ? 4 : 2}
                      fill={color}
                      stroke="var(--sheet)"
                    />
                  ),
              )}
            </g>
          ))}
        </svg>
      )}
      {hover != null && labels[hover] && (
        <div className="shift-tip" style={x(hover) > width / 2 ? { left: 0 } : { right: 0 }}>
          <b>{labels[hover]} AEST</b>
          {traces.map((t) => (
            <div key={t.name}>
              {t.name} · {mw(t.values[hover])}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
