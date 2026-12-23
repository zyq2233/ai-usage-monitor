import { closeSync, openSync, unlinkSync, writeSync } from 'node:fs';
import { addDecimal, decimal, decimalText, HARNESS, json } from './model.mjs';
import { referenceGap, estimates, estimateAmounts, priceIndex, referenceIdentity, eligiblePriceModels } from './pricing.mjs';
import { bucketInterval, bucketer, dateKeyAt, localWeekHours, previousRange, range } from './time.mjs';
import { bigRows, bigStatement, getSetting } from './storage.mjs';
import { paymentExchange } from './exchange-rates.mjs';

const counts = ['total','input','output','cache_read','cache_write','reasoning'];
const orderFields = new Set(['at','harness','provider','model','grain','status','input','output','total','cache_read','duration','ttft','session','project']);
const short = value => value?.slice(0,8);
const normalize = value => typeof value === 'string' ? value : null;
const toNum = (value) => value == null ? null : Number(value);
const englishUI=db=>getSetting(db,'preferences',{})?.language==='en-US';
function providerLabel(provider,model,en) {
  if (provider==='provider-code:24' && referenceIdentity(provider,model).provider==='google') return 'Google';
  if (provider==='custom') return en?'Custom endpoint':'自定义接入';
  if (provider==='deepseek-official') return en?'DeepSeek official':'DeepSeek 官方';
  return ({google:'Google',opencode:'OpenCode',openai:'OpenAI',deepseek:'DeepSeek'})[provider] ?? provider;
}
function modelLabel(model,provider,en) {
  const name=model==='model-code:1532'?referenceIdentity(provider,model).model:model;
  return [name??(en?'Unknown model':'未知模型'),providerLabel(provider,model,en)].filter(Boolean).join(' · ');
}
const sessionLabel=(id,alias,en)=>alias??(en?'Session ':'会话 ')+short(id);
function projectLabel(id,alias,en) {
  const defaultName='项目 '+short(id);
  if (en && (alias==null || alias===defaultName)) return 'Project '+short(id);
  return alias??defaultName;
}
const groupTypes = ['harness','model','provider','family','project','session','status','hour','tier','effort','grain'];
const groupsForView = {
  overview:['harness','model','project','session'],
  usage:['harness','model','project','hour'],
  models:['model','provider','family','tier','effort'],
  cache:['model','harness'],
  performance:['harness'],
  sessions:['project','session'],
  records:['status'],
  cost:['harness','model','project'],
};

export function selected(input = {}, period = range(input), forDeletion = false) {
  const clauses = [], params = [];
  if (!forDeletion) clauses.push("basis NOT IN ('covered_initial_baseline','covered_snapshot','inherited_seed')");
  const equals = (clause, value) => { clauses.push(clause); params.push(value); };
  if (period.start != null) {
    equals('at>=?',period.start);
    equals('at<?',period.end);
    equals("(time_basis<>'cumulative_interval' OR start IS NULL OR start>=?)",period.start);
  }
  if (Number.isSafeInteger(input.bucketAt)) {
    const bucket = bucketInterval(input,period.zone,input.bucketAt);
    equals('at>=?',bucket.start);
    equals('at<?',bucket.end);
    equals("(grain<>'session_total' AND (time_basis<>'cumulative_interval' OR start>=?))",bucket.start);
  }
  for (const key of ['harness','status','grain','session','project','id','source','effort','tier']) {
    const value = normalize(input[key]);
    if (value === 'unknown' && ['project','effort','tier'].includes(key)) clauses.push(`${key} IS NULL`);
    else if (value) equals(`${key}=?`,value);
  }
  const models = input.models;
  if (Array.isArray(models) && models.length) {
    if (models.length > 30) throw new Error('too_many_models');
    const choices = [];
    for (const pick of models) {
      let pair;
      try { pair = JSON.parse(pick); } catch { throw new Error('invalid_model_filter'); }
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => value != null && typeof value !== 'string')) throw new Error('invalid_model_filter');
      choices.push('(provider IS ? AND model IS ?)');
      params.push(...pair);
    }
    clauses.push('('+choices.join(' OR ')+')');
  }
  if (input.cache === 'hit') clauses.push('cache_read>0');
  if (input.cache === 'miss') clauses.push('cache_read=0');
  if (input.cache === 'write') clauses.push('cache_write>0');
  if (input.search?.trim()) {
    const value = String(input.search).trim().slice(0,120).replace(/[\\%_]/g,'\\$&');
    clauses.push(`(id LIKE ? ESCAPE '\\' OR model LIKE ? ESCAPE '\\' OR session LIKE ? ESCAPE '\\'
      OR project LIKE ? ESCAPE '\\' OR session IN (SELECT id FROM sessions WHERE alias LIKE ? ESCAPE '\\')
      OR project IN (SELECT id FROM projects WHERE alias LIKE ? ESCAPE '\\'))`);
    params.push(...Array(6).fill('%'+value+'%'));
  }
  return { sql:clauses.length ? ' WHERE '+clauses.join(' AND ') : '', params, period };
}

