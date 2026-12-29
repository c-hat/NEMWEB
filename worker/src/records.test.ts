import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './index';

test('record comparisons read only one date from a versioned R2 pack without D1', async () => {
  const id = 'forecast-records';
  const version = '1.0.0';
  const prefix = 'analysis/' + id + '/' + version;
  const pack = prefix + '/2026-01-abc.json';
  const current = { id, version, data: { through: '2026-01-27', regions: {} } };
  const day = { tradingDate: '2026-01-27', regions: {} };
  const objects = new Map<string, unknown>([
    [prefix + '.json', { ...current, months: { '2026-01': pack } }],
    [pack, { '2026-01-27': day, '2026-01-26': day }],
  ]);
  const env = { NEMWEB_BUCKET: {
    async get(key: string) { return objects.has(key) ? { json: async () => objects.get(key) } : null; },
  } } as unknown as Env;
  const get = (date = '') => worker.fetch(new Request(
    'https://example.com/api/analyses/forecast-records' + (date ? '?date=' + date : '')), env);
  assert.deepEqual(await (await get()).json(), current);
  assert.deepEqual(await (await get(day.tradingDate)).json(), { ...current, data: day });
  assert.equal((await get('2026-02-30')).status, 400);
  assert.equal((await get('2026-01-26')).status, 404);
  assert.equal((await get('2026-02-01')).status, 404);
  objects.delete(pack);
  assert.equal((await get(day.tradingDate)).status, 404);
  objects.set(prefix + '.json', { ...current, version: '0.1' });
  assert.equal((await get()).status, 404);
});
