import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, createWriter } from '../core/storage.mjs';
import { estimates, priceIndex, rates, referenceIdentity, saveRates, seedRates } from '../core/pricing.mjs';
import { dashboard, records } from '../core/query.mjs';
import { checkOfficialPrices } from '../core/official-prices.mjs';

test('Gemini reads only paid Standard token rows and rejects changed units',async()=>{
  const row=(name,value)=>`<tr><td>${name}</td><td>Free</td><td>${value}</td></tr>`;
  const section='## Gemini Neon {#gemini-4-neon}\nStandard\n<table>'+
    row('Feature','Paid Tier, per 1M tokens in USD')+row('Input price','$3.20')+
    row('Output price (including thinking tokens)','$16')+row('Context caching price','$0.16')+'</table>';
  const read=async body=>(await checkOfficialPrices(async()=>new Response(body,{headers:{'Content-Type':'text/markdown'}})))
    .find(r=>r.provider==='google').rates;
  const rows=await read(section);
  assert.deepEqual(rows.map(r=>[r.model,r.input,r.output,r.cacheRead]),[['gemini-4-neon','3.2','16','0.16']]);
  assert.deepEqual(await read(section.replace('1M','1K')),[]);
  assert.deepEqual(await read(section.replace('Standard','Batch')),[]);
});

function ledger(t) {
  const db=openStore(':memory:');
  t.after(()=>db.close());
  seedRates(db);
  return db;
}

const selected=Date.parse('2026-12-21T20:00:00Z');
const sample={provider:'deepseek-official',model:'deepseek-flash',grain:'request',
  at:Date.parse('2026-12-21T01:00:00Z'),input:1000000n,cache_read:200000n,output:10000n};
const value=(index,overrides={})=>estimates(index,{...sample,...overrides},'reference',selected);

test('DeepSeek uses a common reference across routes while preserving exact history and local overrides',t=>{
  const db=ledger(t), index=priceIndex(db);
  const shared=value(index);
  assert.equal(shared[0].amount,'0.2532');
  const route={provider:'opencode',model:'deepseek-v4.1-flash-free',grain:'turn'};
  for(const variant of [route,{provider:'custom',model:'deepseek-v4-flash'},
    {provider:'deepseek',model:'deepseek-v4-flash-vision-exp'},{provider:'deepseek'}])
    assert.deepEqual(value(index,variant),shared);
  assert.deepEqual(value(index,{...route,model:route.model+'-other'}),[]);
  const base=rates(db).find(r=>r.model===sample.model&&r.tier==='peak');
  const specific={...base,...route,tier:null,input:'9'};
  saveRates(db,[{...base,kind:'historical',tier:null},specific]);
  assert.deepEqual(estimates(priceIndex(db),{...sample,...route},'historical'),[]);
  assert.equal(value(priceIndex(db),route)[0].amount,'7.2132');
  saveRates(db,[{...specific,disabled:true}]);
  assert.deepEqual(value(priceIndex(db),route),[]);
  assert.deepEqual(value(priceIndex(db)),shared);
});

test('DeepSeek windows follow UTC request time, Chinese holidays and the selected price version',t=>{
  const index=priceIndex(ledger(t));
  const amount=iso=>value(index,{at:BigInt(Date.parse(iso))})[0]?.amount;
  for(const time of ['01:00','03:59','06:00','09:59']) assert.equal(amount('2026-12-21T'+time+'Z'),'0.2532');
  for(const time of ['00:59','04:00','05:59','10:00']) assert.equal(amount('2026-12-21T'+time+'Z'),'0.1266');
  for(const date of ['2026-12-20','2026-10-01','2027-02-08','2027-09-15'])
    assert.equal(amount(date+'T02:00Z'),'0.1266');
  assert.equal(amount('2028-01-05T02:00Z'),undefined);
  assert.deepEqual(value(index,{at:null}),[]);
  assert.deepEqual(estimates(index,sample,'reference',Date.parse('2026-10-01T00:00Z')),[]);
  assert.equal(value(index,{model:'deepseek-v4-pro'})[0].amount,'1.1044');
});

test('Gemini thinking levels and scoped numeric IDs use the matching Google snapshot',t=>{
  const db=ledger(t);
  const prior=rates(db);
  seedRates(db);
  assert.deepEqual(rates(db),prior);
  const index=priceIndex(db);
  const gemini=model=>value(index,{provider:'provider-code:24',model});
  for(const model of ['gemini-4-hydrogen-tiered-high','gemini-4-hydrogen-tiered-xhigh',
    'gemini-4-helium','gemini-helium-tiered-xhigh'])
    assert.equal(gemini(model)[0].amount,'1.29');
  assert.equal(gemini('gemini-4-neon')[0].amount,'2.58');
  assert.deepEqual(gemini('model-code:1532'),gemini('gemini-4-neon'));
  assert.deepEqual(gemini('model-code:9999'),[]);
  assert.deepEqual(gemini('gemini-4-neon-unknown'),[]);
  assert.deepEqual(value(index,{provider:'other',model:'model-code:1532'}),[]);
  assert.deepEqual(referenceIdentity(null,null),{provider:null,model:null});
  assert.deepEqual(referenceIdentity('provider-code:24','gemini-4-hydrogen-tiered-high'),
    {provider:'google',model:'gemini-4-hydrogen'});
});

test('Alias-only costs, unpriced drill-down and source-reported zero remain consistent',t=>{
  const db=ledger(t);
  const writer=createWriter(db,{id:'local',harness:'opencode'},'fixture');
  const row={key:'key',session:'session',at:sample.at,grain:'turn',status:'success',schema:'fixture',
    basis:'test',provider:'opencode',model:'deepseek-v4.1-flash-free',
    tokens:{input:sample.input,output:sample.output,cacheRead:sample.cache_read,cacheWrite:0n}};
  writer.row(row);
  const filter={preset:'all',zone:'America/New_York',referenceAt:selected,view:'cost'};
  // Only an alias is present, with no settlement to force the slow SQL path.
  assert.equal(dashboard(db,filter).coverage.reference,1);
  writer.row({...row,key:'second',provider:'deepseek',model:'deepseek-flash',reportedAmount:'0',currency:'USD'});
  const data=dashboard(db,filter);
  assert.equal(data.coverage.reference,2);
  assert.equal(data.money.find(row=>row.kind==='reference').amount,'0.5064');
  assert.equal(data.money.find(row=>row.kind==='reported').amount,'0');
  const groups=data.moneyGroups.model.filter(group=>group.values.some(row=>row.kind==='reference'));
  assert.equal(groups.length,1);
  assert.equal(groups[0].models.length,2);
  assert.equal(records(db,{...filter,models:groups[0].models}).total,2);
  assert.equal(records(db,{...filter,unpriced:'reference'}).total,0);
});
