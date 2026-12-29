import { expect, test, type Page } from '@playwright/test';
import { buildLiveOnlyDayData } from '../lib/liveDay';

const date = '2026-01-27';
async function fixture(page: Page, available = true, ranked = false) {
  const day = buildLiveOnlyDayData(date);
  day.forecastIssuedAt = '2026-01-26T17:00+10:00';
  for (const { demand } of Object.values(day.regions)) {
    demand.poe50.fill(1800);
    demand.poe90.fill(1600);
    demand.poe10.fill(2000);
    demand.actual.fill(1800);
    demand.actual[33] = 1920;
    demand.actual[34] = 1990;
    demand.actual[35] = 2100;
  }
  const reference = {
    since: '2024-12-01', days: 400, yearDays: 365, season: 'Summer', allowance: 150, excluded: [],
    rules: ranked ? {
      high: { top: [10800, 10600, 10400, 10300, 10200] },
      down1: { top: [1600, 1550, 1540, 1500, 1200] },
      up3: { record: { value: 1400, date: '2025-01-01' } },
    } : { high: { record: { value: 10000, date: '2025-02-01' } } },
    thresholds: [
      { key: 'above9500', mw: 9500, below: false, stat: true, days: 20, top: [2, 1, 1, 1, 1, 1] },
      { key: 'above9700', mw: 9700, below: false, stat: false, days: 1, top: [1] }],
  };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let json: unknown;
    if (path.includes('/forecast-records')) {
      if (!available) return route.fulfill({ status: 404, json: {} });
      const dated = url.searchParams.has('date') || path.endsWith(date + '.json');
      const data = dated ? { tradingDate: date, regions: { NEM: { demand: reference } } } :
        { through: '2026-03-01', regions: { NEM: { demand: { changes: { high: [
          { value: 10500, date }, { value: 10600, date: '2026-02-15' },
        ] } } } } };
      json = { id: 'forecast-records', version: '1.0.0', data };
    } else if (path.endsWith('/api/days') || path.endsWith('/data/index.json')) json = [{ date }];
    else if (path.endsWith('/api/latest') || path.endsWith('/data/latest.json')) json = { date };
    else if (path.endsWith('/api/live') || path.endsWith('/today-live.json'))
      json = { updatedAt: date, regions: {} };
    else if (path.includes('/api/day/') || path.endsWith('/today.json') || path.endsWith(date + '.json'))
      json = day;
    else if (path.includes('/api/analyses/') || path.endsWith('/demand-error-rankings.json'))
      json = { data: { regions: {} }, regions: {} };
    else return route.continue();
    await route.fulfill({ json });
  });
  await page.goto('/');
  await expect(page.locator('#date-select')).toHaveValue(date);
  return page.getByRole('region', { name: 'NEM — Demand forecast chart' });
}

test('inspects a dated record on hover or keyboard and clears on region change', async ({ page }) => {
  const chart = await fixture(page);
  const marker = chart.locator('.record-marker');
  await expect(marker).toHaveCount(1);
  await expect(chart.locator('.record-details')).not.toBeVisible();
  await expect(chart.locator('.record-summaries')).toContainText('1 h above 9,700 MW');
  await expect(chart.locator('.record-note')).toHaveCount(1);
  await expect(chart.locator('.record-note')).toContainText('Based on tracker data since 1 Dec 2024');
  await expect(chart.locator('.record-span')).toHaveCount(2);
  await expect(chart.locator('.record-span text, .record-overlay [stroke-dasharray]')).toHaveCount(0);
  await expect(chart.locator('.record-cap circle')).toHaveCount(1);
  await expect(chart.locator('.record-cap path')).toHaveCount(2);
  const spanWidths = await chart.locator('.record-cap path').evaluateAll(paths =>
    paths.map(path => path.getBoundingClientRect().width));
  expect(spanWidths[0] / spanWidths[1]).toBeCloseTo(1.5, 2);
  await expect(chart.locator('.record-summaries')).toContainText('1 h 30 min above 9,500 MW');
  const firstPeriod = chart.locator('button.record-row').filter({ hasText: 'Sustained high demand' });
  await firstPeriod.click();
  await expect(chart.locator('.record-span > rect')).toHaveCount(1);
  await firstPeriod.press('Escape');
  const peakRow = chart.locator('button.record-row').filter({ hasText: /^High demand/ });
  await peakRow.hover();
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await expect(chart.locator('.record-details:visible strong')).toHaveText('High demand*');
  await page.mouse.move(2, 2);
  await expect(marker).toHaveAttribute('aria-pressed', 'false');
  await marker.hover();
  await expect(peakRow).toHaveAttribute('aria-pressed', 'true');
  await expect(chart.locator('.record-details:visible .record-gap span')).toHaveText(['Above record', '500 MW']);
  await expect(chart.locator('.record-details:visible')).not.toContainText('since');
  await expect(chart.locator('.record-details:visible strong')).toHaveText('High demand*');
  await expect(chart.locator('.record-details:visible')).toContainText('Surpassed 15 Feb 2026');
  await page.mouse.move(2, 2);
  await expect(chart.locator('.record-details')).not.toBeVisible();
  await marker.focus();
  await expect(chart.locator('.record-pinned')).toContainText('10,600 MW');
  await page.keyboard.press('Escape');
  await expect(chart.locator('.record-details')).not.toBeVisible();
  await page.keyboard.press('Enter');
  await expect(chart.locator('.record-pinned')).toBeVisible();
  await page.getByRole('button', { name: 'VIC', exact: true }).click();
  await expect(page.locator('.record-marker')).toHaveCount(0);
  await expect(page.locator('.record-details')).toHaveCount(0);
});

