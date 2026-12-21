import { isJsonRecord } from './compat';
import type { JsonValue } from './storage';

/** A dated but empty/partial pointer must not stop publication retries. */
export function forecastReady(body: JsonValue | null, date: string): boolean {
  if (!isJsonRecord(body) || body.tradingDate !== date || !isJsonRecord(body.regions)) return false;
  const regions = body.regions;
  return ['NSW1', 'VIC1', 'QLD1', 'SA1', 'TAS1'].every((code) => {
    const data = regions[code];
    if (!isJsonRecord(data)) return false;
    return ['demand', 'rooftopPv'].every((metric) => {
      const block = data[metric];
      if (!isJsonRecord(block)) return false;
      return ['poe10', 'poe50', 'poe90'].every((band) => {
        const values = block[band];
        return Array.isArray(values) && values.length === 48 &&
          values.every((value) => typeof value === 'number' && Number.isFinite(value));
      });
    });
  });
}
