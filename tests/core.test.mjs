import { openCodeLegacy } from '../core/opencode.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { bigStatement, openStore, transaction, createWriter, upsertSource, backupStore, getSetting, putSetting } from '../core/storage.mjs';
import { discover } from '../core/discovery.mjs';
import { backfillCodexTurns, configureSource, scan } from '../core/scanner.mjs';
import { dashboard, records, exportUsage, sessionList, turnPage } from '../core/query.mjs';
import { normalize, parse } from '../core/model.mjs';
import { range, bucketer, previousRange } from '../core/time.mjs';
import { addPayment, editPayment, removePayment, calculate, priceIndex, estimates, previewOfficialPrices, previewRates, rates,
  saveOfficialPrices, saveRates, seedRates } from '../core/pricing.mjs';
import { currencyCodes, currencyMinorUnits } from '../core/currencies.mjs';
import { checkOfficialPrices, officialPriceURLs } from '../core/official-prices.mjs';
import { createService } from '../core/service.mjs';
import { catalogSettings, savePreferences } from '../core/settings.mjs';
import { exchangeRateURL, fetchExchangeRates, saveExchangeRates } from '../core/exchange-rates.mjs';
import { deleteHistory, previewDeletion, rename, reparseHistory, restoreStore } from '../core/maintenance.mjs';
import { append, write, jsonl, message, dshHeader, dshRoute, dshRequest, codexHeader, codexModel, codexMetrics,
  response, snapshot, LINE_TIME, EPOCH, openCodeFixture,openCodeMessage,antigravityFixture,antiUsage,rawZstd,sourcePaths } from './fixtures.mjs';

const base=resolve('.local/tests');
mkdirSync(base,{recursive:true});
function setup(t) {
  const root=mkdtempSync(join(base,'case-'));
  const db=openStore(join(root,'ledger.sqlite'));
  t.after(()=>db.close());
  return {root,db,paths:sourcePaths(root)};
}
const all={preset:'all',zone:'UTC'};
const only=(db,harness,fields='count(*) AS n')=>bigStatement(db,`SELECT ${fields} FROM usage WHERE harness=?`).get(harness);
const codexLog=(root,name='primary')=>join(root,'sessions','2026','08','15',`rollout-${name}.jsonl`);
const scanLocal=(db,options)=>scan(db,{auto:false,...options});

test('Codex · exclude only matching earlier prefixes, retaining physical history',async t=>{
  const {db,root}=setup(t);
  const src={id:upsertSource(db,'codex',root),harness:'codex'};
  const data={session:'resume',provider:'deepseek',schema:'test',tokens:{input:100,output:20,sourceTotal:120,reasoning:4,cacheRead:40}};
  const first=createWriter(db,src,'earlier');
  const later=createWriter(db,src,'later');
  for(const session of ['resume','partial','different']){
    first.row({...data,session,at:EPOCH,loc:1,key:session,grain:'request',basis:'response_usage_record'});
    later.row({...data,session,provider:session==='different'?'custom':data.provider,
      tokens:session==='partial'?{...data.tokens,cacheRead:39}:data.tokens,
      start:EPOCH+1000,key:'baseline:'+session,grain:'session_total',basis:'initial_baseline_unallocated'});
  }
  assert.equal((await scanLocal(db)).updated,1);
  assert.equal((await scanLocal(db)).updated,0);
  assert.equal(only(db,'codex').n,6n);
  assert.equal(dashboard(db,all).summary.total,600n);
  assert.equal(records(db,all).total,5);
  assert.equal(previewDeletion(db,all).count,6);
});

test('Antigravity · mirrored steps restore dated usage, TTFT and visible output speed without duplicating tokens',async t=>{
  const {paths,db}=setup(t);
  const file=join(paths.antigravity,'conversations','desktop.db');
  const raw=antigravityFixture(file);
  t.after(()=>raw.close());
  const ts=offset=>message([[1,Math.floor(EPOCH/1000)+offset]]);
  const counters=message([[1,1532],[2,50],[3,60],[5,20],[6,24],[9,20],[10,40],[11,'same-response']]);
  const name='gemini-4-neon';
  raw.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(0,message([[1,message([[3,1532],[4,counters],[19,name]])]]));
  configureSource(db,'antigravity',paths.antigravity);
  await scanLocal(db);
  const filter={...all,harness:'antigravity',view:'performance'};
  assert.equal(dashboard(db,filter).summary.unallocated,1);
  raw.prepare('INSERT INTO steps VALUES (?,?)').run(7,message([[1,ts(0)],[6,ts(1)],[8,ts(3)],[9,counters]]));
  assert.equal((await scanLocal(db)).updated,1);
  assert.equal((await scanLocal(db)).updated,0);
  const date=new Date(EPOCH+3000).toISOString().slice(0,10);
  const query={...filter,preset:'custom',from:date,to:date};
  const {summary,performance:p,perfModels}=dashboard(db,query);
  assert.deepEqual([summary.records,summary.total,summary.unallocated],[1,130n,0]);
  assert.deepEqual([p.request.mean,p.ttft.mean,p.throughput.mean],[3000,1000,20]);
  assert.equal(perfModels[0].label,name+' · Google');
  assert.equal(records(db,query).rows[0].provider,'provider-code:24');
  const mixed=dashboard(db,{...query,harness:undefined,view:'overview'});
  assert.equal(mixed.groups.harness.find(row=>row.key==='antigravity').total,130n);
  assert.equal(mixed.trends[0].total,130n);
});

test('A01 A02 A03 A05 · Codex advances, inclusive subsets, archive and restart',async t=>{
  const {root,db,paths}=setup(t);
  const file=codexLog(paths.codex);
  const rows=[codexHeader(),codexModel(),snapshot(codexMetrics(0)),snapshot(codexMetrics(100),codexMetrics(100)),
    snapshot(codexMetrics(150),codexMetrics(50)),snapshot(codexMetrics(180),codexMetrics(30)),snapshot(codexMetrics(180),codexMetrics(30)),
    response('codex-fixture','resp-1',codexMetrics(150000,12000,140000,10000),codexMetrics(150180,12000,140000,10000)),
    snapshot(codexMetrics(150180,12000,140000,10000),codexMetrics(150000,12000,140000,10000))];
  write(file,jsonl(rows));
  write(join(paths.codex,'archived_sessions','rollout-primary.jsonl.zst'),rawZstd(jsonl(rows)));
  configureSource(db,'codex',paths.codex);
  const first=await scanLocal(db);
  assert.equal(first.inserted,4);
  assert.equal(first.sources[0].parsed,7);
  assert.equal(only(db,'codex','sum(total) AS n').n,162180n);
  assert.equal(bigStatement(db,"SELECT total FROM usage WHERE grain='request'").get().total,162000n);
  const reopened=openStore(join(root,'ledger.sqlite'));
  try { assert.equal((await scanLocal(reopened)).inserted,0); }
  finally { reopened.close(); }
  renameSync(file,file+'.absent');
  assert.equal((await scanLocal(db)).inserted,0);
  assert.equal(only(db,'codex').n,4n);
});

test('A04 A07 · unallocated baseline, decline, buffered lines, append, and truncated source',async t=>{
  const {db,paths}=setup(t);
  const file=codexLog(paths.codex);
  write(file,jsonl([codexHeader(),codexModel(),snapshot(codexMetrics(100),codexMetrics(20)),
    snapshot(codexMetrics(90)),snapshot(codexMetrics(100),codexMetrics(10))]));
  configureSource(db,'codex',paths.codex);
  const initial=await scanLocal(db);
  assert.equal(initial.inserted,3);
  assert.equal(initial.sources[0].issueCount,2);
  assert.equal(initial.sources[0].reasons.initial_baseline_unallocated,1);
  assert.equal(initial.sources[0].reasons.cumulative_reset_or_correction,1);
  assert.equal(bigStatement(db,'SELECT total FROM usage WHERE at IS NULL').get().total,80n);
  assert.equal(db.prepare("SELECT count(*) n FROM issues WHERE code='cumulative_reset_or_correction'").get().n,1);
  const last=JSON.stringify(snapshot(codexMetrics(115),codexMetrics(15)));
  appendFileSync(file,last.slice(0,-13));
  assert.equal((await scanLocal(db)).deferred,1);
  assert.equal((await scanLocal(db)).deferred,1);
  appendFileSync(file,last.slice(-13)+'\n');
  assert.equal((await scanLocal(db)).inserted,1);
  write(file,jsonl([codexHeader(),codexModel(),snapshot(codexMetrics(100),codexMetrics(20))]));
  assert.equal((await scanLocal(db)).inserted,0);
  assert.equal(only(db,'codex','sum(total) AS n').n,125n);
  const selected=records(db,{...all,preset:'custom',from:'2026-08-15',to:'2026-08-15'});
  assert.equal(selected.total,3);
});