const fields = `id,harness,source,file,session,project,at,start,time_basis,grain,status,provider,model,tier,effort,schema,
  version,basis,input,output,cache_read,cache_write,reasoning,source_total,total,fields,duration,ttft,generation_ms,reported,currency,write_mode,loc`;
const aggFields = `at,start,time_basis,session,project,harness,grain,status,provider,model,tier,effort,input,output,cache_read,cache_write,
  reasoning,total,duration,ttft,generation_ms,basis,reported,currency,write_mode`;

function rowDetails(row,index,referenceAt) {
  const out = { ...row, at:toNum(row.at), start:toNum(row.start), loc:toNum(row.loc),
    duration:toNum(row.duration), ttft:toNum(row.ttft), generation_ms:toNum(row.generation_ms), fields:JSON.parse(row.fields),
    historical:estimates(index,row,'historical'), reference:estimates(index,row,'reference',referenceAt),
  };
  if(!out.reference.length) out.referenceReason=referenceGap(index,row,referenceAt);
  if(out.fields?.partial) { out.partial=out.fields.partial; delete out.fields.partial; }
  return out;
}

function filterData(input) {
  const {preset,zone,from,to,granularity,unit,bucketSize,weekStart,harness,status,grain,session,project,source,cache,models,effort,tier,referenceAt,bucketAt,unpriced,currency} = input;
  return {preset,zone,from,to,granularity,unit,bucketSize,weekStart,harness,status,grain,session,project,source,cache,models,effort,tier,referenceAt,bucketAt,unpriced,currency,
    ...(input.search ? { searchApplied:true } : {})};
}

export function records(db,input = {}) {
  const {sql,params,period} = selected(input);
  const field = orderFields.has(input.sort) ? input.sort : 'at';
  const direction = input.direction === 'asc' ? 'ASC' : 'DESC';
  const size = Math.max(1,Math.min(200,Math.floor(Number(input.size)||20)));
  const page = Math.max(0,Math.min(1000000,Math.floor(Number(input.page)||0)));
  const index = priceIndex(db);
  if (input.unpriced==='historical' || input.unpriced==='reference' || input.unpriced==='reported') {
    const missing = [];
    let total=0;
    for (const row of bigRows(db,`SELECT ${fields} FROM usage${sql} ORDER BY ${field} ${direction} NULLS LAST,id`,params)) {
      if (isValued(index,row,input.unpriced,input.referenceAt,input.currency)) continue;
      if (total >= page*size && missing.length<size) missing.push(rowDetails(row,index,input.referenceAt));
      total++;
    }
    return {total,size,page,rows:missing,period};
  }
  const total = db.prepare('SELECT count(*) n FROM usage'+sql).get(...params).n;
  const rows = bigStatement(db,`WITH matched AS (SELECT id FROM usage${sql} ORDER BY ${field} ${direction} NULLS LAST,id LIMIT ? OFFSET ?)
    SELECT ${fields} FROM usage WHERE id IN (SELECT id FROM matched) ORDER BY ${field} ${direction} NULLS LAST,id`)
    .all(...params,size,page*size)
    .map(row=>rowDetails(row,index,input.referenceAt));
  return { total, size, page, rows, period };
}

export function isValued(index,row,kind,referenceAt,currency) {
  if (kind==='reported') return row.reported!=null && row.currency && (!currency || row.currency===currency);
  return estimateAmounts(index,row,kind,referenceAt).some(estimate=>!currency || estimate.currency===currency);
}

function metric(row) {
  const n = {records:0,requests:0,complete:0,turns:0,timed:0,unallocated:0,cacheSamples:0,
    cacheNumerator:0n,cacheDenominator:0n, pairedInput:0n,pairedOutput:0n, pairedCache:0,
    known:{}, total:null,input:null, output:null,cache_read:null,cache_write:null,reasoning:null};
  return row ? add(n,row) : n;
}

function add(target,row) {
  if (row.records != null) {
    for (const field of ['records','requests','complete','turns','timed','unallocated','cacheSamples','pairedCache']) {
      target[field]+=Number(row[field]??0);
    }
    for(const field of ['cacheNumerator','cacheDenominator','pairedInput','pairedOutput']) target[field]+=row[field]??0n;
    for(const field of counts) {
      if (row[field]==null) continue;
      target[field]=(target[field]??0n)+row[field];
      target.known[field]=(target.known[field]??0)+Number(row['known_'+field]);
    }
    return target;
  }
  target.records++;
  if (row.grain === 'request') {
    target.requests++;
    if (row.status === 'success') target.complete++;
  }
  if (row.grain === 'turn') target.turns++;
  if (row.at != null) target.timed++;
  else target.unallocated++;
  for (const key of counts) {
    if (row[key] == null) continue;
    target[key] = (target[key] ?? 0n) + row[key];
    target.known[key] = (target.known[key] ?? 0) + 1;
  }
  if (row.input != null && row.cache_read != null) {
    target.cacheSamples++;
    target.cacheNumerator += row.cache_read;
    target.cacheDenominator += row.input;
  }
  if (row.input != null && row.output != null) {
    target.pairedCache++;
    target.pairedInput += row.input;
    target.pairedOutput += row.output;
  }
  return target;
}

