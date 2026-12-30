import { randomUUID, createHash } from 'node:crypto';
import { addDecimal, count, decimal, decimalText, identifier, isoTime, json } from './model.mjs';
import { getSetting, putSetting, transaction } from './storage.mjs';
import { bundledGeminiRates, bundledOpenAIRates } from './official-prices.mjs';
import { currencyMinorUnits } from './currencies.mjs';

const fields = ['input','cacheRead','cacheWrite','output'];
const ruleModes = ['included','exclusive','surcharge','unrecorded'];
const ruleScope = (r) => json([r.kind,r.provider,r.model,r.currency,r.tier,r.contextMin,r.contextMax,r.writeMode,r.cacheCondition]);
const fromDate = n => new Date(n).toISOString();
function date(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return isoTime(value);
  const at=isoTime(value+'T00:00:00.000Z');
  return at!=null&&fromDate(at).slice(0,10)===value?at:null;
}
const isoDay = str => typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str) && date(str) != null && fromDate(date(str)).slice(0,10) === str;
const safeLabel = (str, max) => typeof str === 'string' ? str.trim().slice(0,max) : '';

export function validateRate(data) {
  const provider = identifier(data?.provider), model = identifier(data?.model), tier = identifier(data?.tier);
  const start = date(data?.start), end = data?.end ? date(data.end) : null;
  const kind = data?.kind;
  const currency = /^[A-Z]{3}$/.test(data?.currency ?? '') ? data.currency : null;
  const writeMode = data?.writeMode ?? 'unrecorded';
  const unit = [1000,1000000].includes(Number(data?.unit)) ? Number(data.unit) : null;
  const source = safeLabel(data?.source,300);
  const min = data?.contextMin == null || data.contextMin === '' ? null : count(data.contextMin);
  const max = data?.contextMax == null || data.contextMax === '' ? null : count(data.contextMax);
  if (!provider || !model || !currency || (data.tier && !tier) || !['historical','reference'].includes(kind) || start == null ||
      (data?.end && (end == null || end <= start)) || !ruleModes.includes(writeMode) || !unit || !source ||
      !isoDay(data?.verified) || (data?.contextMin && min == null) || (data?.contextMax && max == null) ||
      (min != null && max != null && min >= max)) throw new Error('invalid_rate');
  const prices = {};
  for (const key of fields) {
    const raw = data[key] === '' || data[key] == null ? null : decimal(data[key]);
    if (data[key] != null && data[key] !== '' && !raw) throw new Error('invalid_rate');
    prices[key] = raw ? decimalText(raw) : null;
  }
  if ((prices.input == null || prices.output == null) && data.disabled !== true) throw new Error('invalid_rate');
  const cacheCondition = safeLabel(data.cacheCondition,120) || null;
  return { kind, provider, model, currency, tier, start:fromDate(start), end:end == null ? null : fromDate(end),
    source, verified:data.verified, unit, writeMode, cacheCondition,
    contextMin:min?.toString() ?? null, contextMax:max?.toString() ?? null, ...prices, disabled:data.disabled === true };
}

export function rates(db) {
  return db.prepare('SELECT id,created,data FROM rates ORDER BY start DESC,created DESC,id').all()
    .map(({id,created,data})=>({id,created,...JSON.parse(data)}));
}
const rateKey = row => json([ruleScope(row),row.start]);
const content = ({id,created,...data}) => json(data);
const matchKey = row => json([row.kind,row.provider.toLowerCase(),row.model,row.currency,row.tier?.toLowerCase()??null,row.writeMode,row.cacheCondition]);
const overlaps = (a,b) => {
  const aStart=date(a.start), bStart=date(b.start);
  const aEnd=a.end?date(a.end):Infinity, bEnd=b.end?date(b.end):Infinity;
  return aStart<bEnd && bStart<aEnd &&
    (a.contextMax==null || b.contextMin==null || BigInt(b.contextMin)<BigInt(a.contextMax)) &&
    (b.contextMax==null || a.contextMin==null || BigInt(a.contextMin)<BigInt(b.contextMax));
};

