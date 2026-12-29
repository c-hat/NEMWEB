import { useEffect, useState } from 'react';
import { fetchRankings, formatDisplayDate, REGION_LABELS, type Rankings, type SelectableRegion } from '@/lib/dataClient';

interface Props {
  region: SelectableRegion;
  onOpen: (date: string) => void;
}

export default function HistoricalRecords({ region, onOpen }: Props) {
  const [rankings, setRankings] = useState<Rankings | null>();
  useEffect(() => {
    let cancelled = false;
    fetchRankings().then(
      data => { if (!cancelled) setRankings(data); },
      () => { if (!cancelled) setRankings(null); },
    );
    return () => { cancelled = true; };
  }, []);

  const rows = rankings?.regions?.[region] ?? [];
  const max = rows[0]?.maeMw || 1;
  const label = REGION_LABELS[region];
  return (
    <section className="history-errors chart-card" aria-labelledby="errors-title">
      <h2 id="errors-title">Largest demand errors <span>· {label}</span></h2>
      <p>Days ranked by the average absolute difference between day-ahead POE50 and actual demand.
        Select a day to open it in Forecast tracker.</p>
      {rows.length ? (
        <ol>
          {rows.map((row, i) => (
            <li key={row.date}>
              <button type="button" value={row.date} onClick={() => onOpen(row.date)}>
                <span className="history-rank">{i + 1}</span>
                <time dateTime={row.date}>{formatDisplayDate(row.date)}</time>
                <span className="history-bar" aria-hidden="true">
                  <span style={{ width: (row.maeMw / max * 100) + '%' }} />
                </span>
                <strong>{Math.round(row.maeMw).toLocaleString('en-AU')} MW</strong>
                <span className="history-coverage">{row.intervals}/48 intervals</span>
                <span aria-hidden="true">→</span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p role="status">{rankings === undefined ? 'Loading rankings…'
          : rankings === null ? 'Demand error rankings are unavailable.'
          : `No ranked days for ${label}.`}</p>
      )}
    </section>
  );
}