function grouped(container,key,row) {
  if (key == null) key = 'unknown';
  let value = container.get(key);
  if (!value) { value = metric(); container.set(key,value); }
  return add(value,row);
}

function ratio(a,b) {
  return b > 0n ? Number(a*10000n/b)/100 : null;
}

function finishMetric(value) {
  const {cacheNumerator,cacheDenominator,pairedInput,pairedOutput,pairedCache,...rest} = value;
  return { ...rest, cacheRate:ratio(cacheNumerator,cacheDenominator), cacheNumerator, cacheDenominator,
    outputRate:ratio(pairedOutput,pairedInput+pairedOutput), outputRateSamples:pairedCache };
}

const balanced = () => ({});
function balance(totals,kind,currency,amount) {
  if (!currency || amount == null) return;
  const key = kind+':'+currency;
  const current = totals[key] ??= {kind,currency,value:[0n,0],records:0};
  current.value = addDecimal(current.value,amount);
  current.records++;
}
const finishBalance = totals => Object.values(totals).map(({value,...rest})=>({...rest,amount:decimalText(value)}));

function valueRow(index,row,referenceAt,kinds) {
  const result = [];
  if (row.reported != null && row.currency) result.push({kind:'reported',currency:row.currency,amount:decimal(row.reported)});
  for (const kind of kinds) {
    for (const v of estimateAmounts(index,row,kind,referenceAt)) {
      result.push({kind,...v});
      if (v.savings != null) result.push({kind:kind+'Savings',currency:v.currency,amount:v.savings});
    }
  }
  return result;
}

function describe(sample,total,span) {
  const n = sample.length;
  const coverage={first:span?.first??null,last:span?.last??null};
  if (!n) return {n:0,missing:total,mean:null,p50:null,p95:null,bands:[],...coverage};
  sample.sort((a,b)=>a-b);
  const cutoff=sample[Math.ceil(n*.95)-1];
  const step=cutoff>0 ? cutoff/9 : 1;
  const bands = Array(10).fill(0);
  let sum = 0;
  for (const value of sample) { sum += value; bands[value>=9*step?9:Math.min(8,Math.floor(value/step))]++; }
  return {n,missing:total-n,mean:sum/n,p50:sample[Math.ceil(n*.5)-1],p95:sample[Math.ceil(n*.95)-1],
    bands:bands.map((n,i)=>({start:i*step,end:i===9?null:(i+1)*step,n})),...coverage};
}

function perfContainer() {
  return { request:[], turn:[], ttft:[], codexDuration:[], turnTTFT:[], turnTPS:[], throughput:[],
    requests:0, turns:0, codexTurns:0, spans:{} };
}
function addSample(target,key,value,rawAt) {
  if (value==null) return;
  target[key].push(Number(value));
  if (rawAt==null) return;
  const at=Number(rawAt), span=target.spans[key]??={first:at,last:at};
  span.first=Math.min(span.first,at);
  span.last=Math.max(span.last,at);
}
function performance(target,row) {
  if (row.records!=null) {
    target.requests+=Number(row.requests??0);
    target.turns+=Number(row.turns??0);
    return;
  }
  if (row.grain === 'request') {
    target.requests++;
    if (row.basis !== 'message_usage') addSample(target,'request',row.duration,row.at);
    addSample(target,'ttft',row.ttft,row.at);
    // A step's first visible token can follow a long reasoning phase.
    const output=row.output!=null && row.harness==='antigravity' ? (row.reasoning==null?null:row.output-row.reasoning) : row.output;
    if (row.generation_ms > 0n && output != null && (row.harness!=='antigravity'||output>0n)) addSample(target,'throughput',Number(output)*1000/Number(row.generation_ms),row.at);
  }
  if (row.grain === 'turn') {
    target.turns++;
    addSample(target,'turn',row.duration,row.at);
    if (row.time_basis === 'codex_turn_pair') {
      target.codexTurns++;
      addSample(target,'codexDuration',row.duration,row.at);
      addSample(target,'turnTTFT',row.turn_ttft,row.at);
      if (row.output_ms>0n && row.output_tokens>0n) addSample(target,'turnTPS',Number(row.output_tokens)*1000/Number(row.output_ms),row.at);
    }
  }
}
function finishPerformance(group) {
  const totals={request:group.requests,turn:group.turns,ttft:group.requests,codexDuration:group.codexTurns,
    turnTTFT:group.codexTurns,turnTPS:group.codexTurns,throughput:group.requests};
  return Object.fromEntries(Object.entries(totals).map(([key,total])=>[key,describe(group[key],total,group.spans[key])]));
}

const codexTimingRows = `(SELECT *, 'codex' AS harness, 'turn' AS grain, 'codex_turn_pair' AS time_basis,
  at AS start,NULL AS cache_read,NULL AS cache_write,'codex_turn_pair' AS basis FROM codex_turns)`;

