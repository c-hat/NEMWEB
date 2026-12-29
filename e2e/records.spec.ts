import { expect, test, type Page } from '@playwright/test';
import { buildLiveOnlyDayData } from '../lib/liveDay';

const date = '2026-01-27';
async function fixture(page: Page, available = true) {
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
    rules: { high: { record: { value: 10000, date: '2025-02-01' } } },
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

test('centres both duration symbols and links each to the right span even over a peak', async ({ page }) => {
  const chart = await fixture(page);
  await expect(chart.locator('.record-span')).toHaveCount(2);
  const diamond = await chart.locator('.record-marker path').boundingBox();
  for (const [i, name] of ['Sustained high demand', 'Demand milestone'].entries()) {
    const row = chart.locator('button.record-row').filter({ hasText: name });
    const span = chart.locator('.record-span').nth(i);
    const marker = span.locator('.record-period-marker');
    const accent = await marker.evaluate(el => getComputedStyle(el).fill);
    const symbol = marker.locator('g');
    const restingWidth = (await symbol.boundingBox())!.width;
    expect(restingWidth).toBeLessThan(diamond!.width * 0.6);
    await expect(row.locator('strong')).toHaveCSS('color', accent);
    const mid = await span.locator('.record-cap path').evaluate(el => {
      const r = el.getBoundingClientRect();
      return (r.left + r.right) / 2;
    });
    for (const target of [span.locator('.record-cap g'), marker]) {
      const box = (await target.boundingBox())!;
      expect(box.x + box.width / 2).toBeCloseTo(mid, 1);
      await target.hover();
      await expect(row).toHaveAttribute('aria-pressed', 'true');
      await expect(span.locator(':scope > rect')).toHaveCount(1);
      await expect(chart.locator('.record-details:visible strong')).toHaveText(name + '*');
      await expect(chart.locator('.record-details:visible strong')).toHaveCSS('color', accent);
      await expect(chart.locator('.record-details:visible .record-gap')).toHaveCSS('color', accent);
      expect((await symbol.boundingBox())!.width).toBeGreaterThan(restingWidth);
      await page.mouse.move(1, 1);
      await expect(row).toHaveAttribute('aria-pressed', 'false');
    }
    await row.focus();
    await expect(marker).toHaveAttribute('aria-pressed', 'true');
    await expect(chart.locator('.record-details:visible strong')).toHaveCSS('color', accent);
    await row.press('Escape');
    await expect(marker).toHaveAttribute('aria-pressed', 'false');
  }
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
    await chart.locator('.record-period-marker').first().tap();
    await expect(chart.locator('.record-panel strong')).toHaveText('Sustained high demand*');
    const color = await chart.locator('.record-period-marker').first().evaluate(el => getComputedStyle(el).fill);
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