export function previewRates(db, input) {
  if (!Array.isArray(input) || !input.length || input.length > 10000) throw new Error('invalid_rate_import');
  const existing = new Map();
  for (const rule of rates(db)) if (!existing.has(rateKey(rule))) existing.set(rateKey(rule),rule);
  const preview = { added:[], changed:[], unchanged:[] };
  const seen = new Set();
  for (const raw of input) {
    const rule = validateRate(raw);
    const key = rateKey(rule);
    if (seen.has(key)) throw new Error('ambiguous_rate_import');
    seen.add(key);
    const old = existing.get(key);
    if (!old) preview.added.push(rule);
    else if (content(old) === content(rule)) preview.unchanged.push(rule);
    else preview.changed.push({ before:old, after:rule });
    existing.set(key,rule);
  }
  const combinations=new Map();
  for(const rule of existing.values()) {
    if(rule.disabled)continue;
    const key=matchKey(rule);
    const previous=combinations.get(key)??[];
    if(previous.some(prior=>(prior.contextMin!==rule.contextMin||prior.contextMax!==rule.contextMax) && overlaps(prior,rule))) {
      throw new Error('overlapping_rate_context');
    }
    previous.push(rule);
    combinations.set(key,previous);
  }
  const fingerprint = createHash('sha256').update(json(preview)).digest('hex');
  return { ...preview, fingerprint };
}

function appendRates(db,preview) {
  const insert = db.prepare('INSERT INTO rates VALUES (?,?,?,?,?,?,?)');
  let created=Math.max(Date.now(),(db.prepare('SELECT max(created) AS n FROM rates').get().n??0)+1);
  for (const row of [...preview.added,...preview.changed.map(pair=>pair.after)])
    insert.run(randomUUID(),row.provider,row.model,row.kind,date(row.start),json(row),created++);
  return {added:preview.added.length,changed:preview.changed.length,unchanged:preview.unchanged.length};
}

export function saveRates(db, input, reviewed) {
  return transaction(db,() => {
    const preview = previewRates(db,input);
    if (reviewed != null && reviewed !== preview.fingerprint) throw new Error('price_preview_changed');
    return appendRates(db,preview);
  });
}

export function previewOfficialPrices(db, results, at) {
  const start=fromDate(at), verified=start.slice(0,10);
  const sources=results.map(({rates:_,...source})=>source);
  const lookups=new Map(results.flatMap(source=>source.rates).map(fact=>{
    const rule=validateRate({...fact,kind:'reference',start,verified});
    return [ruleScope(rule),rule];
  }));
  const current=new Map();
  for (const old of rates(db)) {
    if (old.kind!=='reference' || old.start>start || (old.end && old.end<=start)) continue;
    const key=ruleScope(old);
    if (!current.has(key)) current.set(key,old);
  }
  const changed=[], unmatched=[], unchanged=[];
  for (const [key,old] of current) {
    if (old.disabled) continue;
    const fresh=lookups.get(key);
    if (!fresh || fresh.unit!==old.unit) {
      unmatched.push({provider:old.provider,model:old.model,tier:old.tier,currency:old.currency,unit:old.unit,
        contextMin:old.contextMin,contextMax:old.contextMax,writeMode:old.writeMode,cacheCondition:old.cacheCondition});
      continue;
    }
    if (fields.every(field=>fresh[field]===old[field])) unchanged.push(old);
    else changed.push({before:old,after:{...fresh,end:old.end}});
  }
  const fingerprint=createHash('sha256').update(json(changed)).digest('hex');
  return {sources,changed,unchanged:unchanged.length,unmatched,fingerprint};
}