export function turnPage(db,input) {
  const {sql,params}=selected(input);
  if (['historical','reference','reported'].includes(input.unpriced)) return [];
  const sort = ['duration','turn_ttft','output_tps'].includes(input.sort) ? input.sort : 'at';
  const page = Math.max(0,Math.min(1000000,Math.trunc(input.page)||0));
  return db.prepare(`SELECT id,at,session,model,status,duration,turn_ttft,tps_reason,
    CASE WHEN output_ms>0 THEN 1000.0*output_tokens/output_ms END AS output_tps
    FROM ${codexTimingRows}${sql} ORDER BY ${sort} DESC NULLS LAST, id LIMIT 20 OFFSET ?`)
    .all(...params,page*20);
}

function familyOf(model,en) {
  if (model?.startsWith('deepseek-')) return 'DeepSeek';
  if (model?.startsWith('gemini-')) return 'Gemini';
  const family = /(?:^|[-_.])(astra|sol|terra|luna)(?:$|[-_.])/i.exec(model ?? '')?.[1].toLowerCase();
  return family ? family[0].toUpperCase()+family.slice(1) : en?'Other / ungrouped':'其他／未分组';
}

function list(container,names,sortBy = 'total',limit = Infinity) {
  let rows = [...container].map(([key,m])=>({key,label:names.get(key) ?? String(key),...finishMetric(m)}));
  if (sortBy) rows = rows.sort((a,b)=> a[sortBy] === b[sortBy] ? 0 :
    (a[sortBy] ?? -1)<(b[sortBy] ?? -1) ? 1 : -1);
  return rows.slice(0,limit);
}

function timeline(buckets) {
  return [...buckets].filter(([key])=>key!=='unknown').sort(([a],[b])=>a-b)
    .map(([at,data])=>({at,...finishMetric(data)}));
}

const cubeFields = [
  'count(*) AS records', "sum(grain='request') AS requests",
  "sum(grain='request' AND status='success') AS complete","sum(grain='turn') AS turns",
  'count(at) AS timed','count(*)-count(at) AS unallocated',
  'count(CASE WHEN input IS NOT NULL AND cache_read IS NOT NULL THEN 1 END) AS cacheSamples',
  'sum(CASE WHEN input IS NOT NULL AND cache_read IS NOT NULL THEN cache_read END) AS cacheNumerator',
  'sum(CASE WHEN input IS NOT NULL AND cache_read IS NOT NULL THEN input END) AS cacheDenominator',
  'count(CASE WHEN input IS NOT NULL AND output IS NOT NULL THEN 1 END) AS pairedCache',
  'sum(CASE WHEN input IS NOT NULL AND output IS NOT NULL THEN input END) AS pairedInput',
  'sum(CASE WHEN input IS NOT NULL AND output IS NOT NULL THEN output END) AS pairedOutput',
  'count(CASE WHEN total IS NULL OR model IS NULL OR provider IS NULL OR at IS NULL THEN 1 END) AS coverage_missing',
  ...counts.flatMap(field=>[`sum(${field}) AS ${field}`,`count(${field}) AS known_${field}`]),
];

function rollups(db,sql,params,groups,bucket,hours,detail) {
  const dims=new Set();
  for(const name of groups) {
    if(name==='model'||name==='family') { dims.add('provider'); dims.add('model'); }
    else dims.add(name==='hour'?'local_hour':name);
  }
  if(detail==='performance') { dims.add('provider'); dims.add('model'); }
  db.function('aum_bucket',{useBigIntArguments:true},(at,start,grain,time_basis)=>
    timelineTime({grain,start,time_basis},toNum(at),bucket));
  if (dims.has('local_hour')) db.function('aum_hour',{useBigIntArguments:true},at=>hours(toNum(at)));
  const dimensionSql=[...dims].map(field=>field==='local_hour'?'aum_hour(at) AS local_hour':field);
  const fields=['aum_bucket(at,start,grain,time_basis) AS bucket',...dimensionSql,...cubeFields];
  const keys=['bucket',...dims].join(',');
  const statement=bigStatement(db,`SELECT ${fields.join(',')} FROM usage${sql} GROUP BY ${keys} ORDER BY bucket`);
  try { return statement.all(...params); }
  catch (error) {
    // SQLite SUM is exact until its signed 64-bit limit. The raw pass
    // below aggregates exceptional totals as arbitrary-precision integers.
    if (!/integer overflow/i.test(error.message)) throw error;
    return null;
  }
}

const timingFields='(duration IS NOT NULL OR ttft IS NOT NULL OR generation_ms IS NOT NULL)';
const withClause=(sql,condition)=>sql?sql+' AND '+condition:' WHERE '+condition;
function intersects(db,sql,params,predicate,extra=[]) {
  const where=withClause(sql,predicate);
  return Boolean(db.prepare('SELECT 1 FROM usage'+where+' LIMIT 1').get(...params,...extra));
}

