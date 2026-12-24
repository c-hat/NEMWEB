import assert from 'node:assert/strict';
import test from 'node:test';
import { forecastReady } from './forecast';
import worker from './index';

function plume(date: string) {
  return {
    tradingDate: date,
    regions: Object.fromEntries(['NSW1', 'VIC1', 'QLD1', 'SA1', 'TAS1'].map((code) => [code,
      Object.fromEntries(['demand', 'rooftopPv'].map((metric) => [metric,
        Object.fromEntries(['poe10', 'poe50', 'poe90'].map((band) => [band, Array(48).fill(0)])),
      ])),
    ])),
  };
}

test('forecast readiness rejects stale, missing and incomplete plumes, accepting night zeros', () => {
  assert.equal(forecastReady(null, '2026-12-22'), false);
  assert.equal(forecastReady(plume('2026-12-21'), '2026-12-22'), false);
  const full = plume('2026-12-22');
  assert.equal(forecastReady(full, '2026-12-22'), true);
  full.regions.NSW1.demand.poe50[0] = null;
  assert.equal(forecastReady(full, '2026-12-22'), false);
});

test('cron publishes from midnight, retries missing plumes and preserves the live active window', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T00:00:00+10:00') });
  const now = new Date();
  const hour = (now.getUTCHours() + 10) % 24;
  const date = new Date(now.getTime() + 10 * 3600_000).toISOString().slice(0, 10);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    calls.push(String(input));
    return new Response(null, { status: 204 });
  });
  let body: ReturnType<typeof plume> | null = null;
  const env = {
    GH_DISPATCH_TOKEN: 'test-token',
    NEMWEB_BUCKET: { get: async () => body ? { json: async () => body } : null },
  } as unknown as Parameters<typeof worker.scheduled>[1];
  await worker.scheduled({} as ScheduledController, env, {} as ExecutionContext);
  assert.equal(calls.some((url) => url.includes('forecast-plumes.yml')), true);
  assert.equal(calls.some((url) => url.includes('live-data.yml')), hour >= 6);
  assert.equal(calls.some((url) => url.includes('diagnostics.yml')), false);
  for (const minute of [10, 20, 30, 40, 50]) {
    calls.length = 0;
    const event = { scheduledTime: now.getTime() + minute * 60000 } as ScheduledController;
    await worker.scheduled(event, env, {} as ExecutionContext);
    assert.equal(calls.some((url) => url.includes('diagnostics.yml')), [10, 40].includes(minute));
    assert.equal(calls.some((url) => url.includes('live-data.yml')), false);
  }
  calls.length = 0;
  body = plume(date);
  await worker.scheduled({} as ScheduledController, env, {} as ExecutionContext);
  assert.equal(calls.some((url) => url.includes('forecast-plumes.yml')), false);
  calls.length = 0;
  t.mock.timers.setTime(Date.parse('2026-12-22T06:00:00+10:00'));
  await worker.scheduled({} as ScheduledController, env, {} as ExecutionContext);
  assert.equal(calls.some((url) => url.includes('live-data.yml')), true);
  assert.equal(calls.some((url) => url.includes('forecast-plumes.yml')), false);
  calls.length = 0;
  t.mock.timers.setTime(Date.parse('2026-12-23T00:00:00+10:00'));
  await worker.scheduled({} as ScheduledController, env, {} as ExecutionContext);
  assert.equal(calls.some((url) => url.includes('forecast-plumes.yml')), true);
  assert.equal(calls.some((url) => url.includes('live-data.yml')), false);
});