test('duration caps and rows share the tooltip without extra curve markers', async ({ page }) => {
  const chart = await fixture(page);
  await expect(chart.locator('.record-span')).toHaveCount(2);
  await expect(chart.locator('.record-period-marker, .record-span > line')).toHaveCount(0);
  for (const [i, name] of ['Sustained high demand', 'Demand milestone'].entries()) {
    const row = chart.locator('button.record-row').filter({ hasText: name });
    const span = chart.locator('.record-span').nth(i);
    const cap = span.locator('.record-cap');
    const accent = await cap.evaluate(el => getComputedStyle(el).fill);
    await expect(row.locator('strong')).toHaveCSS('color', accent);
    await cap.hover();
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await expect(span.locator(':scope > rect')).toHaveCount(1);
    await expect(chart.locator('.record-details:visible strong')).toHaveText(name + '*');
    await expect(chart.locator('.record-details:visible strong')).toHaveCSS('color', accent);
    await expect(chart.locator('.record-details:visible .record-gap')).toHaveCSS('color', accent);
    await page.mouse.move(1, 1);
    await expect(row).toHaveAttribute('aria-pressed', 'false');
    await row.focus();
    await expect(cap).toHaveAttribute('aria-pressed', 'true');
    await row.press('Escape');
    await expect(cap).toHaveAttribute('aria-pressed', 'false');
  }
});

test('ranked peaks get a linked dot and ramps span their exact endpoints', async ({ page }) => {
  const chart = await fixture(page, true, true);
  const peak = chart.locator('.record-row').filter({ hasText: /^High demand/ });
  await expect(peak).toContainText('Third-highest in 12 months');
  const dot = chart.locator('.record-marker');
  await expect(dot).toHaveCount(1);
  await expect(dot.locator('path')).toHaveCount(0);
  await dot.hover();
  await expect(peak).toHaveAttribute('aria-pressed', 'true');
  await expect(chart.locator('.record-details:visible')).toContainText('Third-highest');
  await peak.hover();
  await expect(dot).toHaveAttribute('aria-pressed', 'true');
  const fall = chart.getByRole('button', { name: /Demand fall/ }).and(chart.locator('.record-cap'));
  const rise = chart.getByRole('button', { name: /Demand rise/ }).and(chart.locator('.record-cap'));
  // Measure the SVG path itself, excluding the stroke and hit target.
  const extent = (cap: typeof fall) => cap.locator(':scope > path').evaluate(el => {
    const { x, width } = el.getBoundingClientRect();
    return { x, width };
  });
  const down = await extent(fall);
  const up = await extent(rise);
  expect(up.width / down.width).toBeCloseTo(3, 1);
  const peakBox = (await dot.boundingBox())!;
  expect(down.x).toBeCloseTo(peakBox.x + peakBox.width / 2, 1);
  expect(up.x + up.width).toBeCloseTo(down.x, 1);
  await fall.focus();
  await expect(chart.locator('.record-details:visible')).toContainText('18:00–19:00');
  await expect(chart.locator('.record-row[aria-pressed=true]')).toContainText('Demand fall');
  await chart.locator('.record-row').filter({ hasText: 'Demand rise' }).hover();
  await expect(rise).toHaveAttribute('aria-pressed', 'true');
});