export function dashboard(db,input = {},progress = null) {
  const en=englishUI(db);
  const {sql,params,period} = selected(input);
  const bucket = bucketer(input,period.zone);
  const hours = localWeekHours(period.zone);
  const detail = input.view ?? 'overview';
  const compare = (detail === 'usage' || detail === 'overview') && input.bucketAt == null;
  const wantsCost = ['overview','cache','cost'].includes(detail);
  const wantsPerf = ['overview','performance'].includes(detail);
  const drilled = ['historical','reference','reported'].includes(input.unpriced);
  const index = wantsCost || drilled ? priceIndex(db) : null;
  const referenceAt=input.referenceAt??Date.now();
  const costKinds=index&&![...index.keys()].some(k=>k.startsWith('["historical",')) ? ['reference'] : ['historical','reference'];
  const eligibleModels = wantsCost ? eligiblePriceModels(index) : null;
  const sharedModels=new Map();
  let boundary=0;
  if(period.start!=null && !drilled && input.bucketAt==null && ['overview','usage'].includes(detail)) {
    const all=selected({...input,preset:'all'});
    boundary=db.prepare('SELECT count(*) AS n FROM usage'+withClause(all.sql,
      "time_basis='cumulative_interval' AND start IS NOT NULL AND at>=? AND start<? AND (start<? OR at>=?)"))
      .get(...all.params,period.start,period.end,period.start,period.end).n;
  }
  const outside=metric();
  const summary = metric(), baskets = {}, labels = new Map(), trend = new Map(), money = balanced();
  const costBuckets = balanced();
  const moneyTrend = new Map(), moneyGroups = {}, perf = perfContainer(), perfTrend = new Map();
  const modelTrend = new Map(), cacheBands = new Map(), performanceModels = new Map(), activity = new Map();
  labels.set('unknown',en?'Unknown':'未知');
  const modelKeys = new Map();
  const activeGroups = groupsForView[detail] ?? groupsForView.overview;
  const splitTimings=detail==='performance' && !drilled && !progress;
  const hasPerformance=wantsPerf && !splitTimings && intersects(db,sql,params,timingFields);
  const hasCost=wantsCost && intersects(db,sql,params,'(reported IS NOT NULL OR model IN (SELECT value FROM json_each(?)))',
    [json([...eligibleModels])]);
  const fast=!drilled && detail!=='cache' && !progress && !hasPerformance && !hasCost ?
    rollups(db,splitTimings?withClause(sql,'NOT '+timingFields):sql,params,activeGroups,bucket,hours,detail) : null;
  for (const key of groupTypes) baskets[key] = new Map();
  for (const key of ['harness','model','project']) moneyGroups[key] = new Map();
  const projects = activeGroups.includes('project') ? new Map(db.prepare('SELECT id,alias FROM projects').all().map(row=>[row.id,row.alias])) : new Map();
  const sessions = activeGroups.includes('session') ? new Map(db.prepare('SELECT id,alias,parent,relation FROM sessions').all().map(row=>[row.id,row])) : new Map();
  const children = new Map();
  for (const session of sessions.values()) if (session.parent) {
    const list = children.get(session.parent) ?? [];
    list.push(session.id);
    children.set(session.parent,list);
  }
  // Retain individual timed samples for percentiles. Untimed usage only needs
  // per-model and per-period counts, including each metric's missing count.
  function* rows() {
    if (fast) {
      yield* fast;
      if (!splitTimings) return;
    }
    const where=fast?withClause(sql,timingFields):sql;
    yield* bigRows(db,'SELECT '+aggFields+' FROM usage'+where+' ORDER BY at',params);
  }
  let priced = 0, reference = 0, reported = 0, hasUnknown = 0;
  let seen=0;
  const codexTurns=[], turnTPSReasons={};
  const byTool=new Map();
  const addPerformance=(row,time,model)=>{
    if(detail==='overview') {
      if(!byTool.has(row.harness)) byTool.set(row.harness,perfContainer());
      performance(byTool.get(row.harness),row);
    }
    performance(perf,row);
    if (detail !== 'performance') return;
    const timeGroup = perfTrend.get(time) ?? perfContainer();
    performance(timeGroup,row);
    perfTrend.set(time,timeGroup);
    const modelGroup = performanceModels.get(model) ?? perfContainer();
    performance(modelGroup,row);
    performanceModels.set(model,modelGroup);
  };
  const workload=progress ? db.prepare('SELECT count(*) AS n FROM usage'+sql).get(...params).n : null;
  for (const row of rows()) {
    const aggregate=row.records!=null;
    if (progress && ++seen%4096===0) progress({current:seen,total:workload});
    if (drilled && isValued(index,row,input.unpriced,input.referenceAt,input.currency)) continue;
    const at = toNum(row.at);
    const time = aggregate ? toNum(row.bucket) : timelineTime(row,at,bucket);
    const pair = (row.provider ?? '')+'\0'+(row.model ?? '');
    let model=modelKeys.get(pair);
    if (model===undefined) { model=json([row.provider,row.model]); modelKeys.set(pair,model); }
    const project = row.project ?? 'unknown';
    if (!labels.has(model)) labels.set(model,modelLabel(row.model,row.provider,en));
    if (sessions.size && !labels.has(row.session)) labels.set(row.session,sessionLabel(row.session,sessions.get(row.session)?.alias,en));
    if (row.project && projects.size && !labels.has(project)) labels.set(project,projectLabel(project,projects.get(project),en));
    if (row.harness && !labels.has(row.harness)) labels.set(row.harness,HARNESS[row.harness] ?? row.harness);
    if(time==null) add(outside,row);
    add(summary,row);
    grouped(trend,time,row);
    if (aggregate) hasUnknown+=Number(row.coverage_missing);
    else if (row.total == null || row.model == null || row.provider == null || row.at == null) hasUnknown++;
    const slot = detail==='usage' ? aggregate?row.local_hour:hours(at) : null;
    if (slot && row.total!=null) activity.set(slot,(activity.get(slot)??0n)+row.total);
    const groupKeys = {harness:row.harness, model, provider:detail==='models'?providerLabel(row.provider,row.model,en):row.provider, family:detail==='models'?familyOf(referenceIdentity(row.provider,row.model).model,en):null, project,
      session:row.session, status:row.status, hour:slot?.slice(2),
      tier:row.tier,effort:row.effort,grain:row.grain};
    for (const type of activeGroups) {
      if (type === 'hour' && groupKeys[type] == null) continue;
      grouped(baskets[type],groupKeys[type],row);
    }
    if (detail === 'models' && time != null) {
      const selected = modelTrend.get(model) ?? new Map();
      grouped(selected,time,row);
      modelTrend.set(model,selected);
    }
    if (detail === 'cache' && row.input > 0n && row.cache_read != null && row.grain === 'request') {
      const percentage = Number(100n*row.cache_read/row.input);
      const band = percentage >= 90 ? '90–100%' : percentage >= 70 ? '70–89%' :
        percentage >= 50 ? '50–69%' : percentage >= 20 ? '20–49%' : '0–19%';
      cacheBands.set(band,(cacheBands.get(band) ?? 0)+1);
    }
    if (wantsPerf) addPerformance(row,time,model);
    if (wantsCost && (row.reported != null || eligibleModels.has(row.model))) {
      const values = valueRow(index,row,referenceAt,costKinds);
      if (values.some(v=>v.kind==='reported')) reported++;
      if (values.some(v=>v.kind==='historical')) priced++;
      if (values.some(v=>v.kind==='reference')) reference++;
      for (const {kind,currency,amount,breakdown} of values) {
        balance(money,kind,currency,amount);
        if (detail === 'cost' || detail === 'cache' || (detail==='overview' && kind==='reference')) {
          if (breakdown) for (const [bucket,portion] of Object.entries(breakdown)) balance(costBuckets,kind+'/'+bucket,currency,portion);
          if (time != null) {
            const totals = moneyTrend.get(time) ?? balanced();
            balance(totals,kind,currency,amount);
            moneyTrend.set(time,totals);
          }
          if (detail==='overview') continue;
          for (const groupedKey of ['harness','model','project']) {
            let key = groupKeys[groupedKey];
            if (groupedKey==='model' && kind==='reference') {
              const canonical=referenceIdentity(row.provider,row.model);
              key=json([canonical.provider,canonical.model]);
              if (!labels.has(key)) labels.set(key,modelLabel(canonical.model,canonical.provider,en));
              if (!sharedModels.has(key)) sharedModels.set(key,new Set());
              sharedModels.get(key).add(model);
            }
            const totals = moneyGroups[groupedKey].get(key) ?? balanced();
            balance(totals,kind,currency,amount);
            moneyGroups[groupedKey].set(key,totals);
          }
        }
      }
    }
  }
  if (wantsPerf && !drilled) {
    for (const row of bigRows(db,'SELECT * FROM '+codexTimingRows+sql,params)) {
      const model=json([row.provider,row.model]);
      if (!labels.has(model)) labels.set(model,modelLabel(row.model,row.provider,en));
      addPerformance(row,timelineTime(row,toNum(row.at),bucket),model);
      if (!row.output_ms) {
        const reason=row.tps_reason??'turn_history_unchecked';
        turnTPSReasons[reason]=(turnTPSReasons[reason]??0)+1;
      }
    }
    if (detail === 'performance') {
      codexTurns.push(...turnPage(db,input));
    }
  }
  const groups = Object.fromEntries(groupTypes.map(key=>[key,list(baskets[key],labels,key === 'hour' ? null : 'total',
    key === 'session' ? 500 : Infinity)]));
  groups.session = groups.session.map(row=>({...row,parent:sessions.get(row.key)?.parent ?? null,
    relation:sessions.get(row.key)?.relation ?? null, children:children.get(row.key) ?? []}));
  const prior = previousRange(period);
  const previous = compare && prior ? previousDashboard(db,input,prior,drilled?index:null) : null;
  const payments = detail === 'cost' ? db.prepare(period.start == null ?
    'SELECT id,start,end,currency,amount,label FROM payments ORDER BY start DESC' :
    'SELECT id,start,end,currency,amount,label FROM payments WHERE start<? AND end>? ORDER BY start DESC')
    .all(...(period.start == null ? [] : [dateKeyAt(period.end,period.zone),dateKeyAt(period.start,period.zone)])) : [];
  for (const payment of payments) balance(money,'payment',payment.currency,decimal(payment.amount));
  if (progress) progress({current:seen,total:workload});
  return {
    period, boundary, outside:finishMetric(outside), summary:finishMetric(summary), hasUnknown, groups, trends:timeline(trend), previous,
    coverage:{reported,historical:priced,reference}, money:finishBalance(money), payments:detail==='cost'?paymentExchange(db,payments):payments,
    costBuckets:finishBalance(costBuckets),
    moneyTrend:[...moneyTrend].sort(([a],[b])=>a-b).map(([at,values])=>({at,values:finishBalance(values)})),
    moneyGroups:Object.fromEntries(Object.entries(moneyGroups).map(([type,group])=>[type,
      [...group].map(([key,values])=>({key,label:labels.get(key)??String(key),values:finishBalance(values),
        ...(type==='model' && sharedModels.has(key)?{models:[...sharedModels.get(key)]}:{})}))])),
    performance:finishPerformance(perf), byTool:Object.fromEntries([...byTool].map(([key,value])=>[key,finishPerformance(value)])),
    perfTrend:[...perfTrend].filter(([key])=>key!=null).sort(([a],[b])=>a-b).map(([at,value])=>({at,...finishPerformance(value)})),
    perfModels:[...performanceModels].sort(([a],[b])=>a.localeCompare(b))
      .map(([key,value])=>({key,label:labels.get(key),...finishPerformance(value)})),
    codexTurns,turnTPSReasons,
    modelTrend:groups.model.slice(0,Math.max(5,input.models?.length ?? 0)).map(item=>({...item,trends:timeline(modelTrend.get(item.key) ?? new Map())})),
    activity:Object.fromEntries(activity),
    cacheBands:[...cacheBands].sort(([a],[b])=>parseInt(a)-parseInt(b)).map(([name,value])=>({name,value})), projects:baskets.project.size,
    sessionCount:baskets.session.size, modelCount:baskets.model.size,
  };
}

