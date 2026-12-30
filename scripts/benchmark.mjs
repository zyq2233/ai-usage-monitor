import { mkdirSync, mkdtempSync, openSync, writeSync, appendFileSync, closeSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cpus, totalmem, platform, arch, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { seedRates } from '../core/pricing.mjs';
import { openStore } from '../core/storage.mjs';
import { configureSource, scan } from '../core/scanner.mjs';
import { dashboard, records } from '../core/query.mjs';
import { codexHeader, codexModel, codexMetrics, response } from '../tests/fixtures.mjs';

export function generateBenchmark(root,count=100000) {
  const source=join(root,'input');
  mkdirSync(source,{recursive:true});
  const path=join(source,'rollout-benchmark.jsonl');
  const fd=openSync(path,'w');
  const base=Date.now()-24*3600000;
  const line=value=>JSON.stringify(value)+'\n';
  const models=['gpt-6.2-sol','gpt-6.3-astra','bench-model-c'];
  try {
    writeSync(fd,line(codexHeader('bench')));
    let fragment='';
    for(let i=0;i<count;i++){
      if(i%521===0) fragment+=line(codexModel(models[(i/521)%models.length]));
      fragment+=line({...response('bench','response-'+i,codexMetrics(1500+i%500,70,600,12)),
        timestamp:new Date(base+i*600).toISOString()});
      if(i%1024===1023) { writeSync(fd,fragment);fragment=''; }
    }
    if(fragment) writeSync(fd,fragment);
  } finally { closeSync(fd); }
  return {source,path,line,i:count};
}

async function benchmark() {
  const output=resolve('.local/benchmark');
  mkdirSync(output,{recursive:true});
  const dir=mkdtempSync(join(output,'run-'));
  const {source,path,line,i}=generateBenchmark(dir);
  const db=openStore(join(dir,'usage.sqlite'));
  try {
    configureSource(db,'codex',source);
    const run = async fn => { const then=performance.now(); const value=await fn(); return {value,ms:Math.round(performance.now()-then)}; };
    const cold=await run(()=>scan(db,{auto:false}));
    const repeat=await run(()=>scan(db,{auto:false}));
    appendFileSync(path,line({...response('bench','response-'+i,codexMetrics(1200,80,500,10)),timestamp:new Date().toISOString()}));
    const incremental=await run(()=>scan(db,{auto:false}));
    seedRates(db);
    db.exec("UPDATE usage SET duration=1300,ttft=100,generation_ms=1200 WHERE rowid%3=0");
    const filter={preset:'all',zone:'Asia/Shanghai',granularity:'day'};
    const queries={};
    for (const view of ['overview','usage','models','performance','sessions','cost','cache']) {
      const durations=[];
      for(let n=0;n<3;n++){
        const query=await run(()=>dashboard(db,{...filter,view}));
        assert.equal(query.value.summary.records,100001);
        if(view==='cost') assert.ok(query.value.coverage.reference>0);
        durations.push(query.ms);
      }
      queries[view]=durations;
    }
    const page=await run(()=>records(db,{...filter,page:800,size:50,sort:'total',direction:'desc'}));
    assert.equal(cold.value.inserted,100000);
    assert.equal(repeat.value.inserted,0);
    assert.equal(incremental.value.inserted,1);
    assert.equal(page.value.rows.length,50);
    const cancelDb=openStore(join(dir,'cancel.sqlite'));
    let cancel=false, requestAt;
    try {
      configureSource(cancelDb,'codex',source);
      const cancelled=await run(()=>scan(cancelDb,{auto:false,cancelled:()=>cancel,progress:p=>{
        if(p.inserted&&requestAt==null){requestAt=performance.now();cancel=true;}
      }}));
      assert.equal(cancelled.value.state,'cancelled');
      assert.ok(cancelled.value.inserted>0&&cancelled.value.inserted<100000);
      const result={
        environment:{platform:platform(),arch:arch(),os:release(),node:process.version,memoryGiB:Math.round(totalmem()/1073741824*10)/10,
          cpu:cpus()[0]?.model,logicalCores:cpus().length},
        initial:{n:cold.value.inserted,ms:cold.ms},repeat:{n:repeat.value.inserted,ms:repeat.ms},
        increment:{n:incremental.value.inserted,ms:incremental.ms},queries,pageMs:page.ms,
        cancellation:{committed:cancelled.value.inserted,totalMs:cancelled.ms,requestToStopMs:Number((performance.now()-requestAt).toFixed(2))},
      };
      writeFileSync(join(output,'benchmark-results.json'),JSON.stringify(result,null,2));
      console.log(JSON.stringify(result,null,2));
    } finally { cancelDb.close(); }
  } finally { db.close(); }
}

if(process.argv[1] && resolve(process.argv[1])===resolve(import.meta.filename)) await benchmark();
