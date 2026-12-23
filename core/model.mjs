import { createHmac } from 'node:crypto';
export function parse(text) {
  return JSON.parse(text, (key,value,context) => {
    const token = context?.source;
    if (typeof value !== 'number' || !token) return value;
    if (key === 'cost') return token;
    return !Number.isSafeInteger(value) && /^-?\d+$/.test(token) ? BigInt(token) : value;
  });
}
export const json = (value, spaces) => JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? String(item) : item, spaces);
export const MAX_I64 = 9223372036854775807n;
export const HARNESS = { codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', dsh: 'DeepSeek Harness' };
export const TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'sourceTotal'];
export const TOKEN_COLUMNS = ['input', 'output', 'cache_read', 'cache_write', 'reasoning', 'source_total'];

export function count(value) {
  if (typeof value === 'string' && !/^\d{1,19}$/.test(value)) return null;
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (!['number', 'bigint', 'string'].includes(typeof value)) return null;
  const n = BigInt(value);
  return n >= 0n && n <= MAX_I64 ? n : null;
}

export function sumFields(...fields) {
  if (fields.some(field => field == null)) return null;
  return count(fields.reduce((a, b) => a + b, 0n));
}

export function isoTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  const time = Date.parse(value);
  return Number.isSafeInteger(time) ? time : null;
}

export function epochTime(value) {
  if (typeof value==='string' ? !/^\d+$/.test(value) : typeof value!=='number' && typeof value!=='bigint') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && n < 8640000000000000 ? n : null;
}

export function duration(start, finish) {
  return start != null && finish != null && finish >= start ? finish - start : null;
}

export function identifier(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9.:_/@+ -]{0,159}$/i.test(value) ? value.normalize('NFC') : null;
}

export function alias(secret, scope, value) {
  if (value == null || value === '') return null;
  return createHmac('sha256', secret).update(scope).update('\0').update(String(value)).digest('hex');
}

export function decimal(value) {
  if (typeof value === 'bigint') value = String(value);
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  const match = typeof value === 'string' && /^(\d{1,60})(?:\.(\d{1,36}))?(?:e([+-]?\d{1,2}))?$/i.exec(value);
  if (!match) return null;
  const [, whole, fraction = '', exponent = '0'] = match;
  const scale = fraction.length - Number(exponent);
  if (scale > 36 || scale < -24) return null;
  return scale < 0 ? [BigInt(whole + fraction) * 10n ** BigInt(-scale), 0] : [BigInt(whole + fraction), scale];
}

export function decimalText([number, scale]) {
  const abs = (number < 0n ? -number : number).toString().padStart(scale + 1, '0');
  const str = scale ? abs.slice(0, -scale) + '.' + abs.slice(-scale).replace(/0+$/, '') : abs;
  return (number < 0n ? '-' : '') + str.replace(/\.$/, '');
}

export function addDecimal(a, b) {
  if (a[1]===b[1]) return [a[0]+b[0],a[1]];
  const scale = Math.max(a[1], b[1]);
  return [a[0] * 10n ** BigInt(scale - a[1]) + b[0] * 10n ** BigInt(scale - b[1]), scale];
}

export function normalize(record) {
  const tokens = {};
  const fields = {};
  for (const key of TOKEN_FIELDS) {
    const raw = record.tokens?.[key];
    tokens[key] = count(raw);
    fields[key] = tokens[key] == null ? raw == null ? 'unknown' : 'invalid' : 'observed';
    if (tokens[key] != null && record.fieldStates?.[key]) fields[key] = record.fieldStates[key];
  }
  if (tokens.cacheRead != null && tokens.input != null && tokens.cacheRead > tokens.input) {
    tokens.cacheRead = null;
    fields.cacheRead = 'invalid';
  }
  if (tokens.reasoning != null && tokens.output != null && tokens.reasoning > tokens.output) {
    tokens.reasoning = null;
    fields.reasoning = 'invalid';
  }
  if(record.partial) fields.partial=record.partial;
  const total = sumFields(tokens.input, tokens.output);
  fields.total = total == null ? 'unknown' : 'derived';
  const reported = decimal(record.reportedAmount);
  return {
    ...record, model: identifier(record.model), provider: identifier(record.provider),
    tier: identifier(record.tier), effort: identifier(record.effort), tokens, fields, total,
    reportedAmount: reported ? decimalText(reported) : null,
    currency: reported && /^[A-Z]{3}$/.test(record.currency ?? '') ? record.currency : null,
  };
}