export function sessionList(db,input) {
  const en=englishUI(db);
  const {sql,params}=selected(input);
  const stored=new Map(db.prepare('SELECT id,alias,parent,project,relation FROM sessions').all().map(row=>[row.id,row]));
  const names=new Map();
  const lookup=new Map();
  const order=new Map();
  const children=new Map();
  const phrase=String(input.sessionSearch??'').toLocaleLowerCase().trim();
  const aliases = new Map(db.prepare('SELECT id,alias FROM projects').all().map(row=>[row.id,projectLabel(row.id,row.alias,en)]));
  for (const row of stored.values()) {
    names.set(row.id,sessionLabel(row.id,row.alias,en));
    if (row.parent) {
      const linked=children.get(row.parent) ?? [];
      linked.push(row.id);
      children.set(row.parent,linked);
    }
  }
  const drilled=['historical','reference','reported'].includes(input.unpriced);
  const index=drilled?priceIndex(db):null;
  let summary;
  if (!drilled) {
    try {
      summary=bigStatement(db,`SELECT session,project,max(at) AS at,${cubeFields.join(',')}
        FROM usage${sql} GROUP BY session,project`).all(...params);
    } catch(error) {
      if (!/integer overflow/i.test(error.message)) throw error;
    }
  }
  for (const row of summary??bigRows(db,`SELECT ${aggFields} FROM usage${sql}`,params)) {
    if (drilled && isValued(index,row,input.unpriced,input.referenceAt,input.currency)) continue;
    if (phrase && !row.session.includes(phrase) && !names.get(row.session)?.toLocaleLowerCase().includes(phrase) &&
      !aliases.get(row.project)?.toLocaleLowerCase().includes(phrase)) continue;
    grouped(lookup,row.session,row);
    if (row.at!=null) order.set(row.session,Math.max(order.get(row.session)??-Infinity,Number(row.at)));
  }
  const size=40;
  const page=Math.max(0,Math.min(Math.ceil(lookup.size/size)-1,Math.trunc(input.sessionPage)||0));
  const rows=list(lookup,names,input.sessionOrder==='usage'?'total':null);
  if (input.sessionOrder!=='usage') rows.sort((a,b)=>(order.get(b.key)??-1)-(order.get(a.key)??-1));
  return {total:lookup.size,page,size,rows:rows.slice(page*size,(page+1)*size).map(row=>({...row,
    parent:stored.get(row.key)?.parent??null,project:stored.get(row.key)?.project??null,relation:stored.get(row.key)?.relation??null,
    children:children.get(row.key)??[], last:order.get(row.key)??null}))};
}

