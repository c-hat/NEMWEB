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
    if (path.includes('/forecast-records')) {
      // Leave the new day without a comparison until its own reference arrives.
      body = { id: 'forecast-records', version: '1.0.0', data: {
        tradingDate: '2026-12-22',
        regions: { NEM: { demand: {
          since: '2025-05-12', days: 500, yearDays: 365, season: 'Summer', allowance: 150,
          excluded: [], thresholds: [], rules: { high: { record: { value: 495, date: '2026-01-01' } } },
        } } },
      } };
    } else if (path.endsWith('/api/days') || path.endsWith('/data/index.json')) body = [{ date: '2026-12-21' }];
    else if (path.endsWith('/api/latest') || path.endsWith('/data/latest.json'))
      body = { date: '2026-12-21' };
    else if (path.endsWith('/api/live') || path.endsWith('/today-live.json'))
      body = {
        updatedAt: '2026-12-22T23:50:00+10:00',
        regions: { NEM: { demand: [{ ts: '2026-12-22T23:45:00+10:00', value: 500 }], rooftopPv: [] } },
      };
    else if (path.endsWith('/data/today.json') || /\/api\/day\/2026-12-(22|23)$/.test(path))
      body = plume(publishedDate);
    else if (path.endsWith('/api/day/2026-12-21') || path.endsWith('/data/2026-12-21.json'))
      body = plume('2026-12-21');
    else if (path.includes('/api/analyses/') || path.endsWith('/data/demand-error-rankings.json'))
      body = { data: { regions: {} }, regions: {} };
    else return route.continue();
    await route.fulfill({ json: body });
  });
  await page.goto('/');
  await expect(page.locator('#date-select')).toHaveValue('2026-12-22');
  await expect(
    page.getByText('Day-ahead forecast bands are awaiting publication. Retrying automatically.'),
  ).toBeVisible();
  publishedDate = '2026-12-22';
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('.forecast-issued')).toBeVisible();
  await expect(page.locator('.recharts-area path.recharts-area-area').first()).toBeVisible();
  await expect(page.locator('.record-marker')).toHaveCount(1);
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('#date-select')).toHaveValue('2026-12-23');
  await expect(page.locator('.forecast-issued')).toHaveCount(0);
  await expect(page.locator('.record-marker')).toHaveCount(0);
  publishedDate = '2026-12-23';
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('.forecast-issued')).toBeVisible();
  await expect(page.locator('.record-marker')).toHaveCount(0);
  await page.locator('#date-select').fill('2026-12-21');
  await expect(page.locator('#date-select')).toHaveValue('2026-12-21');
  await page.clock.runFor(5 * 60_000);
  await expect(page.locator('#date-select')).toHaveValue('2026-12-21');
});

