import { count, epochTime, sumFields } from './model.mjs';
import { fingerprint } from './codex.mjs';
import { columns } from './probe.mjs';

function proto(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new Error('invalid_antigravity_proto');
  let pos = 0;
  const fields = new Map();
  function varint() {
    let value = 0n;
    for (let offset = 0n; offset < 70n && pos < bytes.length; offset += 7n) {
      const byte = bytes[pos++];
      value |= BigInt(byte & 127) << offset;
      if (!(byte & 128) && value <= 18446744073709551615n) return value;
    }
    throw new Error('invalid_antigravity_proto');
  }
  while (pos < bytes.length) {
    const tag = varint();
    const index = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (!index) throw new Error('invalid_antigravity_proto');
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      const length = Number(varint());
      value = bytes.subarray(pos,pos+length);
      pos += length;
    } else throw new Error('invalid_antigravity_proto');
    if (pos > bytes.length) throw new Error('invalid_antigravity_proto');
    const list = fields.get(index) ?? [];
    list.push(value);
    fields.set(index,list);
  }
  return {
    n(field) { const value = fields.get(field)?.at(-1); return typeof value === 'bigint' ? value : null; },
    all(field) { return (fields.get(field) ?? []).filter(value => value instanceof Uint8Array); },
    bytes(field) { return this.all(field)[0]; },
    text(field) { const value = this.bytes(field); return value ? Buffer.from(value).toString('utf8') : null; },
    child(field) { const value = this.bytes(field); return value ? proto(value) : null; },
  };
}

function stamp(proto) {
  const sec = proto?.n(1), ns = proto?.n(2) ?? 0n;
  return sec != null && sec > 0n && ns >= 0n && ns < 1000000000n ? epochTime(sec * 1000n + ns / 1000000n) : null;
}

function metrics(p) {
  if (!p) return null;
  // Proto3 scalar counters use the schema default zero when absent.
  const input = sumFields(count(p.n(2) ?? 0n),count(p.n(4) ?? 0n),count(p.n(5) ?? 0n));
  const cacheWrite = count(p.n(4) ?? 0n), cacheRead = count(p.n(5) ?? 0n);
  const reasoning = count(p.n(9) ?? 0n);
  const output = count(p.n(3) ?? sumFields(count(p.n(10) ?? 0n),reasoning));
  const ids = [[11,'response'],[12,'provider-message'],[7,'message']]
    .map(([field,prefix]) => [prefix,fingerprint(p.text(field))])
    .filter(([,value]) => value).map(([prefix,value]) => `${prefix}:${value}`);
  const modelCode = p.n(1), providerCode = p.n(6);
  return { tokens:{input,output,cacheWrite,cacheRead,reasoning}, ids, modelCode, providerCode };
}

function decoded(blob, type) {
  const p = proto(blob);
  const root = type === 'gen_metadata' ? p.child(1) : p;
  if (!root) throw new Error('invalid_antigravity_proto');
  const gen = type === 'gen_metadata';
  const primary = metrics(root.child(gen ? 4 : 9));
  const retry = root.all(gen ? 17 : 28).map(value => metrics(proto(value).child(2))).filter(Boolean);
  const mirrors = primary?.ids.length ? retry.findIndex(item => item.ids.some(id => primary.ids.includes(id))) : -1;
  if (mirrors >= 0) retry.splice(mirrors,1);
  const modelInfo = gen ? null : root.child(24);
  // Desktop steps carry the timing for matching generation counters.
  const start = gen ? null : stamp(root.child(1));
  const first = gen ? null : stamp(root.child(6));
  const end = gen ? null : stamp(root.child(8));
  const duration = start != null && end != null && end >= start ? end-start : null;
  const ttft = duration != null && first != null && first >= start && first <= end ? first-start : null;
  return {
    primary, retry,
    model: gen ? root.text(19) ?? root.text(21) : modelInfo?.text(12) ?? modelInfo?.text(8),
    modelCode: gen ? root.n(3) : modelInfo?.n(1),
    at: gen ? stamp(root.child(9)?.child(4)) : end ?? start,
    timing: gen ? {} : { start, duration, ttft,
      generationMs:ttft != null && duration>ttft ? duration-ttft : null,
      timeBasis:end != null ? 'step_end' : start != null ? 'step_start' : 'unknown' },
  };
}

export function antigravityReader(db, session) {
  const kinds = [['gen_metadata','data'],['steps','metadata']]
    .filter(([table,field]) => { const found = columns(db,table); return found.has('idx') && found.has(field); });
  if (!kinds.length) throw new Error('unsupported_schema');
  const statements = kinds.map(([table,field]) => db.prepare(
    `SELECT rowid AS locator, idx, ${field} AS payload FROM ${table}
     WHERE rowid>? AND ${field} IS NOT NULL ORDER BY rowid LIMIT ?`));
  return {
    schema:'antigravity-generator-protobuf',
    page(cursor,size,write) {
      const [phase,after] = cursor ?? [0,-1];
      const type = kinds[phase][0];
      const batch = statements[phase].all(after,size);
      for (const row of batch) {
        let value;
        try { value = decoded(row.payload,type); }
        catch { write.issue('invalid_antigravity_proto',row.locator); continue; }
        write.parsed?.();
        const attempts = [value.primary,...value.retry];
        if (!attempts.some(item=>item && Object.values(item.tokens).some(token=>token>0n))) write.skip?.('missing_generation_usage');
        for (const [index,item] of attempts.entries()) {
          if (!item || !Object.values(item.tokens).some(token => token != null && token > 0n)) continue;
          // Without identities, steps can be a second representation of generations.
          if (type === 'steps' && kinds[0][0] === 'gen_metadata' && !item.ids.length) {
            write.issue('identity_missing_for_possible_step_mirror',row.locator);
            continue;
          }
          const model = (item.modelCode == null || item.modelCode === value.modelCode ? value.model : null)
            ?? (item.modelCode > 0n ? `model-code:${item.modelCode}` : null);
          write.row({key:item.ids[0] ?? `row:${session}:${type}:${row.idx}:${index}`, identities:item.ids,
            session, at:value.at, loc:row.locator, model, ...(index===0 ? value.timing : {}),
            provider:item.providerCode > 0n ? `provider-code:${item.providerCode}` : null,
            grain:'request', status:index ? 'failed' : 'unknown', schema:this.schema,
            basis:type, tokens:item.tokens, writeMode:'exclusive',
            fieldStates:{input:'derived',cacheRead:'derived',cacheWrite:'derived',reasoning:'derived'}});
        }
      }
      if (batch.length === size) return [phase,batch.at(-1).locator];
      return phase + 1 < kinds.length ? [phase+1,-1] : null;
    },
  };
}
