import * as api from './api';
import * as staticData from './data';
import { USE_API_DATA } from './dataSource';

export function fetchIndex(): Promise<staticData.IndexEntry[]> {
  return USE_API_DATA ? api.getDays() : staticData.fetchIndex();
}

export function fetchLatest(): Promise<staticData.LatestEntry> {
  return USE_API_DATA ? api.getLatest() : staticData.fetchLatest();
}

export function fetchDay(date: string): Promise<staticData.DayData> {
  return USE_API_DATA ? api.getDay(date) : staticData.fetchDay(date);
}

export function fetchToday(): Promise<staticData.DayData> {
  if (!USE_API_DATA) return staticData.fetchToday();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Brisbane' }).format(
    new Date(),
  );
  return api.getDay(today, true);
}

export function fetchRankings(): Promise<staticData.Rankings> {
  return USE_API_DATA ? api.getDemandErrorRankings() : staticData.fetchRankings();
}

export {
  buildNemRegion,
  formatDisplayDate,
  formatIssued,
  REGION_LABELS,
  REGIONS,
  SELECTABLE_REGIONS,
} from './data';

export type {
  DayData,
  IndexEntry,
  LatestEntry,
  Metric,
  RankingEntry,
  Rankings,
  Region,
  RegionData,
  SelectableRegion,
} from './data';

export async function fetchRecords<T>(date?: string): Promise<T> {
  const path = `${process.env.NEXT_PUBLIC_BASE_PATH || ''}/data/forecast-records/${date ?? 'current'}.json`;
  let payload: api.AnalysisPayload<T>;
  if (USE_API_DATA) payload = await api.getRecords<T>(date);
  else {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) throw new Error('No record comparison');
    payload = await response.json();
  }
  if (payload.id !== 'forecast-records' || payload.version !== '1.0.0' || !payload.data)
    throw new Error('Unsupported record comparison');
  return payload.data;
}
