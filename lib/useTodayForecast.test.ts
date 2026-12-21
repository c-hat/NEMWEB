import { act, renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildLiveOnlyDayData } from './liveDay';
import { fetchToday } from './dataClient';
import { useTodayForecast } from './useTodayForecast';

vi.mock('./dataClient', () => ({ fetchToday: vi.fn() }));
const fetchMock = vi.mocked(fetchToday);
const interval = 5 * 60_000;

function plume(date: string) {
  const day = buildLiveOnlyDayData(date);
  day.forecastIssuedAt = '2026-12-21T17:00+10:00';
  day.regions.NSW1.demand.poe50.fill(5000);
  return day;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-22T06:00:00+10:00'));
  fetchMock.mockReset();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('useTodayForecast', () => {
  it('recovers a late plume after a failed request and ignores yesterday', async () => {
    fetchMock.mockRejectedValueOnce(new Error('404'));
    const initial = buildLiveOnlyDayData('2026-12-22');
    const { result } = renderHook(() => useTodayForecast(initial));
    await act(async () => {});
    fetchMock.mockResolvedValueOnce(plume('2026-12-21'));
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(result.current?.forecastIssuedAt).toBe('');
    const published = plume('2026-12-22');
    fetchMock.mockResolvedValue(published);
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(result.current).toBe(published);
    fetchMock.mockRejectedValue(new Error('503'));
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(result.current).toBe(published);
  });

  it('drops the old plume at AEST midnight and recovers on visibility return', async () => {
    vi.setSystemTime(new Date('2026-12-21T23:58:00+10:00'));
    const initial = plume('2026-12-21');
    fetchMock.mockResolvedValue(initial);
    const { result } = renderHook(() => useTodayForecast(initial));
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(result.current?.tradingDate).toBe('2026-12-22');
    expect(result.current?.forecastIssuedAt).toBe('');
    const published = plume('2026-12-22');
    fetchMock.mockResolvedValue(published);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(result.current).toBe(published);
  });

  it('does not replace the new trading day with a response from before midnight', async () => {
    vi.setSystemTime(new Date('2026-12-21T23:59:00+10:00'));
    let resolve!: (day: ReturnType<typeof plume>) => void;
    fetchMock.mockReturnValue(new Promise((done) => { resolve = done; }));
    const initial = plume('2026-12-21');
    const { result, unmount } = renderHook(() => useTodayForecast(initial));
    vi.setSystemTime(new Date('2026-12-22T00:01:00+10:00'));
    await act(async () => { resolve(initial); });
    fetchMock.mockRejectedValue(new Error('not published yet'));
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(result.current?.tradingDate).toBe('2026-12-22');
    expect(result.current?.forecastIssuedAt).toBe('');
    unmount();
    const count = fetchMock.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(interval); });
    expect(fetchMock).toHaveBeenCalledTimes(count);
  });
});