test('A06 A09 A10 A11 A18 · four source adapters, independently expected values and read-only WAL',async t=>{
  const {db,paths}=setup(t);
  write(codexLog(paths.codex),jsonl([codexHeader(),codexModel(),response('codex-fixture','a',codexMetrics(100,12,90,3)),
    response('codex-fixture','b',codexMetrics(1000,30,10,0)),response('codex-fixture','c',{input_tokens:300,output_tokens:10})]));
  const openPath=join(paths.opencode,'opencode.db');
  const code=openCodeFixture(openPath);
  t.after(()=>code.close());
  openCodeMessage(code);
  openCodeMessage(code,{id:'copy-1',session:'fork'});
  openCodeMessage(code,{id:'new-2',session:'fork',seq:2,at:EPOCH+60000});
  // A repeatable uncommitted row remains invisible to the snapshot.
  code.exec('BEGIN IMMEDIATE');
  openCodeMessage(code,{id:'uncommitted',seq:3});
  const anti=antigravityFixture(join(paths.antigravity,'conversations','anti-fixture.db'));
  antiUsage(anti,{input:20,read:70,write:10,output:12,reasoning:3});
  anti.close();
  write(join(paths.dsh,'sessions','synthetic','s1','session.v4.jsonl'),jsonl([dshHeader(),dshRoute,
    dshRequest(2,{inputTokens:20,outputTokens:12,cacheReadTokens:70,cacheWriteTokens:10,totalTokens:112})]));
  const inputHash=readFileSync(openPath);
  for(const [harness,path] of Object.entries(paths))configureSource(db,harness,path);
  const result=await scanLocal(db);
  assert.equal(result.inserted,7);
  assert.equal(result.errors,0);
  const reports=Object.fromEntries(result.sources.map(r=>[r.harness,r]));
  assert.equal(reports.opencode.parsed,3);
  assert.equal(reports.opencode.turnDurations,2);
  assert.equal(reports.opencode.reasons.inherited_message,1);
  assert.ok(reports.antigravity.parsed>=1);
  assert.equal(reports.dsh.parsed,3);
  assert.deepEqual(readFileSync(openPath),inputHash);
  assert.deepEqual(['codex','opencode','antigravity','dsh'].map(h=>only(db,h,'sum(total) n').n),[1452n,224n,112n,112n]);
  const cache=dashboard(db,{...all,harness:'codex',view:'cache'}).summary;
  assert.equal(cache.cacheSamples,2);
  assert.equal(cache.cacheRate,9.09);
  assert.equal(cache.cacheDenominator,1100n);
  assert.equal(cache.cacheNumerator,100n);
  assert.equal(dashboard(db,all).performance.ttft.n,0);
  assert.equal(only(db,'opencode').n,2n);
  const estimated=records(db,{...all,harness:'opencode'}).rows[0];
  assert.equal(estimated.reported,'0.0012300000000000000001');
  assert.equal(estimated.duration,3000);
  code.exec('COMMIT');
  assert.equal((await scanLocal(db)).inserted,1);
  assert.equal((await scanLocal(db)).inserted,0);
});

test('A02 A07 A08 · DSH migration, fork cut, failures and incomplete compressed frame', async t=>{
  const {db,paths}=setup(t);
  const parent=[dshHeader('parent'),dshRoute,dshRequest(2,{inputTokens:10,outputTokens:1,totalTokens:11})];
  const branch=[dshHeader('child',{isSeeded:true,parentSessionId:'parent'}),dshRoute,parent[2],
    {type:'session/end-seed',seq:3,time:EPOCH,data:{inherited:true}}];
  write(join(paths.dsh,'sessions','proj','base','session.v3.jsonl'),jsonl(parent));
  write(join(paths.dsh,'sessions','proj','base','session.v4.jsonl'),jsonl(parent));
  const file=join(paths.dsh,'sessions','proj','child','session.v4.jsonl.zstd');
  const retry={type:'assistant/attempt',seq:4,time:EPOCH+300,data:{stream:[{type:'chunk',chunk:{type:'usage',usage:{inputTokens:30,outputTokens:2,totalTokens:32}}}]}};
  const packed=rawZstd(jsonl([retry,dshRequest(5,{inputTokens:2,outputTokens:1,totalTokens:3},{interrupted:true})]));
  write(file,Buffer.concat([rawZstd(jsonl(branch)),packed.subarray(0,packed.length-5)]));
  configureSource(db,'dsh',paths.dsh);
  assert.equal((await scanLocal(db)).deferred,1);
  assert.equal(only(db,'dsh').n,1n);
  appendFileSync(file,packed.subarray(-5));
  const next=await scanLocal(db);
  assert.equal(next.inserted,2);
  assert.equal(only(db,'dsh','sum(total) n').n,46n);
  assert.deepEqual(db.prepare('SELECT status,count(*) n FROM usage GROUP BY status ORDER BY status').all().map(r=>[r.status,r.n]),
    [['failed',1],['interrupted',1],['success',1]]);
});

test('A07 A08 · cancelled scan commits complete batches and resumes; Codex fork owns only local responses',async t=>{
  const {db,paths}=setup(t);
  const parent='parent', child='child';
  write(codexLog(paths.codex,'parent'),jsonl([codexHeader(parent),codexModel(),
    ...Array.from({length:1300},(_,i)=>response(parent,'resp-'+i,codexMetrics(2,1)))]));
  write(codexLog(paths.codex,'zzz-child'),jsonl([codexHeader(child,{forked_from_id:parent,forked_from_ordinal_exclusive:2}),codexModel(),
    response(parent,'resp-0',codexMetrics(2,1)),response(child,'child-1',codexMetrics(7,2))]));
  configureSource(db,'codex',paths.codex);
  let stop=false;
  const interrupted=await scanLocal(db,{cancelled:()=>stop,progress:p=>{if(p.inserted>0)stop=true}});
  assert.ok(interrupted.inserted>0);
  await scanLocal(db);
  assert.equal(only(db,'codex').n,1301n);
  assert.equal(only(db,'codex','sum(total) n').n,3909n);
  assert.equal(db.prepare("SELECT count(*) n FROM sessions WHERE relation='fork'").get().n,1);
});

test('A12 · timezone and calendar boundaries including DST, week start and custom day count',()=>{
  const now=Date.parse('2026-03-08T17:00:00Z');
  const day=range({preset:'today',zone:'America/New_York'},now);
  assert.equal(day.end-day.start,23*3600000);
  assert.equal(new Date(day.start).toISOString(),'2026-03-08T05:00:00.000Z');
  const start=Date.parse('2026-04-01T00:05:00+08:00');
  assert.equal(new Date(bucketer({granularity:'month'},'Asia/Shanghai')(start)).toISOString(),'2026-03-31T16:00:00.000Z');
  assert.equal(new Date(bucketer({granularity:'year'},'Asia/Shanghai')(start)).toISOString(),'2025-12-31T16:00:00.000Z');
  assert.equal(new Date(bucketer({granularity:'week',weekStart:7},'UTC')(now)).toISOString(),'2026-03-08T00:00:00.000Z');
  assert.equal(bucketer({granularity:'custom',unit:'minute',bucketSize:15},'UTC')(EPOCH+800000),EPOCH);
  assert.equal(bucketer({granularity:'custom',unit:'hour',bucketSize:3},'UTC')(EPOCH),Date.parse('2026-08-15T06:00:00.000Z'));
  const days=bucketer({granularity:'custom',unit:'day',bucketSize:2},'America/New_York');
  assert.ok(days(now)<=now);
  assert.equal(bucketer({granularity:'minute'},'UTC')(EPOCH+53200),EPOCH);
});

