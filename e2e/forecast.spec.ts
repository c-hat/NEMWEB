import { expect, test } from '@playwright/test';
import { buildLiveOnlyDayData } from '../lib/liveDay';

test('recovers late plumes and rolls an open live chart across AEST midnight', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-22T23:50:00+10:00') });
  await page.clock.pauseAt(new Date('2026-12-22T23:50:00+10:00'));
  let publishedDate = '2026-12-21';
  function plume(date: string) {
    const day = buildLiveOnlyDayData(date);
    day.forecastIssuedAt = `${date}T17:00+10:00`;
    for (const region of Object.values(day.regions)) {
      for (const metric of Object.values(region)) {
        metric.poe10.fill(120);
        metric.poe50.fill(100);
        metric.poe90.fill(80);
      }
    }
    return day;
  }
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown;
    if (path.endsWith('/api/days') || path.endsWith('/data/index.json')) body = [{ date: '2026-12-21' }];
    else if (path.endsWith('/api/latest') || path.endsWith('/data/latest.json')) body = { date: '2026-12-21' };
    else if (path.endsWith('/api/live') || path.endsWith('/today-live.json')) body = {
      updatedAt: '2026-12-22T23:50:00+10:00',
      regions: { NEM: { demand: [{ ts: '2026-12-22T23:45:00+10:00', value: 500 }], rooftopPv: [] } },
    };
    else if (path.endsWith('/data/today.json') || /\/api\/day\/2026-12-(22|23)$/.test(path)) body = plume(publishedDate);
    else if (path.endsWith('/api/day/2026-12-21') || path.endsWith('/data/2026-12-21.json')) body = plume('2026-12-21');
    else if (path.includes('/api/analyses/') || path.endsWith('/data/demand-error-rankings.json')) body = { data: { regions: {} }, regions: {} };
    else return route.continue();
    await route.fulfill({ json: body });
  });
  await page.goto('/');
  await expect(page.locator('#date-select')).toHaveValue('2026-12-22');
  await expect(page.getByText('Day-ahead forecast bands are awaiting publication. Retrying automatically.')).toBeVisible();
  publishedDate = '2026-12-22';
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('.forecast-issued')).toBeVisible();
  await expect(page.locator('.recharts-area path.recharts-area-area').first()).toBeVisible();
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('#date-select')).toHaveValue('2026-12-23');
  await expect(page.locator('.forecast-issued')).toHaveCount(0);
  publishedDate = '2026-12-23';
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('.forecast-issued')).toBeVisible();
  await page.locator('#date-select').fill('2026-12-21');
  await expect(page.locator('#date-select')).toHaveValue('2026-12-21');
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('#date-select')).toHaveValue('2026-12-21');
});

test('renders the forecast tracker from the configured data source', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'NEMWEB Forecast Tracker' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Forecast tracker' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: /Meteorological context/i })).toHaveAttribute('aria-selected', 'false');
  await expect(page.locator('#date-select')).toHaveValue(/\d{4}-\d{2}-\d{2}/);
  await expect(page.getByRole('region', { name: /NEM — Demand forecast chart/i })).toBeVisible();
  await expect(page.getByRole('region', { name: /NEM — Rooftop PV forecast chart/i })).toBeVisible();
  await expect(
    page.getByRole('region', { name: /NEM demand and rooftop forecast error comparison chart/i }),
  ).toBeVisible();

  const firstRankedDay = page.locator('#errors-select option').nth(1);
  await expect(firstRankedDay).toHaveText(/^1\. \d{2}\/\d{2}\/\d{4} · [\d,]+ MW avg$/);
  const rankedDate = await firstRankedDay.getAttribute('value');
  expect(rankedDate).not.toBeNull();

  await page.locator('#errors-select').selectOption(rankedDate!);
  await expect(page.locator('#date-select')).toHaveValue(rankedDate!);
  await expect(page.locator('.forecast-issued')).toHaveText(
    /^Day-ahead POE forecast issued\d{2}\/\d{2}\/\d{4} · \d{2}:\d{2} AESTPOE50 line · POE10–POE90 band$/,
  );
});