export function saveOfficialPrices(db, results, at, fingerprint) {
  return transaction(db,()=>{
    // Re-read current versions under the same write reservation used to append new versions.
    const checked=previewOfficialPrices(db,results,Date.now());
    const original=previewOfficialPrices(db,results,at);
    if (original.fingerprint!==fingerprint || json(checked.changed.map(pair=>pair.before))!==json(original.changed.map(pair=>pair.before)))
      throw new Error('price_preview_changed');
    const updates=original.changed.map(pair=>pair.after);
    if (!updates.length) return {added:0,changed:0,unchanged:original.unchanged};
    return {...appendRates(db,previewRates(db,updates)),unchanged:original.unchanged};
  });
}

const bundledDeepSeekRates = [
  ['deepseek-flash','peak','0.3','1.2','0.006'],['deepseek-flash','off-peak','0.15','0.6','0.003'],
  ['deepseek-v4-pro','peak','1.32','3.96','0.044'],['deepseek-v4-pro','off-peak','0.66','1.98','0.022'],
].map(([model,tier,input,output,cacheRead])=>({provider:'deepseek-official',model,tier,input,output,cacheRead,
  verified:'2026-11-29',currency:'USD',unit:1000000,writeMode:'unrecorded',source:'https://api-docs.deepseek.com/quick_start/pricing/'}));

const snapshots=Object.groupBy([...bundledOpenAIRates,...bundledDeepSeekRates,...bundledGeminiRates],row=>row.verified);

export function seedRates(db) {
  for (const [verified,rows] of Object.entries(snapshots)) {
    const key='officialPricing'+verified.replaceAll('-','');
    if (getSetting(db,key,false)) continue;
    transaction(db,()=>{
      // Both desktop workers can open the same upgraded ledger simultaneously.
      if (getSetting(db,key,false)) return;
      const existing=rates(db);
      const missing=rows.map(row=>({...row,kind:'reference',start:verified+'T00:00:00+08:00'}))
        .filter(row=>!existing.some(old=>old.kind===row.kind && old.provider.toLowerCase()===row.provider &&
          old.model===row.model && old.currency===row.currency && (!old.tier || old.tier.toLowerCase()===row.tier) &&
          overlaps(old,row)));
      // Leave edited or explicitly disabled ranges alone, including custom boundaries.
      if (missing.length) appendRates(db,previewRates(db,missing));
      putSetting(db,key,true);
    });
  }
}

export function exportRates(db) {
  const history=rates(db);
  const keys=new Set();
  const current=history.filter(row=>{
    const key=rateKey(row);
    if(keys.has(key)) return false;
    keys.add(key);
    return true;
  });
  return {schema:'ai-usage-monitor-rates-v2',rules:current,history};
}

function compile(row) {
  return { ...row, scope:ruleScope(row), since:date(row.start), until:row.end ? date(row.end) : null,
    amounts:Object.fromEntries(fields.map(field => [field,decimal(row[field])])),
    min:count(row.contextMin), max:count(row.contextMax) };
}

export function priceIndex(db) {
  const mapping = new Map();
  const versions = new Set();
  for (const row of rates(db)) {
    const key = rateKey(row);
    if (versions.has(key)) continue;
    versions.add(key);
    const lookup = json([row.kind,row.provider.toLowerCase(),row.model]);
    const group = mapping.get(lookup) ?? [];
    group.push(compile(row));
    mapping.set(lookup,group);
  }
  return mapping;
}

// Price equivalents only. Keep the exact provider/model on the ledger for
// source attribution, historical costs, and any provider-specific overrides.
const equivalents = new Map();
function addEquivalents(provider,model,names) {
  const target=Object.freeze({provider,model});
  for (const name of names) equivalents.set(name,target);
}
addEquivalents('deepseek-official','deepseek-flash',[
  'deepseek-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp',
  'deepseek-v4.1-flash','deepseek-v4.1-flash-free','deepseek-v4.1-flash-1214',
]);
addEquivalents('deepseek-official','deepseek-v4-pro',['deepseek-v4-pro','deepseek-v4-pro-0813']);
for (const {model} of bundledGeminiRates) {
  const names=model==='gemini-helium' ? [model,'gemini-4-helium'] : [model];
  const variants=names.flatMap(name=>['low','medium','high','xhigh'].flatMap(level=>
    [name+'-'+level,name+'-tiered-'+level]));
  addEquivalents('google',model,[...names,...variants]);
}