function previousDashboard(db,input,period,index) {
  const {sql,params} = selected(input,period);
  const statement = `SELECT ${aggFields} FROM usage${sql} ORDER BY at`;
  const previous = new Map(), total = metric(), time = bucketer(input,period.zone);
  const fast=index?null:rollups(db,sql,params,[],time,()=>null,'usage');
  for (const row of fast??bigRows(db,statement,params)) {
    if (index && isValued(index,row,input.unpriced,input.referenceAt,input.currency)) continue;
    const key=fast?toNum(row.bucket):timelineTime(row,toNum(row.at),time);
    if (key!=null) grouped(previous,key,row);
    add(total,row);
  }
  return {period,trends:timeline(previous),summary:finishMetric(total)};
}

function timelineTime(row,at,bucket) {
  if (row.grain==='session_total' || at==null) return null;
  const time=bucket(at);
  if (row.time_basis==='cumulative_interval' && (row.start==null || row.start < time)) return null;
  return time;
}

export function catalogs(db) {
  const en=englishUI(db);
  const models = db.prepare(`SELECT provider,model,group_concat(harness) AS sources FROM (
      SELECT DISTINCT provider,model,harness FROM usage WHERE basis NOT IN ('covered_initial_baseline','covered_snapshot','inherited_seed')
      UNION SELECT provider,model,'codex' FROM codex_turns
    ) GROUP BY provider,model ORDER BY provider,model LIMIT 1500`).all()
    .map(({provider,model,sources})=>{
      const target=referenceIdentity(provider,model);
      return {key:json([provider,model]),label:modelLabel(model,provider,en),referenceKey:json([target.provider,target.model]),harnesses:sources.split(',')};
    });
  const projects = db.prepare('SELECT id,alias FROM projects ORDER BY alias LIMIT 1500').all()
    .map(row=>({...row,alias:projectLabel(row.id,row.alias,en)}));
  const health=db.prepare(`SELECT harness,
    sum(basis NOT IN ('covered_initial_baseline','covered_snapshot','inherited_seed')) AS records,
    sum(basis IN ('covered_initial_baseline','covered_snapshot','inherited_seed')) AS duplicates,
    sum(at IS NULL AND basis NOT IN ('covered_initial_baseline','covered_snapshot','inherited_seed')) AS undated,
    count(reported) AS reported
    FROM usage GROUP BY harness ORDER BY harness`).all();
  const hasHistorical=!!db.prepare("SELECT 1 FROM rates WHERE kind='historical' LIMIT 1").get();
  return {models,projects,health,hasHistorical};
}