test.describe('narrow screen', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 820 } });
  test('tap shows comparison below the plot and outside tap clears it', async ({ page }) => {
    const chart = await fixture(page);
    await chart.locator('.record-marker').tap();
    await expect(chart.locator('.record-panel .record-gap span')).toHaveText(['Above record', '500 MW']);
    expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
    await chart.locator('h3').tap();
    await expect(chart.locator('.record-panel')).toBeEmpty();
    await chart.locator('.record-cap').first().tap();
    await expect(chart.locator('.record-panel strong')).toHaveText('Sustained high demand*');
    const color = await chart.locator('.record-cap').first().evaluate(el => getComputedStyle(el).fill);
    await expect(chart.locator('.record-panel strong')).toHaveCSS('color', color);
    await expect(chart.locator('.record-panel .chart-tooltip')).toHaveCSS('border-left-color', color);
    await chart.locator('.record-row').first().tap();
    await expect(chart.locator('.record-marker')).toHaveAttribute('aria-pressed', 'true');
    await expect(chart.locator('.record-panel strong')).toHaveText('High demand*');
  });
});

test('unavailable comparisons leave the base plot intact', async ({ page }) => {
  const chart = await fixture(page, false);
  await expect(chart.locator('.recharts-line-curve').last()).toBeVisible();
  await expect(chart.locator('.record-overlay, .record-summaries')).toHaveCount(0);
});

test('replays a withdrawn peak on reload and keeps historical charts actual-only', async ({ page }) => {
  const today = '2026-12-29', prior = '2026-12-28';
  const now = today + 'T18:15:00+10:00';
  await page.clock.setFixedTime(new Date(now));
  const day = buildLiveOnlyDayData(today);
  const previous = buildLiveOnlyDayData(prior);
  const regions = Object.keys(day.regions);
  const regional = (v: number) => Object.fromEntries(regions.map(r => [r,
    Array.from({ length: 48 }, (_, i) => i === 35 ? v / 5 : null)]));
  for (const region of Object.values(previous.regions)) {
    region.demand.poe50[35] = 6800;
    region.demand.actual[35] = 6000;
  }
  let actual: number | null = null;
  let archiveRequests = 0;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let json: unknown;
    if (path.includes('/forecast-records')) {
      const d = url.searchParams.get('date') ?? path.split('/').at(-1)?.slice(0, 10);
      json = { id: 'forecast-records', version: '1.0.0', data: { tradingDate: d, regions: { NEM: { demand: {
        since: '2025-05-12', days: 580, yearDays: 361, allowance: 150, season: 'Summer',
        excluded: [], thresholds: [], rules: { high: { record: { value: 33645, date: '2026-01-07' } } },
      } } } } };
    } else if (path.includes('/diagnostics/')) {
      archiveRequests++;
      json = { tradingDate: today, updatedAt: now, runs: [{
        runAt: today + 'T16:30:00+10:00', generatedAt: today + 'T16:02:00+10:00',
        series: { demand: regional(33790) },
      }], observations: { demand: actual == null ? {} : Object.fromEntries(
        Object.entries(regional(actual)).map(([r, values]) => [r, { actual: values }])) } };
    } else if (path.endsWith('/api/days') || path.endsWith('/data/index.json')) json = [{ date: prior }];
    else if (path.endsWith('/api/latest') || path.endsWith('/data/latest.json')) json = { date: prior };
    else if (path.endsWith('/api/live') || path.endsWith('/today-live.json'))
      json = { updatedAt: now, regions: { NEM: { demand: [{ ts: today + 'T18:00+10:00', value: 35000 }], rooftopPv: [] } } };
    else if (path.endsWith('/today.json') || path.endsWith('/api/day/' + today)) json = day;
    else if (path.endsWith(prior + '.json') || path.endsWith('/api/day/' + prior)) json = previous;
    else if (path.includes('/api/analyses/') || path.endsWith('/demand-error-rankings.json'))
      json = { data: { regions: {} }, regions: {} };
    else return route.continue();
    await route.fulfill({ json });
  });
  await page.goto('/');
  const chart = page.getByRole('region', { name: 'NEM — Demand forecast chart' });
  const row = chart.locator('button.record-row').first();
  await expect(row).toContainText('Awaiting actuals');
  await expect(chart.locator('.record-marker')).toHaveAttribute('data-state', 'awaiting');
  actual = 32493;
  await page.reload();
  await expect(row).toContainText('Forecast missed');
  const marker = chart.locator('.record-marker[data-state="missed"]');
  await marker.hover();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  const detail = chart.locator('.record-details:visible');
  for (const value of ['16:30 run', '33,790 MW', '32,493 MW', '−1,297 MW']) await expect(detail).toContainText(value);
  const before = archiveRequests;
  await page.locator('#date-select').fill(prior);
  await expect(chart.locator('.record-overlay')).toHaveCount(0);
  await expect(chart.locator('.record-summaries')).toHaveCount(0);
  await expect(chart.locator('.record-details')).toHaveCount(0);
  expect(archiveRequests).toBe(before);
});