const openAIModels=new Set(bundledOpenAIRates.map(row=>row.model));
export function referenceIdentity(provider,model) {
  if(provider==='custom' && openAIModels.has(model)) return {provider:'openai',model};
  // Numeric enums are only meaningful inside the matching provider namespace.
  if (model==='model-code:1532' && (provider==='provider-code:24' || provider==='google'))
    return equivalents.get('gemini-4-neon');
  return equivalents.get(model) ?? {provider,model};
}

// The SQL shortcut in dashboard must also recognise a view containing only
// aliases, even when the underlying price table has no row for those names.
export function eligiblePriceModels(index) {
  const models=new Set([...index.keys()].map(key=>JSON.parse(key)[2]));
  for (const [name,target] of equivalents) if (models.has(target.model)) models.add(name);
  if (models.has('gemini-4-neon')) models.add('model-code:1532');
  return models;
}

// China State Council holiday intervals (MMDD, inclusive). DeepSeek uses
// weekdays and UTC hours, so weekend make-up workdays stay off-peak.
const holidays = {
  2026:[[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]],
  2027:[[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]],
};
function deepSeekTier(at) {
  if (at==null) return null;
  const time=new Date(Number(at));
  const hour=time.getUTCHours(), day=time.getUTCDay();
  if (!Number.isFinite(hour)) return null;
  if (day===0 || day===6 || hour<1 || (hour>=4 && hour<6) || hour>=10) return 'off-peak';
  // These UTC windows always fall on the same calendar date in China.
  const schedule=holidays[time.getUTCFullYear()];
  if (!schedule) return null;
  const date=(time.getUTCMonth()+1)*100+time.getUTCDate();
  return schedule.some(([from,to])=>from<=date && date<=to) ? 'off-peak' : 'peak';
}

// Keep amounts as [integer, scale] until the final display or export boundary.
// A valid unit price may gain six decimal places when divided by one million.
function valueTokens(rule, tokens) {
  const {input,output,cacheRead,cacheWrite} = tokens;
  if (input == null || output == null || cacheRead == null || input < cacheRead ||
      (rule.writeMode !== 'unrecorded' && cacheWrite == null) ||
      (rule.writeMode === 'unrecorded' && cacheWrite != null && cacheWrite > 0n) ||
      (rule.cacheCondition && cacheWrite > 0n && tokens.cacheCondition !== rule.cacheCondition)) return null;
  const write = cacheWrite ?? 0n;
  // Included writes are part of ordinary billable input. Only exclusive writes
  // move tokens out of the input bucket into their own price category.
  if (rule.writeMode === 'included' && write > input-cacheRead) return null;
  const fresh = input-cacheRead-(rule.writeMode === 'exclusive' ? write : 0n);
  if (fresh < 0n) return null;
  const counts = {input:fresh,output,cacheRead,cacheWrite:rule.writeMode === 'included' ? 0n : write};
  const divisor = rule.unit === 1000000 ? 6 : 3;
  let total = [0n,0];
  const breakdown = {};
  for (const [key,number] of Object.entries(counts)) {
    const amount = rule.amounts[key];
    if (number && !amount) return null;
    const portion = !number ? [0n,0] : [number*amount[0],amount[1]+divisor];
    breakdown[key] = portion;
    total = addDecimal(total,portion);
  }
  const inputPrice = rule.amounts.input;
  const withoutCache = inputPrice ? addDecimal([input*inputPrice[0],inputPrice[1]+divisor],
    [output*(rule.amounts.output?.[0] ?? 0n),(rule.amounts.output?.[1] ?? 0)+divisor]) : null;
  const savings = withoutCache ? addDecimal(withoutCache,[-total[0],total[1]]) : null;
  return {rateId:rule.id,amount:total,currency:rule.currency,breakdown,savings};
}