const rate=(patch={})=>({provider:'fixture',model:'precise-model',kind:'historical',start:'2026-08-01',verified:'2026-08-15',
  source:'Synthetic fixture',currency:'USD',unit:1000000,input:'0.01',output:'0.05',cacheRead:'0.001',
  cacheWrite:'0.02',writeMode:'exclusive',...patch});

test('A13 A14 · versioned pricing, exact amounts, separate currencies and >2^53 through SQLite/JSON',t=>{
  const {db,root}=setup(t);
  saveRates(db,[rate()]);
  const preview=previewRates(db,[rate({output:'0.07'}),rate({start:'2026-09-01',input:'0.015'}),rate({currency:'EUR',input:'0.02'})]);
  assert.deepEqual([preview.changed.length,preview.added.length],[1,2]);
  saveRates(db,[rate({output:'0.07'}),rate({start:'2026-09-01',input:'0.015'}),rate({currency:'EUR',input:'0.02'})],preview.fingerprint);
  assert.equal(rates(db).length,4);
  const value=estimates(priceIndex(db),{at:EPOCH,provider:'fixture',model:'precise-model',grain:'request',
    input:150000n,output:12000n,cache_read:140000n,cache_write:2000n},'historical');
  assert.equal(value.find(m=>m.currency==='USD').amount,'0.0011');
  assert.equal(value.find(m=>m.currency==='EUR').amount,'0.00094');
  const later=estimates(priceIndex(db),{at:Date.parse('2026-10-01T00:00:00Z'),provider:'fixture',model:'precise-model',
    grain:'request',input:1000000n,output:0n,cache_read:0n,cache_write:0n},'historical');
  assert.equal(later.find(m=>m.currency==='USD').amount,'0.015');
  const calc=calculate(db,{id:rates(db).find(r=>r.input==='0.015').id,input:'100',output:'10',cacheRead:'30',cacheWrite:'5',budget:'0.10'});
  assert.ok(BigInt(calc.packages)>0n);
  addPayment(db,{start:'2026-08-01',end:'2026-09-01',label:'fixture-account',amount:'12.99',currency:'USD'});
  const n=parse('{"count":9007199254740993}').count;
  assert.equal(n,9007199254740993n);
  const id=upsertSource(db,'codex',root);
  const writeRow=createWriter(db,{id,harness:'codex'},'synthetic');
  writeRow.row({key:'precise',session:'precise',at:EPOCH,grain:'request',status:'success',schema:'fixture',
    basis:'fixture',tokens:{input:n,output:17},provider:'fixture',model:'precise-model'});
  const dir=join(root,'out.json');
  exportUsage(db,all,dir);
  assert.equal(JSON.parse(readFileSync(dir,'utf8')).records[0].total,'9007199254741010');
  assert.equal(normalize({tokens:{input:150000,output:12000,cacheRead:140000,reasoning:10000}}).total,162000n);
});

test('A15 A16 A17 · source deletion, transactional backup/restore, history preview, random privacy sentinel',async t=>{
  const {db,root,paths}=setup(t);
  const sentinel=randomBytes(32).toString('hex');
  const file=codexLog(paths.codex);
  const raw=[codexHeader(),codexModel(),{type:'response_item',timestamp:LINE_TIME,payload:{type:'message',text:sentinel}},
    response('codex-fixture','private-test',codexMetrics(25,6),undefined,{text:sentinel,password:sentinel})];
  write(file,jsonl(raw));
  configureSource(db,'codex',paths.codex);
  await scanLocal(db);
  const row=records(db,all).rows[0];
  rename(db,'session',row.session,'本地合成别名');
  putSetting(db,'custom-test','present');
  const backup=join(root,'backup.sqlite');
  backupStore(db,backup);
  renameSync(file,file+'.removed');
  assert.equal((await scanLocal(db)).inserted,0);
  assert.equal(records(db,all).total,1);
  const plan=previewDeletion(db,all);
  assert.throws(()=>deleteHistory(db,all,'wrong'),/history_preview_changed/);
  assert.equal(deleteHistory(db,all,plan.fingerprint),1);
  const invalid=join(root,'invalid.sqlite');
  write(invalid,Buffer.alloc(4096));
  assert.throws(()=>restoreStore(db,invalid,join(root,'invalid-recovery.sqlite')));
  assert.equal(records(db,all).total,0);
  restoreStore(db,backup,join(root,'recovery.sqlite'));
  assert.equal(records(db,all).total,1);
  assert.equal(getSetting(db,'custom-test'),'present');
  const exported=join(root,'export.csv');
  exportUsage(db,all,exported,'csv');
  for(const path of [backup,exported,join(root,'ledger.sqlite'),join(root,'ledger.sqlite-wal')]) {
    assert.equal(readFileSync(path).includes(Buffer.from(sentinel)),false);
  }
  assert.equal(readFileSync(exported,'utf8').includes('X:/synthetic/project-a'),false);
});

test('A16 · database version migration and all-or-nothing unit of work',t=>{
  const {db,root}=setup(t);
  const id=upsertSource(db,'codex','fixture');
  assert.throws(()=>transaction(db,()=>{
    createWriter(db,{id,harness:'codex'},'test').row({key:'rollback',session:'test',grain:'request',schema:'test',
      basis:'test',tokens:{input:2,output:3}});
    throw new Error('forced interruption');
  }),/forced interruption/);
  assert.equal(records(db,all).total,0);
  const path=join(root,'old.sqlite');
  const old=openStore(path);
  old.exec(`DROP TABLE usage_identities; DROP TABLE suppressed_usage; DROP INDEX usage_total_order;
    DROP INDEX usage_duration_order; DROP INDEX usage_latest_order; DROP TABLE codex_turns;
    ALTER TABLE usage DROP COLUMN generation_ms; PRAGMA user_version=2`);
  old.close();
  const reopened=openStore(path);
  try { assert.equal(reopened.prepare('PRAGMA user_version').get().user_version,7); }
  finally { reopened.close(); }
});

