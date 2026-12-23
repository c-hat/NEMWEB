import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './index';

test('diagnostics only reads a dated archive and distinguishes missing data', async () => {
  const env = {
    ALLOWED_ORIGIN: 'https://nemweb.pages.dev',
    NEMWEB_BUCKET: {
      async get(key: string) {
        return key === 'diagnostics/2026-12-06.json'
          ? { json: async () => ({ tradingDate: '2026-12-06' }) }
          : null;
      },
    },
  } as unknown as Env;
  const get = (date: string) =>
    worker.fetch(new Request('https://example.com/api/diagnostics/' + date), env);
  assert.equal((await get('bad')).status, 400);
  assert.equal((await get('2026-12-05')).status, 404);
  const response = await get('2026-12-06');
  assert.deepEqual(await response.json(), { tradingDate: '2026-12-06' });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://nemweb.pages.dev');
  const mirror = await worker.fetch(new Request('https://example.com/api/diagnostics/2026-12-06', {
    headers: { Origin: 'https://c-hat.github.io' },
  }), env);
  assert.equal(mirror.headers.get('Access-Control-Allow-Origin'), 'https://c-hat.github.io');
});