function displayEstimate({rateId,amount,currency,breakdown,savings}) {
  return {rateId,amount:decimalText(amount),currency,
    breakdown:Object.fromEntries(Object.entries(breakdown).map(([key,part])=>[key,decimalText(part)])),
    savings:savings ? decimalText(savings) : null};
}

// Cache parsed lookup paths per immutable price index, never across rate changes.
const lookups=new WeakMap();
function rulesFor(index,kind,provider,model) {
  let map=lookups.get(index);
  if(!map) { map=new Map(); lookups.set(index,map); }
  const key=kind+'\0'+provider+'\0'+model;
  if(!map.has(key)) map.set(key,index.get(json([kind,provider,model])));
  return map.get(key);
}

export function referenceGap(index,row,selection) {
  if(!row.provider||!row.model) return 'identity';
  if(row.grain==='session_total') return 'baseline';
  const provider=row.provider.toLowerCase(), target=referenceIdentity(provider,row.model);
  const exact=rulesFor(index,'reference',provider,row.model)??[];
  const shared=rulesFor(index,'reference',target.provider,target.model)??[];
  const date=selection??Date.now();
  const active=[...exact,...shared].filter(r=>date>=r.since && (r.until==null||date<r.until));
  if(!active.length) return 'no_rate';
  if(target.provider==='deepseek-official' && row.at!=null && !deepSeekTier(row.at)) return 'calendar';
  if(row.input==null||row.output==null||row.cache_read==null) return 'counters';
  if(row.grain!=='request' && active.every(r=>r.min!=null||r.max!=null)) return 'context';
  if(active.some(r=>r.disabled)) return 'check_disabled';
  return 'scope';
}

export function estimateAmounts(index,row,kind,selection) {
  if (!row.provider || !row.model || row.grain === 'session_total' || (kind === 'historical' && row.at == null)) return [];
  const provider=row.provider.toLowerCase();
  const exact=rulesFor(index,kind,provider,row.model);
  const target=kind==='reference' ? referenceIdentity(provider,row.model) : null;
  const shared=target && (target.model!==row.model || target.provider!==provider)
    ? rulesFor(index,kind,target.provider,target.model) : null;
  if (!exact && !shared) return [];
  const at = kind === 'historical' ? Number(row.at) : selection ?? Date.now();
  // Select the rate version at the reference date, but the peak window at
  // the event time, independent of the user's display zone and scan date.
  const timedTier=target?.provider==='deepseek-official' && equivalents.has(target.model)
    ? deepSeekTier(row.at) : null;
  const tier=kind==='reference' ? 'standard' : row.tier?.toLowerCase();
  const currencies = new Map();
  const blocking = new Set();
  const rules=exact && shared ? [...exact,...shared] : exact ?? shared;
  for (const rule of rules) {
    if (at < rule.since || (rule.until != null && at >= rule.until)) continue;
    const scheduled=timedTier && rule.tier?.toLowerCase()===timedTier;
    if (rule.tier && rule.tier.toLowerCase()!==tier && !scheduled) continue;
    if ((rule.min != null || rule.max != null) && (row.grain!=='request' || row.input == null ||
      (rule.min != null && row.input < rule.min) || (rule.max != null && row.input >= rule.max))) continue;
    const scope = rule.scope;
    if (blocking.has(scope)) continue;
    blocking.add(scope);
    // Exact user rules (including disabled ones) take precedence over shared
    // list prices. Standard overrides take precedence over automatic bands.
    const isExact=rule.provider.toLowerCase()===provider && rule.model===row.model;
    const priority=(isExact ? 3 : 0) + (scheduled ? 0 : rule.tier ? 2 : 1);
    const previous=currencies.get(rule.currency);
    if (previous && priority<previous.priority) continue;
    const value=rule.disabled ? null : valueTokens(rule,{
      input:row.input,output:row.output,cacheRead:row.cache_read,cacheWrite:row.cache_write,
    });
    // Outside shared/scheduled pricing, retain the original fallback to
    // other applicable tiers when a specific price cannot be calculated.
    if (!value && !shared && !timedTier) continue;
    const choices=previous?.priority===priority ? previous.choices : [];
    currencies.set(rule.currency,{priority,choices});
    if (value) choices.push(value);
  }
  return [...currencies.values()].flatMap(({choices})=>choices.length===1 ? choices : []);
}