test('A07 · abrupt worker termination leaves committed rows and cursor in agreement',async t=>{
  const {db,root,paths}=setup(t);
  const path=codexLog(paths.codex);
  write(path,jsonl([codexHeader(),codexModel(),...Array.from({length:4500},(_,index)=>
    response('codex-fixture','crash-'+index,codexMetrics(2,1)))]));
  configureSource(db,'codex',paths.codex);
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {openStore} from './core/storage.mjs';
    import {scan} from './core/scanner.mjs';
    const db=openStore(process.argv[1]);
    await scan(db,{auto:false,progress:p=>{if(p.inserted>0)process.stdout.write('committed\\n');}});
    db.close();
  `,join(root,'ledger.sqlite')],{stdio:['ignore','pipe','ignore'],windowsHide:true});
  try {
    const [chunk]=await once(child.stdout,'data',{signal:AbortSignal.timeout(6000)});
    assert.match(String(chunk),/committed/);
    const exit=once(child,'exit');
    child.kill('SIGKILL');
    await exit;
  } finally {if(!child.killed&&child.exitCode==null)child.kill();}
  const before=only(db,'codex').n;
  assert.ok(before>0n&&before<4500n);
  const result=await scanLocal(db);
  assert.equal(BigInt(result.inserted),4500n-before);
  assert.equal(only(db,'codex','sum(total) n').n,13500n);
});

test('A15 · staged replay replaces proven rows and retains unavailable history',async t=>{
  const {db,root,paths}=setup(t);
  const keep=codexLog(paths.codex,'keep'), gone=codexLog(paths.codex,'gone');
  const log=(id,n)=>jsonl([codexHeader(id),codexModel(),response(id,'response-'+id,codexMetrics(n,1))]);
  write(keep,log('keep',10));
  write(gone,log('gone',20));
  configureSource(db,'codex',paths.codex);
  await scanLocal(db);
  write(keep,log('keep',25));
  renameSync(gone,gone+'.removed');
  const result=await reparseHistory(db,join(root,'ledger.sqlite'));
  assert.deepEqual([result.proven,result.retained,result.sourceErrors],[1,1,0]);
  assert.equal(only(db,'codex','sum(total) n').n,47n);
  const preview=previewDeletion(db,all);
  deleteHistory(db,all,preview.fingerprint);
  write(keep,log('keep',30));
  assert.equal((await scanLocal(db)).inserted,0);
  assert.equal(records(db,all).total,0);
});

test('A08 · Codex agent inheritance uses explicit ownership, including coincident counters',async t=>{
  const {db,paths}=setup(t);
  const parent='ancestor',child='spawned';
  write(codexLog(paths.codex,'parent'),jsonl([codexHeader(parent),codexModel(),response(parent,'shared',codexMetrics(10,2))]));
  write(codexLog(paths.codex,'child'),jsonl([codexHeader(child,{source:{subagent:{thread_spawn:{parent_thread_id:parent}}},
    subagent_history_start_ordinal:3}),codexModel(),response(parent,'shared',codexMetrics(10,2)),
    response(child,'new-child',codexMetrics(10,2))]));
  configureSource(db,'codex',paths.codex);
  assert.equal((await scanLocal(db)).inserted,2);
  const found=dashboard(db,{...all,view:'sessions'});
  assert.equal(found.summary.total,24n);
  const agent=found.groups.session.find(row=>row.relation==='subagent');
  assert.ok(agent.parent);
  assert.equal(agent.total,12n);
});

test('A13 A14 · conditional costs and aggregates outside signed SQLite range stay exact',t=>{
  const {db,root}=setup(t);
  saveRates(db,[rate({writeMode:'surcharge',cacheCondition:'30m',input:'1',output:'2',cacheWrite:'0.0000000000001'})]);
  const id=rates(db)[0].id;
  assert.throws(()=>calculate(db,{id,input:'100',output:'1',cacheRead:'0',cacheWrite:'5'}),/insufficient_pricing_fields/);
  const value=calculate(db,{id,input:'100',output:'1',cacheRead:'0',cacheWrite:'5',cacheCondition:'30m'});
  assert.equal(value.breakdown.cacheWrite,'0.0000000000000000005');
  assert.equal(value.amount,'0.0001020000000000005');
  assert.throws(()=>previewRates(db,[
    rate({provider:'another',contextMax:'1000'}),rate({provider:'another',contextMin:'900'})]),/overlapping_rate_context/);
  const source=upsertSource(db,'codex',root);
  const writer=createWriter(db,{id:source,harness:'codex'},'fixture');
  for(const key of ['one','two']) writer.row({key,session:'huge',at:EPOCH,grain:'request',status:'success',schema:'fixture',
    basis:'fixture',tokens:{input:5000000000000000000n,output:0},provider:'fixture',model:'huge'});
  assert.equal(dashboard(db,{...all,view:'usage'}).summary.total,10000000000000000000n);
});

test('A11 · invalid counters, confirmed zero, and missing dimensions remain distinguishable',()=>{
  const row=normalize({model:null,provider:null,tokens:{input:100,output:0,cacheRead:101,reasoning:-2}});
  assert.deepEqual([row.model,row.provider,row.total],[null,null,100n]);
  assert.equal(row.fields.cacheRead,'invalid');
  assert.equal(row.fields.reasoning,'invalid');
  assert.equal(row.fields.cacheWrite,'unknown');
  assert.equal(row.fields.output,'observed');
  assert.equal(row.tokens.output,0n);
  assert.equal(row.tokens.cacheRead,null);
});

test('2.0.1 · JPY create, edit and confirmed delete leave other payments and USD model values intact',t=>{
  const {db}=setup(t);
  assert.equal(currencyCodes.length,178);
  assert.equal(currencyMinorUnits.JPY,0);
  const data={start:'2026-08-01',end:'2026-09-01',currency:'JPY',amount:'6400',label:'JPY fixture'};
  const other=addPayment(db,{...data,currency:'USD',amount:'22.45',label:'USD fixture'});
  const source=upsertSource(db,'codex','fixture');
  createWriter(db,{id:source,harness:'codex'},'fixture').row({key:'fee',session:'fee',at:EPOCH,grain:'request',
    schema:'fixture',basis:'fixture',tokens:{input:900,output:100,cacheRead:0,cacheWrite:0},provider:'example',model:'exact'});
  for (const currency of ['USD','EUR']) saveRates(db,[{kind:'historical',provider:'example',model:'exact',currency,
    unit:1000,start:'2026-01-01',verified:'2026-01-01',source:'fixture',input:'1',output:'3'}]);
  const view=()=>dashboard(db,{...all,view:'cost'});
  const usage=view().summary;
  assert.throws(()=>addPayment(db,{...data,amount:'6.5'}),/invalid_payment_precision/);
  const id=addPayment(db,data);
  const expected=()=>view().payments.find(row=>row.id===id);
  const original=expected();
  assert.equal(original.amount,'6400');
  assert.equal(editPayment(db,{expected:original,payment:{...data,amount:'6900',label:'Changed JPY'}}),id);
  assert.equal(expected().amount,'6900');
  assert.throws(()=>removePayment(db,{expected:original}),/payment_changed/);
  assert.equal(removePayment(db,{expected:expected()}),id);
  assert.deepEqual(view().payments.map(row=>row.id),[other]);
  assert.deepEqual(view().summary,usage);
  assert.equal(view().money.find(row=>row.kind==='historical'&&row.currency==='USD').amount,'1.2');
  assert.equal(view().money.find(row=>row.kind==='historical'&&row.currency==='EUR').amount,'1.2');
});

test('2.0.1 · Codex backfill is isolated, idempotent and compares only matching turn IDs',async t=>{
  const {db,paths}=setup(t), path=codexLog(paths.codex);
  const event=(type,id,evidence={})=>({timestamp:LINE_TIME,type:'event_msg',payload:{type,turn_id:id,...evidence}});
  const base=[codexHeader(),codexModel(),response('codex-fixture','a',codexMetrics(70,8))];
  configureSource(db,'codex',paths.codex);
  write(path,jsonl(base));
  await scanLocal(db);
  const usage=bigStatement(db,'SELECT * FROM usage').all(), cursor=db.prepare('SELECT * FROM cursors').all();
  appendFileSync(path,jsonl([
    event('task_started','first'),event('task_complete','mismatched',{duration_ms:990, time_to_first_token_ms:15}),
    event('task_complete','first',{duration_ms:1200, time_to_first_token_ms:220}),
    event('task_started','second'),event('turn_aborted','second',{duration_ms:1800}),
    event('turn_started','third'),event('turn_complete','third'),
  ]));
  const patched=await backfillCodexTurns(db,{auto:false});
  assert.deepEqual([patched.paired,patched.timed,patched.turnTTFT,patched.written],[3,2,1,3]);
  assert.deepEqual(bigStatement(db,'SELECT * FROM usage').all(),usage);
  assert.deepEqual(db.prepare('SELECT * FROM cursors').all(),cursor);
  assert.equal((await backfillCodexTurns(db,{auto:false})).written,0);
  assert.equal((await scanLocal(db)).inserted,0);
  const report=dashboard(db,{...all,view:'performance'});
  assert.deepEqual([report.summary.total,report.performance.turn.n,report.performance.turn.mean,report.performance.turn.missing],
    [78n,2,1500,1]);
  assert.equal(report.performance.turnTTFT.mean,220);
  assert.deepEqual([report.performance.request.n,report.performance.ttft.n,report.performance.throughput.n],[0,0,0]);
  assert.deepEqual(report.codexTurns.map(row=>row.duration).sort(),[1200,1800,null]);
  assert.equal(dashboard(db,{...all,view:'performance',harness:'dsh'}).performance.turn.n,0);
});

test('2.0.1 · request throughput uses the recorded generation window independently of duration and TTFT',t=>{
  const {db}=setup(t), id=upsertSource(db,'codex','fixture');
  const writer=createWriter(db,{id,harness:'codex'},'fixture');
  const event={session:'x',at:EPOCH,grain:'request',schema:'fixture',basis:'fixture',tokens:{input:100,output:20}};
  writer.row({...event,key:'a',duration:2000,ttft:300,generationMs:500});
  writer.row({...event,key:'b',duration:4000});
  writer.row({...event,key:'c',duration:9000,basis:'message_usage'});
  writer.row({...event,key:'d'});
  const report=dashboard(db,{...all,view:'performance'});
  const p=report.performance;
  assert.deepEqual([report.summary.records,report.summary.total,p.request.missing,p.ttft.missing,p.throughput.missing],[4,480n,2,3,3]);
  assert.equal(report.perfModels[0].request.missing,2);
  assert.equal(report.perfTrend[0].ttft.missing,3);
  assert.deepEqual(report,dashboard(db,{...all,view:'performance'},()=>{}));
  assert.deepEqual([p.request.n,p.request.mean,p.ttft.n,p.ttft.mean,p.throughput.n,p.throughput.mean],[2,3000,1,300,1,40]);
});

test('2.0.2 · Codex turn output windows use their union and require one attributable response',async t=>{
  const {db,paths}=setup(t);
  const row=(type,turn_id,fields={},at=EPOCH)=>({type:'event_msg',timestamp:new Date(at).toISOString(),payload:{type,turn_id,...fields}});
  const item=(turn,type,id,a,b)=>row('item_completed',turn,{thread_id:'codex-fixture',item:{type,id},
    started_at_ms:EPOCH+a,completed_at_ms:EPOCH+b});
  const usage=(turn,id,output=1400)=>response('codex-fixture',id,codexMetrics(500,output,0,0),undefined,{turn_id:turn});
  const samples=[
    row('task_started','one'),item('one','Reasoning','r',1000,5000),item('one','AgentMessage','m',4000,6000),
    item('one','CommandExecution','tool',6000,8000),item('one','AgentMessage','m2',8000,10000),
    item('wrong','Reasoning','unrelated',1,12000),usage('one','only'),usage('one','only'),row('task_complete','one',{duration_ms:11000}),
    row('task_started','two'),item('two','Reasoning','r2',1000,3000),usage('two','second',30),usage('two','third',90),row('task_complete','two'),
    row('task_started','three'),item('three','Reasoning','r3',3000,2000),usage('three','fourth'),row('task_complete','three'),
  ];
  write(codexLog(paths.codex),jsonl([codexHeader(),codexModel(),...samples]));
  configureSource(db,'codex',paths.codex);
  await scanLocal(db);
  const ledger=bigStatement(db,'SELECT * FROM usage ORDER BY id').all();
  const read=()=>dashboard(db,{...all,view:'performance',harness:'codex'});
  const {performance:p,turnTPSReasons,codexTurns}=read();
  assert.deepEqual([p.turnTPS.n,p.turnTPS.mean,p.turnTPS.first,p.turnTPS.last],[1,200,EPOCH,EPOCH]);
  assert.equal(codexTurns.find(row=>row.duration===11000).output_tps,200);
  assert.deepEqual(turnTPSReasons,{response_attribution_ambiguous:1,output_window_incomplete:1});
  assert.equal(p.throughput.n,0);
  db.exec('UPDATE codex_turns SET output_ms=NULL,output_tokens=NULL,tps_reason=NULL');
  assert.equal((await backfillCodexTurns(db,{auto:false})).turnTPS,1);
  assert.equal((await backfillCodexTurns(db,{auto:false})).written,0);
  assert.deepEqual(read().performance.turnTPS,p.turnTPS);
  assert.deepEqual(bigStatement(db,'SELECT * FROM usage ORDER BY id').all(),ledger);
});

test('2.0.2 · subscription FX keeps original payments, rounds USD cents and preserves the last successful rate',async t=>{
  const {db}=setup(t);
  const payment={start:'2026-08-01',end:'2026-09-01',currency:'USD',amount:'100',label:'USD fixture'};
  addPayment(db,payment);
  addPayment(db,{...payment,start:'2026-08-02',currency:'JPY',amount:'4800',label:'JPY fixture'});
  const read=()=>dashboard(db,{...all,view:'cost'}).payments;
  assert.deepEqual(read().map(row=>[row.currency,row.amount,row.usdCents]),[['JPY','4800',null],['USD','100','10000']]);
  const fx=[{base:'USD',quote:'JPY',rate:150,date:'2026-08-20'}];
  const parsed=await fetchExchangeRates((url,options)=>{
    assert.equal(url,exchangeRateURL);
    assert.equal(options.method,'GET');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.body,undefined);
    return new Response(JSON.stringify(fx),{headers:{'Content-Type':'application/json'}});
  });
  const fetched=Date.parse('2026-08-21T10:30:00Z');
  assert.equal(saveExchangeRates(db,parsed,fetched).updated,1);
  assert.deepEqual(read().map(row=>[row.usdCents,row.exchangeDate,row.exchangeFetched]),
    [['3200','2026-08-20',fetched],['10000',null,null]]);
  await assert.rejects(fetchExchangeRates(()=>new Response('',{status:503})),/exchange_unavailable/);
  assert.equal(saveExchangeRates(db,[{...fx[0],date:'2026-08-19',rate:300}],fetched+9000).updated,0);
  assert.equal(read()[0].usdCents,'3200');
  assert.equal(read()[0].amount,'4800');
  assert.equal(read()[0].exchangeFetched,fetched);
});

test('2.0.1 · official prices use fixed unauthenticated requests and append only reviewed exact scopes',async t=>{
  const {db}=setup(t);
  seedRates(db);
  const prior = rates(db);
  const old=prior.find(r=>r.model==='gpt-6.2-sol'&&r.contextMax);
  saveRates(db,[{...old,tier:'fast'},{...old,model:'gpt-6.2-sol-other'},
    {...old,cacheCondition:'custom-lasting',writeMode:'exclusive',cacheWrite:'3'},
    {...old,currency:'JPY'},{...old,kind:'historical'}]);
  const hit=[];
  const sample='# GPT-6.2 Sol\n\n## Pricing\n\n### Text tokens\n| Input | $3 | 1M tokens |\n| Cached input | $0.1 | 1M tokens |\n| Output | $10 | 1M tokens |\n\n- For requests with more than 272K input tokens, input and cache rates double and output costs 1.5 times the short-context rate for the full request.';
  const results=await checkOfficialPrices((url,request)=>{
    hit.push(url);
    assert.equal(request.method,'GET');
    assert.equal(request.credentials,'omit');
    assert.equal(request.redirect,'error');
    assert.equal(request.body,undefined);
    assert.deepEqual(request.headers,url==='https://aistudio.google.com/docs/pricing'?{Accept:'text/markdown'}:undefined);
    if(url.endsWith('/gpt-6.2-sol.md'))
      return new Response(sample,{headers:{'Content-Type':'text/markdown'}});
    if(url.endsWith('/gpt-6.2-astra.md'))
      return new Response(sample,{headers:{'Content-Type':'text/markdown'}});
    return new Response('',{status:503});
  });
  assert.deepEqual(new Set(hit),new Set(officialPriceURLs));
  assert.ok(hit.includes('https://developers.openai.com/api/docs/models/gpt-6.3-astra.md'));
  assert.ok(hit.every(url=>['developers.openai.com','api-docs.deepseek.com','aistudio.google.com'].includes(new URL(url).host)));
  assert.equal(results.filter(r=>r.state==='matched').length,1);
  assert.equal(results.filter(r=>r.state==='unrecognized').length,1);
  assert.equal(results.filter(r=>r.state==='unavailable').length,officialPriceURLs.length-2);
  const at=Date.now(), before=rates(db), preview=previewOfficialPrices(db,results,at);
  assert.equal(preview.changed.length,2);
  assert.deepEqual(preview.changed.map(p=>p.after.input).sort(),['3','6']);
  assert.ok(preview.unmatched.some(r=>r.tier==='fast'));
  assert.ok(preview.unmatched.some(r=>r.cacheCondition==='custom-lasting'));
  assert.ok(preview.unmatched.some(r=>r.currency==='JPY'));
  assert.deepEqual(rates(db),before);
  assert.throws(()=>saveOfficialPrices(db,results,at,'stale'),/price_preview_changed/);
  assert.equal(saveOfficialPrices(db,results,at,preview.fingerprint).added,2);
  const saved=rates(db);
  assert.equal(saved.length,before.length+2);
  assert.ok(before.every(r=>saved.some(s=>s.id===r.id)));
  const effective=previewOfficialPrices(db,results,Date.now());
  assert.equal(effective.unchanged,2);
  assert.equal(effective.changed.length,0);
  assert.equal(hit.length,officialPriceURLs.length);
});

test('GPT-6.3 Astra · older ledgers and restored backups get the two missing reference ranges exactly once',async t=>{
  const {db,root}=setup(t);
  putSetting(db,'officialPricing20261129',true);
  putSetting(db,'officialPricing20261221',true);
  const model='gpt-6.3-astra';
  saveRates(db,[rate({provider:'openai',model,kind:'historical'})]);
  const original=rates(db);
  const old=join(root,'previous.sqlite');
  backupStore(db,old);
  seedRates(db);
  const rules=rates(db);
  assert.equal(rules.length,original.length+2);
  seedRates(db);
  assert.deepEqual(rates(db),rules);
  const index=priceIndex(db);
  const request={provider:'openai',model,grain:'request',tier:'priority',input:272000n,output:1000n,cache_read:100000n};
  const at=Date.parse('2026-12-13T12:00:00Z');
  const price=overrides=>estimates(index,{...request,...overrides},'reference',at);
  assert.equal(price({})[0].amount,'1.456');
  assert.equal(price({provider:'custom'})[0].amount,'1.456');
  assert.equal(price({provider:'custom',input:272001n})[0].amount,'2.892016');
  assert.equal(price({input:272001n,tier:'default'})[0].amount,'2.892016');
  assert.deepEqual(price({model:model+'-other'}),[]);
  assert.deepEqual(price({provider:'other'}),[]);
  assert.deepEqual(price({grain:'session_delta'}),[]);
  assert.deepEqual(price({cache_write:100n}),[]);
  assert.deepEqual(estimates(index,request,'reference',Date.parse('2026-12-01T12:00:00Z')),[]);
  const service=createService(join(root,'restored.sqlite'),{test:true});
  try {
    await service.invoke('restore',{path:old});
    const restored=await service.invoke('rates');
    assert.equal(restored.filter(r=>r.model===model && r.kind==='reference').length,2);
    assert.deepEqual(restored.filter(r=>r.kind==='historical'),original);
  } finally { service.close(); }
});

test('GPT-6.3 Astra · bundled rates respect custom and disabled rules on upgrade',t=>{
  const {db}=setup(t);
  putSetting(db,'officialPricing20261129',true);
  putSetting(db,'officialPricing20261221',true);
  const custom=rate({provider:'openai',model:'gpt-6.3-astra',kind:'reference',tier:'standard',contextMax:'272001',
    input:'9',writeMode:'unrecorded',cacheWrite:null});
  saveRates(db,[custom,{...custom,contextMax:null,contextMin:'272001',disabled:true}]);
  const before=rates(db);
  seedRates(db);
  assert.deepEqual(rates(db),before);
});

test('GPT-6.3 Astra · read explicit long-context prices and reject conflicting or incomplete evidence',async t=>{
  const {db}=setup(t);
  seedRates(db);
  const sample=['# GPT-6.3 Astra','## Pricing','### Text tokens',
    '| Input | $8 | 1M tokens |','| Cached input | $0.40 | 1M tokens |','| Cache writes | $10 | 1M tokens |',
    '| Output | $40 | 1M tokens |','- The cache write price covers 30 minutes of retention.',
    '- Above 272,000 input tokens, long-context rates apply to the entire request. Standard input costs $17, cached input costs $0.85, and output costs $62 per million tokens. Cache writes cost $21 for 30 minutes or $42 for 12 hours per million tokens.',
    '## Other prices','| Input | $3 | 1M tokens |'].join('\n');
  const fetchModel=async text=>{
    const replies=await checkOfficialPrices(url=>url.endsWith('/gpt-6.3-astra.md')
      ? new Response(text,{headers:{'Content-Type':'text/markdown; charset=utf-8'}})
      : new Response('',{status:503}));
    return replies.find(r=>r.models.includes('gpt-6.3-astra'));
  };
  const match=await fetchModel(sample);
  assert.equal(match.state,'matched');
  const separate=sample.replace('- The cache write','### Audio\n| Input | $99 | 1M tokens |\n### Pricing notes\n- The cache write');
  assert.deepEqual((await fetchModel(separate)).rates,match.rates);
  const long=match.rates.filter(r=>r.contextMin==='272001');
  assert.deepEqual(long.map(r=>r.cacheWrite),[null,'21','42']);
  const preview=previewOfficialPrices(db,[match],Date.parse('2026-12-14T00:00:00Z'));
  assert.equal(preview.unchanged,1);
  assert.equal(preview.changed.length,1);
  const {before,after}=preview.changed[0];
  assert.deepEqual([before.input,before.cacheRead,before.output],['16','0.8','60']);
  assert.deepEqual([after.input,after.cacheRead,after.output],['17','0.85','62']);
  assert.equal(after.contextMin,'272001');
  for(const changed of [sample.replace('272,000','300,000'),sample.replace('6.3','6.2'),
    sample.replace('$0.85','unavailable'),sample.replace('entire request','excess tokens'),
    sample.replace('### Text tokens','### Text tokens\n| Input | $9 | 1M tokens |')]){
    assert.equal((await fetchModel(changed)).state,'unrecognized');
  }
});
test('2.2.0 · appearance and language default for existing profiles and persist independently',t=>{
  const {db}=setup(t);
  putSetting(db,'preferences',{zone:'Asia/Shanghai',refresh:0,startup:false,weekStart:7,tokenUnit:'compact'});
  const current=catalogSettings(db);
  assert.equal(current.language,'zh-CN');
  assert.equal(current.appearance,'dark');
  assert.equal(current.accent,'orange');
  assert.equal(current.allowNetwork,true);
  assert.throws(()=>savePreferences(db,{allowNetwork:'false'}),/invalid_preferences/);
  savePreferences(db,{allowNetwork:false});
  assert.equal(savePreferences(db,{language:'zh-CN'}).allowNetwork,false);
  savePreferences(db,{allowNetwork:true});
  assert.equal(savePreferences(db,{accent:'violet'}).accent,'violet');
  savePreferences(db,{accent:'orange'});
  const english=savePreferences(db,{language:'en-US'});
  assert.deepEqual(english,{...current,language:'en-US'});
  assert.deepEqual(catalogSettings(db),english);
  assert.throws(()=>savePreferences(db,{language:'xx-XX'}),/invalid_preferences/);
  assert.deepEqual(catalogSettings(db),english);
  assert.deepEqual(savePreferences(db,{language:'zh-CN'}),current);
  const themed=savePreferences(db,{appearance:'system',accent:'amber'});
  assert.deepEqual(themed,{...current,appearance:'system',accent:'amber'});
  assert.throws(()=>savePreferences(db,{appearance:'unknown'}),/invalid_preferences/);
  assert.throws(()=>savePreferences(db,{accent:'#ff0000'}),/invalid_preferences/);
  assert.deepEqual(catalogSettings(db),themed);
});

test('Local payment periods use calendar dates in both directions from UTC',t=>{
  const {db}=setup(t);
  addPayment(db,{start:'2026-08-01',end:'2026-09-01',currency:'JPY',amount:'2000',label:'August'});
  for (const zone of ['Asia/Shanghai','America/Los_Angeles','UTC']) {
    const paid=date=>dashboard(db,{view:'cost',zone,preset:'custom',from:date,to:date}).payments.length;
    assert.deepEqual(['2026-07-31','2026-08-01','2026-08-31','2026-09-01'].map(paid),[0,1,1,0]);
  }
  const now=Date.parse('2026-03-08T17:00:00Z'), zone='America/New_York';
  const today=range({zone,preset:'today'},now);
  const prior=previousRange(today);
  assert.equal(prior.start,Date.parse('2026-03-07T05:00:00Z'));
  assert.equal(prior.end,today.start);
  assert.equal(range({zone,preset:'month'},now).start,Date.parse('2026-03-01T05:00:00Z'));
  assert.equal(range({zone,preset:'week',weekStart:7},now).start,today.start);
  assert.equal(range({zone,preset:'week',weekStart:1},now).start,Date.parse('2026-03-02T05:00:00Z'));
  assert.throws(()=>range({zone,preset:'custom',from:'2026-02-30',to:'2026-03-01'}),/invalid_date_range/);
});

test('An included cache write is counted once at the ordinary input price',t=>{
  const {db}=setup(t);
  saveRates(db,[rate({writeMode:'included',input:'1',output:'2',cacheRead:'0.1'})]);
  const sample={id:rates(db)[0].id,input:'100',cacheRead:'10',cacheWrite:'20',output:'5'};
  const result=calculate(db,sample);
  assert.equal(result.amount,'0.000101');
  assert.equal(result.breakdown.cacheWrite,'0');
  assert.throws(()=>calculate(db,{...sample,cacheWrite:'91'}),/insufficient_pricing_fields/);
  assert.throws(()=>saveRates(db,[rate({tier:'bad<Tier'})]),/invalid_rate/);
});

test('Session drilldown, previous period, activity, and export respect the same unpriced filter',t=>{
  const {db,root}=setup(t);
  saveRates(db,[rate()]);
  const id=upsertSource(db,'codex',root);
  const writer=createWriter(db,{id,harness:'codex'},'sample');
  for (const day of [0,1]) for (const model of ['precise-model','other']) {
    writer.row({key:model+day,session:model,project:model,at:EPOCH-day*86400000,grain:'request',status:'success',schema:'fixture',
      basis:'fixture',tokens:{input:900,output:100,cacheRead:0,cacheWrite:0},provider:'fixture',model,generationMs:500});
  }
  const filter={view:'usage',zone:'Asia/Shanghai',preset:'custom',from:'2026-08-15',to:'2026-08-15'};
  assert.equal(dashboard(db,filter).activity['6-15'],2000n);
  assert.equal(sessionList(db,filter).total,2);
  const gap={...filter,unpriced:'historical',currency:'USD'};
  const report=dashboard(db,gap);
  assert.equal(report.previous.summary.total,1000n);
  assert.equal(report.activity['6-15'],1000n);
  assert.equal(report.groups.hour[0].key,'15');
  assert.equal(report.projects,1);
  const sessions=sessionList(db,gap);
  assert.equal(sessions.total,1);
  assert.equal(sessions.rows[0].total,report.summary.total);
  assert.equal(sessions.rows[0].key,records(db,gap).rows[0].session);
  const destination=join(root,'missing.json');
  assert.equal(exportUsage(db,gap,destination).records,1);
  assert.equal(JSON.parse(readFileSync(destination,'utf8')).records[0].generation_ms,500);
});

test('An unfinished OpenCode message settles in place without inflating new record counts',async t=>{
  const {db,paths}=setup(t);
  const code=openCodeFixture(join(paths.opencode,'opencode.db'));
  t.after(()=>code.close());
  openCodeMessage(code,{extra:{time:{created:EPOCH},status:'running'}});
  configureSource(db,'opencode',paths.opencode);
  assert.equal((await scanLocal(db)).inserted,1);
  assert.equal(records(db,all).rows[0].status,'unknown');
  code.prepare("UPDATE session_message SET data=json_set(data,'$.status','completed','$.time.completed',?,'$.tokens.output',20,'$.tokens.total',123)").run(EPOCH+782);
  const next=await scanLocal(db);
  assert.deepEqual([next.inserted,next.updated,next.duplicates],[0,1,0]);
  const {rows:[row],total}=records(db,all);
  assert.deepEqual([total,row.status,row.duration,row.total],[1,'success',782,123n]);
  assert.equal((await scanLocal(db)).updated,0);
});

test('Codex loose streams require a chosen root and a malformed event does not stall later rows',async t=>{
  const {db,paths}=setup(t);
  const root=paths.codex;
  write(join(root,'loose.jsonl'),jsonl([codexHeader(),codexModel(),null,response('codex-fixture','first',codexMetrics(120,5)),
    codexHeader('another'),response('another','second',codexMetrics(20,1))]));
  assert.equal(discover('codex',root).length,0);
  assert.equal(discover('codex',root,true).length,1);
  configureSource(db,'codex',root);
  const result=await scanLocal(db);
  assert.equal(result.errors,0);
  assert.equal(result.inserted,2);
  assert.equal(records(db,all).rows.find(row=>row.total===21n).model,null);
  assert.equal((await scanLocal(db)).inserted,0);
});

test('Automatic roots stay scoped when a different tool has a custom data directory',async t=>{
  const {db,paths}=setup(t);
  const previous=process.env.ANTIGRAVITY_DATA_DIR;
  process.env.ANTIGRAVITY_DATA_DIR=paths.antigravity;
  t.after(()=>{
    if(previous==null)delete process.env.ANTIGRAVITY_DATA_DIR;
    else process.env.ANTIGRAVITY_DATA_DIR=previous;
  });
  write(join(paths.antigravity,'sample.db'),'');
  assert.equal(discover('antigravity',paths.antigravity).length,1);
  write(join(paths.codex,'loose.jsonl'),jsonl([codexHeader(),response('codex-fixture','solo',codexMetrics(300,8))]));
  const id=upsertSource(db,'codex',paths.codex,true);
  assert.equal((await scanLocal(db)).files,0);
  assert.equal(configureSource(db,'codex',paths.codex),id);
  upsertSource(db,'codex',paths.codex,true);
  assert.equal((await scanLocal(db)).inserted,1);
});

test('JSONL import preserves large numeric counters in the same stream as ordinary counts',async t=>{
  const {db,paths}=setup(t);
  const huge='9007199254740993';
  const log=jsonl([codexHeader(),response('codex-fixture','normal',codexMetrics(25,4)),
    response('codex-fixture','large',codexMetrics(88888))]).replaceAll('88888',huge);
  write(codexLog(paths.codex),log);
  configureSource(db,'codex',paths.codex);
  assert.equal((await scanLocal(db)).inserted,2);
  assert.equal(only(db,'codex','sum(total) AS n').n,BigInt(huge)+29n);
});

test('A late DSH seed boundary unlocks only subsequent settlements',async t=>{
  const {db,paths}=setup(t);
  const file=join(paths.dsh,'sessions','active','session.v4.jsonl');
  const request=seq=>dshRequest(seq,{inputTokens:60,outputTokens:12,totalTokens:72});
  write(file,jsonl([dshHeader('seeded',{isSeeded:true}),dshRoute,request(2)]));
  configureSource(db,'dsh',paths.dsh);
  assert.equal((await scanLocal(db)).inserted,0);
  append(file,{type:'session/end-seed',seq:3,time:EPOCH,data:{inherited:true}});
  append(file,request(4));
  assert.equal((await scanLocal(db)).inserted,1);
  assert.equal(dashboard(db,all).summary.total,72n);
});

test('Codex turn paging sorts the entire filtered population and keeps missing values last',t=>{
  const {db}=setup(t);
  const insert=db.prepare("INSERT INTO codex_turns(id,source,session,at,duration,status,model) VALUES (?,'source','session',?,?,'success',?)");
  for (let i=0;i<44;i++) insert.run('turn-'+i,EPOCH+i,i===42?null:i*10,i===43?'other':'match');
  const f={...all,models:[JSON.stringify([null,'match'])],sort:'duration'};
  const rows=[0,1,2].flatMap(page=>turnPage(db,{...f,page}));
  assert.equal(new Set(rows.map(r=>r.id)).size,43);
  assert.equal(rows[0].duration,410);
  assert.equal(rows.at(-1).duration,null);
  assert.deepEqual(turnPage(db,{...f,unpriced:'reference'}),[]);
});

test('Pricing keeps sub-unit precision through calculation, budget, dashboard and signed cache savings',t=>{
  const {db,root}=setup(t);
  saveRates(db,[rate({input:'1e-36',cacheRead:'3e-36',output:'0'})]);
  const unit='0.'+'0'.repeat(41);
  const value=calculate(db,{id:rates(db)[0].id,input:'2',cacheRead:'1',output:'0',cacheWrite:'0',budget:'1e-36'});
  assert.equal(value.amount,unit+'4');
  assert.equal(value.packages,'250000');
  assert.equal(value.savings,'-'+unit+'2');
  const id=upsertSource(db,'codex',root);
  const writer=createWriter(db,{id,harness:'codex'},'precision');
  for(const key of ['a','b']) writer.row({key,session:'sample',at:EPOCH,grain:'request',status:'success',schema:'fixture',
    basis:'fixture',provider:'fixture',model:'precise-model',tokens:{input:2,output:0,cacheRead:1,cacheWrite:0}});
  const data=dashboard(db,{...all,view:'cost'});
  assert.equal(data.money.find(r=>r.kind==='historical').amount,unit+'8');
  assert.equal(data.money.find(r=>r.kind==='historicalSavings').amount,'-'+unit+'4');
  assert.equal(data.costBuckets.find(r=>r.kind==='historical/cacheRead').amount,unit+'6');
  assert.equal(records(db,all).rows[0].historical[0].amount,unit+'4');
});

test('Codex counters distinguish a missing snapshot from a second equal usage request',async t=>{
  for(const [base,total,last] of [[100,550,250],[0,400,200]]) {
    const {db,paths}=setup(t);
    const m=codexMetrics;
    write(codexLog(paths.codex),jsonl([codexHeader(),codexModel(),snapshot(m(base),m(base)),
      response('codex-fixture','a',m(200),m(base+200)),snapshot(m(total),m(last))]));
    configureSource(db,'codex',paths.codex);
    await scanLocal(db);
    assert.equal(dashboard(db,all).summary.total,BigInt(total));
  }
});

test('Codex identity survives shifted ordinals, deletion and independent equal usage',async t=>{
  const {db,paths}=setup(t), file=codexLog(paths.codex);
  configureSource(db,'codex',paths.codex);
  const m=codexMetrics;
  const events=[snapshot(m(100),m(100)),snapshot(m(200),m(100))];
  const log=n=>jsonl([codexHeader(),codexModel(),...Array(n).fill({type:'event_msg',payload:{type:'other'}}),...events]);
  write(file,log(0));
  await scanLocal(db);
  write(file,log(1));
  await scanLocal(db);
  assert.equal(dashboard(db,all).summary.total,200n);
  const p=previewDeletion(db,all);
  deleteHistory(db,all,p.fingerprint);
  write(file,log(2));
  assert.equal((await scanLocal(db)).inserted,0);
});

test('Snapshot upgraded to response uses its precise timestamp, not interval membership',async t=>{
  const {db,paths}=setup(t), m=codexMetrics;
  const at='2026-08-16T07:00:00.000Z';
  write(codexLog(paths.codex),jsonl([codexHeader(),codexModel(),snapshot(m(0),m(0)),
    snapshot(m(200),m(200),at),{...response('codex-fixture','r',m(200),m(200)),timestamp:at}]));
  configureSource(db,'codex',paths.codex);
  await scanLocal(db);
  const v=dashboard(db,{...all,preset:'custom',from:'2026-08-16',to:'2026-08-16'});
  assert.equal(v.trends[0].total,200n);
  assert.equal(records(db,all).rows[0].fields.input,'observed');
});

test('Partial OpenCode evidence stays visible without inventing zero components',t=>{
  const {db}=setup(t);
  const writer=createWriter(db,{id:'x',harness:'opencode'},'f');
  const row=(id,tokens)=>openCodeLegacy({role:'assistant',id,sessionID:'s',tokens,cost:null},1,writer);
  row('1',{input:100,output:50});
  row('2',{input:100,output:50,cache:{read:20},total:170});
  const rows=records(db,all).rows;
  assert.equal(rows.length,2);
  assert.equal(rows.find(r=>r.total==null).partial.fresh,'100');
  const x=rows.find(r=>r.total===170n);
  assert.equal(x.fields.reasoning,'derived');
  assert.equal(x.cache_write,0n);
  assert.equal(x.currency,null);
});

test('DSH later fork boundary invalidates only proven inherited settlements',async t=>{
  const {db,paths}=setup(t);
  const f=join(paths.dsh,'sessions','active','session.v4.jsonl');
  const end=seq=>({type:'session/end-seed',seq,time:EPOCH,data:{inherited:true}});
  const req=(seq,n)=>dshRequest(seq,{inputTokens:n,outputTokens:0,totalTokens:n});
  write(f,jsonl([dshHeader('seed',{isSeeded:true}),dshRoute]));
  configureSource(db,'dsh',paths.dsh);
  await scanLocal(db);
  append(f,end(2)); append(f,req(3,120));
  await scanLocal(db);
  append(f,end(4)); append(f,req(5,55));
  await scanLocal(db);
  assert.equal(dashboard(db,all).summary.total,55n);
  assert.equal(only(db,'dsh').n,2n);
});

test('Antigravity metadata, throughput, family and hourly boundaries',t=>{
  const {db}=setup(t), writer=createWriter(db,{id:'x',harness:'antigravity'},'f');
  const raw={session:'s',key:'a',identities:['a'],grain:'request',schema:'example',basis:'gen_metadata',model:'model-code:1532',
    provider:'provider-code:24',tokens:{input:10,output:50,reasoning:50},generationMs:100};
  writer.row(raw);
  assert.equal(dashboard(db,{...all,view:'models'}).groups.family[0].key,'Gemini');
  writer.row({...raw,basis:'steps',model:'gemini-4-neon',at:EPOCH});
  assert.equal(records(db,all).rows[0].model,'gemini-4-neon');
  assert.equal(dashboard(db,{...all,view:'performance'}).performance.throughput.n,0);
  assert.equal(bucketer({granularity:'hour'},'Asia/Kolkata')(Date.parse('2026-08-15T10:15:00+05:30')),Date.parse('2026-08-15T10:00:00+05:30'));
});

test('Boundaries and tail bins remain visible without mixing tools or dropping samples', t=>{
  const {db}=setup(t);
  const w=createWriter(db,{id:'demo',harness:'opencode'},'f');
  for(let i=1;i<=100;i++)w.row({key:'r'+i,at:EPOCH,grain:'request',basis:'demo',schema:'demo',session:'s',
    duration:i===100?50000000:i,tokens:{input:30,output:2}});
  createWriter(db,{id:'other',harness:'codex'},'f').row({key:'cum',session:'s',at:EPOCH,start:EPOCH-86400000,
    grain:'session_delta',basis:'cumulative_advance',timeBasis:'cumulative_interval',schema:'demo',tokens:{input:51,output:4}});
  const d=dashboard(db,all);
  assert.equal(d.outside.total,55n);
  assert.equal(d.trends[0].total+d.outside.total,d.summary.total);
  assert.equal(d.byTool.opencode.request.n,100);
  assert.equal(d.byTool.codex.request.n,0);
  assert.equal(d.performance.request.bands.reduce((n,b)=>n+b.n,0),100);
  assert.equal(d.performance.request.bands.at(-1).n,6);
  assert.equal(dashboard(db,{...all,preset:'custom',from:'2026-08-15',to:'2026-08-15'}).boundary,1);
});

test('A reset can repeat identical counters within one timestamp without losing usage',async t=>{
  const {db,paths}=setup(t);
  write(codexLog(paths.codex),jsonl([codexHeader(),codexModel(),...[0,100,0,100].map(x=>snapshot(codexMetrics(x),codexMetrics(x)))]));
  configureSource(db,'codex',paths.codex);
  await scanLocal(db);
  assert.equal(dashboard(db,all).summary.total,200n);
});
