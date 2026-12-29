import { isJsonRecord } from './compat';
import { getJsonObject, type JsonValue, type StorageEnv } from './storage';

const id = 'forecast-records';
const version = '1.0.0';

// This route must also work with R2-only publication. The manifest becomes
// visible only after all the immutable monthly packs have been uploaded.
export async function recordSummary(env: StorageEnv, date: string | null) {
  if (!env.NEMWEB_BUCKET) return null;
  const manifest = await getJsonObject<JsonValue>(env, `analysis/${id}/${version}.json`);
  if (!isJsonRecord(manifest) || manifest.id !== id || manifest.version !== version) return null;
  const { months, ...envelope } = manifest;
  if (date === null) return isJsonRecord(envelope.data) ? envelope : null;
  if (!isJsonRecord(months)) return null;
  const key = months[date.slice(0, 7)];
  if (typeof key !== 'string' || !key.startsWith(`analysis/${id}/${version}/`)) return null;
  const pack = await getJsonObject<JsonValue>(env, key);
  const data = isJsonRecord(pack) ? pack[date] : null;
  return isJsonRecord(data) && data.tradingDate === date ? { ...envelope, data } : null;
}