export function calculate(db,{id,input,output,cacheRead,cacheWrite,cacheCondition,budget}) {
  const row = rates(db).find(row=>row.id===id);
  if (!row || row.disabled) throw new Error('price_missing');
  const tokens = { input:count(input),output:count(output),cacheRead:count(cacheRead),cacheWrite:count(cacheWrite),cacheCondition };
  const compiled = compile(row);
  if ((compiled.min != null && tokens.input < compiled.min) || (compiled.max != null && tokens.input >= compiled.max)) {
    throw new Error('context_outside_rate');
  }
  const estimate = valueTokens(compiled,tokens);
  if (!estimate) throw new Error('insufficient_pricing_fields');
  const money = decimal(budget), cost = estimate.amount;
  const packageCount = money && cost[0] > 0n
    ? money[0] * 10n**BigInt(cost[1]) / (cost[0] * 10n**BigInt(money[1])) : null;
  const packageTokens = packageCount != null ? (tokens.input+tokens.output)*packageCount : null;
  return {...displayEstimate(estimate), packages:packageCount?.toString() ?? null, budgetTokens:packageTokens?.toString() ?? null};
}

function paymentValues(data,previous) {
  const start = date(data.start), end = date(data.end);
  const amount = decimal(data.amount), label = safeLabel(data.label,80);
  const currency=data.currency;
  const original=previous?.currency===currency && previous.amount===data.amount;
  if (start == null || end == null || end <= start || !amount || !label ||
      (!original && !Object.hasOwn(currencyMinorUnits,currency))) throw new Error('invalid_payment');
  const value=decimalText(amount);
  const digits=currencyMinorUnits[currency];
  if (!original && digits!=null && (value.split('.')[1]?.length??0)>digits) throw new Error('invalid_payment_precision');
  return [start,end,currency,value,label];
}

export function addPayment(db,data) {
  const id = randomUUID();
  db.prepare('INSERT INTO payments VALUES (?,?,?,?,?,?)').run(id,...paymentValues(data));
  return id;
}

function confirmedPayment(db,expected) {
  const row=db.prepare('SELECT id,start,end,currency,amount,label FROM payments WHERE id=?').get(expected?.id??null);
  if (!row || ['id','start','end','currency','amount','label'].some(key=>row[key]!==expected[key])) {
    throw new Error('payment_changed');
  }
  return row;
}

export function editPayment(db,{expected,payment}) {
  return transaction(db,()=>{
    const previous=confirmedPayment(db,expected);
    db.prepare('UPDATE payments SET start=?,end=?,currency=?,amount=?,label=? WHERE id=?').run(...paymentValues(payment,previous),previous.id);
    return previous.id;
  });
}

export function removePayment(db,{expected}) {
  return transaction(db,()=>{
    const row=confirmedPayment(db,expected);
    db.prepare('DELETE FROM payments WHERE id=?').run(row.id);
    return row.id;
  });
}

export function estimates(index,row,kind,selection) {
  return estimateAmounts(index,row,kind,selection).map(displayEstimate);
}

export function usdAmounts(index,row,kind,selection) {
  return estimateAmounts(index,row,kind,selection).filter(rule=>rule.currency==='USD');
}

export function usdEstimates(index,row,kind,selection) {
  return usdAmounts(index,row,kind,selection).map(displayEstimate);
}