export function exportUsage(db,input,path,format = 'json',progress = () => {}) {
  if (!['json','csv'].includes(format)) throw new Error('invalid_export_format');
  const {sql,params,period} = selected(input);
  const index = priceIndex(db);
  const drilled = ['historical','reference','reported'].includes(input.unpriced);
  const count = drilled ? null : db.prepare('SELECT count(*) AS n FROM usage'+sql).get(...params).n;
  const query = 'SELECT '+fields+' FROM usage'+sql+' ORDER BY at,id';
  const meta = { schema:'ai-usage-monitor-export-v2', generated:new Date().toISOString(), period, filters:filterData(input),
    conventions:'UTC epoch ms, end exclusive. Tokens are exact decimal strings. Input and output include their proven subsets. Null is unknown or unavailable.' };
  const fd = openSync(path,'wx');
  const columns = ('id harness source file session project at start time_basis grain status provider model tier effort schema version basis input output cache_read cache_write reasoning source_total total fields duration ttft generation_ms reported currency write_mode loc historical reference partial').split(' ');
  const csv = val => {
    const s = typeof val === 'object' && val != null ? json(val) : String(val ?? '');
    const safe = typeof val === 'string' && /^[\s]*[=+\-@\t\r\n]/.test(s) ? "'"+s : s;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  let emitted = 0, buffer = '';
  let complete = false;
  try {
    if (format === 'json') writeSync(fd, '{"metadata":'+json(meta)+',"records":[');
    else writeSync(fd,'\uFEFF'+['metadata',...columns].join(',')+'\r\n');
    for (const row of bigRows(db,query,params)) {
      if (drilled && isValued(index,row,input.unpriced,input.referenceAt,input.currency)) continue;
      const value = rowDetails(row,index,input.referenceAt);
      buffer += format === 'json' ? (emitted ? ',' : '')+json(value) :
        [emitted ? '' : meta,...columns.map(key=>value[key])].map(csv).join(',')+'\r\n';
      if (++emitted % 512 === 0) { writeSync(fd,buffer); buffer = ''; progress({current:emitted,total:count}); }
    }
    if (format === 'csv' && !emitted) buffer += [meta,...columns.map(()=>null)].map(csv).join(',')+'\r\n';
    writeSync(fd,buffer+(format === 'json' ? ']}' : ''));
    complete = true;
  } finally {
    closeSync(fd);
    if (!complete) unlinkSync(path);
  }
  progress({current:emitted,total:count});
  return {records:emitted,format};
}