test('renders the forecast tracker from the configured data source', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'NEMWEB Forecast Tracker' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Forecast tracker' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: /System vulnerability/i })).toHaveAttribute(
    'aria-selected',
    'false',
  );
  await expect(page.locator('#date-select')).toHaveValue(/\d{4}-\d{2}-\d{2}/);
  await expect(page.getByRole('region', { name: /NEM — Demand forecast chart/i })).toBeVisible();
  await expect(page.getByRole('region', { name: /NEM — Rooftop PV forecast chart/i })).toBeVisible();
  await expect(
    page.getByRole('region', { name: /NEM demand and rooftop forecast error comparison chart/i }),
  ).toBeVisible();

  await expect(page.getByRole('tab')).toHaveText([
    'Forecast tracker', 'Forecast diagnostics', 'System vulnerability', 'Historical records',
  ]);
  await expect(page.locator('#errors-select')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Historical records' }).click();
  await expect(page.getByRole('heading', { name: /Largest demand errors/ })).toBeVisible();
  await page.getByRole('button', { name: 'QLD', exact: true }).click();
  const firstRankedDay = page.locator('#history-panel li button').first();
  await expect(firstRankedDay).toContainText(/\d{2}\/\d{2}\/\d{4}/);
  await expect(firstRankedDay).toContainText(/MW/);
  const rankedDate = await firstRankedDay.getAttribute('value');
  expect(rankedDate).not.toBeNull();
  await firstRankedDay.click();
  await expect(page.getByRole('tab', { name: 'Forecast tracker' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: 'QLD', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#date-select')).toHaveValue(rankedDate!);
  await expect(page.locator('.forecast-issued')).toHaveText(
    /^Day-ahead POE forecast issued\d{2}\/\d{2}\/\d{4} · \d{2}:\d{2} AESTPOE50 line · POE10–POE90 band$/,
  );
});

test('links reserve inspection and historical revisions, retaining date and region', async ({
  page,
}) => {
  const date = '2026-12-06';
  const day = buildLiveOnlyDayData(date);
  const ts = day.regions.NSW1.demand.intervals[2];
  day.regions.NSW1.demand.poe50[2] = 7121;
  day.regions.NSW1.demand.actual[2] = 7386;
  day.forecastIssuedAt = '2026-12-05T17:00:00+10:00';
  await page.clock.install({ time: new Date('2026-12-06T00:15:00+10:00') });
  const archive = {
    tradingDate: date,
    updatedAt: ts,
    observations: {},
    runs: [7318, 7328, 7318].map((value, i) => ({
      runAt: ['00:00', '00:30', '01:00'].map((t) => date + 'T' + t + ':00+10:00')[i],
      generatedAt: [
        '2026-12-05T23:32:00+10:00',
        '2026-12-06T00:02:00+10:00',
        '2026-12-06T00:32:00+10:00',
      ][i],
      firstSeenAt: ts,
      series: { demand: { NSW1: [null, null, value] } },
    })),
  };
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown;
    if (path.endsWith('/api/days') || path.endsWith('/data/index.json')) body = [{ date }];
    else if (path.endsWith('/api/latest') || path.endsWith('/data/latest.json')) body = { date };
    else if (path.includes('/diagnostics/' + date)) body = archive;
    else if (path.endsWith('/api/system-context') || path.endsWith('/system-context.json'))
      body = {
        updatedAt: '2026-12-06T00:15:00+10:00',
        sources: {},
        recentDemand: { NSW1: Array(60).fill([400, 500, 750]) },
        reserve: {
          regions: {
            NSW1: {
              intervals: [
                { ts: day.regions.NSW1.demand.intervals[1], demandPoe50Mw: 500, windUigfMw: 0, solarUigfMw: 0 },
                { ts, lor1Mw: 1000, maxSpareCapacityMw: 900, lorCondition: 1, demandPoe50Mw: 700, windUigfMw: 0, solarUigfMw: 0 },
              ],
            },
          },
        },
      };
    else if (path.endsWith('/api/live') || path.endsWith('/today-live.json'))
      body = { updatedAt: ts, regions: {} };
    else if (path.endsWith('/api/day/' + date) || path.endsWith('/data/today.json')) body = day;
    else if (path.includes('/analyses/') || path.endsWith('rankings.json'))
      body = { regions: {}, data: { regions: {} } };
    else return route.continue();
    return route.fulfill({ json: body });
  });
  await page.goto('/');
  await expect(page.locator('#date-select')).toHaveValue(date);
  await page.getByRole('button', {name:'VIC',exact:true}).click();
  await page.locator('#system-tab').click();
  await expect(page.getByText(/100 MW below LOR1/)).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.getByText(/60 of 60 recent days/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBe(360);
  await page.locator('.ns-focus').getByText('Inspect demand').click();
  await expect(page.getByRole('heading', { name: 'NSW · Demand' })).toBeVisible();
  await expect(page.getByLabel('Interval ending')).toHaveValue('2');
  await expect(page.locator('#ns-readout')).toContainText('+207 MW');
  await page.getByRole('combobox', { name: 'Forecast run' }).selectOption({ label: '00:00' });
  await expect(page.locator('#ns-readout')).toContainText('+197 MW');
  await page.getByLabel('Interval ending').selectOption('18');
  for (const name of ['Wind', 'Utility solar', 'Rooftop PV', 'Demand']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByLabel('Interval ending')).toHaveValue('18');
    await expect(page.getByText(/Forecast revisions for 09:00–09:30 AEST/)).toBeVisible();
    const generation = name === 'Wind' || name === 'Utility solar';
    await expect(page.getByText(/Fleet coverage unverified/)).toHaveCount(generation ? 1 : 0);
    await expect(page.locator('.ns-key')).toContainText(generation ? 'Actuals*' : 'Actuals');
    await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBe(360);
  }
  await page.locator('#forecast-tab').click();
  await expect(page.locator('#date-select')).toHaveValue(date);
  await expect(page.getByRole('region', { name: /VIC — Demand forecast chart/ })).toBeVisible();
  await expect(page.locator('.region-switcher .active')).toHaveText('VIC');
});

test('keeps the selected date across archive gaps and loads unlisted days when available', async ({ page }) => {
  const first = '2026-12-23', last = '2026-12-28';
  await page.clock.install({ time: new Date('2026-12-29T12:00:00+10:00') });
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    const match = path.match(/\/(?:api\/day|data)\/(2026-12-\d{2})(?:\.json)?$/);
    if (path.endsWith('/api/days') || path.endsWith('/data/index.json'))
      return route.fulfill({ json: [{ date: first }, { date: last }] });
    if (path.endsWith('/api/latest') || path.endsWith('/data/latest.json'))
      return route.fulfill({ json: { date: last } });
    if (path.endsWith('/api/live') || path.endsWith('/today-live.json'))
      return route.fulfill({ json: { updatedAt: last, regions: {} } });
    if (match?.[1] === '2026-12-26')
      return route.fulfill({ status: 404, json: {} });
    if (match || path.endsWith('/data/today.json')) {
      const day = buildLiveOnlyDayData(match?.[1] ?? '2026-12-29');
      day.forecastIssuedAt = day.tradingDate + 'T00:00+10:00';
      return route.fulfill({ json: day });
    }
    if (path.includes('/analyses/') || path.includes('/forecast-records/') || path.endsWith('rankings.json'))
      return route.fulfill({ json: { data: { regions: {} }, regions: {} } });
    return route.continue();
  });
  await page.goto('/');
  const date = page.locator('#date-select');
  await expect(date).toHaveValue('2026-12-29');
  await date.fill('2026-12-26');
  await expect(page.getByText(/Data for 26\/12\/2026 is unavailable/)).toBeVisible();
  await expect(date).toHaveValue('2026-12-26');
  await expect(page.locator('.forecast-issued')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(date).toHaveValue(last);
  await date.fill('2026-12-25');
  await expect(page.locator('.forecast-issued')).toContainText('25/12/2026');
  await date.fill('2026-12-26');
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(date).toHaveValue('2026-12-25');
});
