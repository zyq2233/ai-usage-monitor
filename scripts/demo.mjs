import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createWriter, openStore, putSetting, transaction } from '../core/storage.mjs';
import { configureSource, scan } from '../core/scanner.mjs';
import { addPayment, saveRates, seedRates } from '../core/pricing.mjs';
import { sourcePaths, write, jsonl, codexHeader, codexModel, codexMetrics, response, openCodeFixture,
  openCodeMessage, antigravityFixture, antiUsage, dshHeader, dshRequest } from '../tests/fixtures.mjs';

export async function buildDemo(root) {
  mkdirSync(root,{recursive:true});
  const paths=sourcePaths(join(root,'sources'));
  const db=openStore(join(root,'usage.sqlite'));
  const sentinel=randomBytes(24).toString('hex');
  // Match the calendar date of the Asia/Shanghai demo profile, including before 08:00.
  const now=Date.now(), midnight=Math.floor((now+8*3600000)/86400000)*86400000;
  const day=(offset)=>midnight-86400000*offset+3600000;
  const atIso=(offset)=>new Date(day(offset)).toISOString();
  const date=(offset)=>atIso(offset).slice(0,10);
  const dshProject=join(paths.dsh,'sessions','lab','session-lab','session.v4.jsonl');
  const dsh=[dshHeader('ds-lab',{createdAt:day(62)}),
    {type:'request/header',seq:1,time:day(62),data:{header:{config:{provider:'deepseek-official',model:'demo-flash'}}}}];
  const code=openCodeFixture(join(paths.opencode,'opencode.db'));
  const anti=antigravityFixture(join(paths.antigravity,'conversations','demo.db'));
  try {
    putSetting(db,'preferences',{refresh:0,startup:true,zone:'Asia/Shanghai',weekStart:1,tokenUnit:'full'});
    seedRates(db);
    configureSource(db,'codex',paths.codex);
    configureSource(db,'opencode',paths.opencode);
    const antiId=configureSource(db,'antigravity',paths.antigravity);
    configureSource(db,'dsh',paths.dsh);
    const metrics=createWriter(db,{id:antiId,harness:'antigravity'},'synthetic-performance-fixture');
    let seq=2;
    for (let offset=62;offset>=0;offset--) {
      const dateTime=atIso(offset), start=day(offset);
      const rows=[{...codexHeader('demo-codex-'+offset,{cwd:`D:/sample/codex-project-${offset%5}`,timestamp:dateTime}),timestamp:dateTime},
        {...codexModel(offset%6===0?'gpt-6.2-astra':'gpt-6.2-sol'),timestamp:dateTime}];
      const turn_id='demo-turn-'+offset, duration_ms=6400+(offset%15)*2400;
      rows.push({type:'event_msg',timestamp:dateTime,payload:{type:'task_started',turn_id}});
      const volume=Math.round(10+5*Math.sin(offset*1.4)+5*Math.cos(offset*.23)+(62-offset)/10);
      for (let i=0;i<volume;i++) {
        const input=12500+Math.round(26000*(1+Math.sin(i*.821+offset))+(62-offset)*700);
        const output=1600+i*111;
        const read=i%7?Math.round(input*(.35+((i+offset)%7)*.07)):0;
        const at=start+i*1310000;
        if(i===0)for(const [type,id,begin,end] of [['Reasoning','reasoning',400,2800],['CommandExecution','tool',3000,4100],['AgentMessage','message',4100,6200]]) {
          rows.push({type:'event_msg',timestamp:new Date(start+end).toISOString(),payload:{type:'item_completed',
            thread_id:'demo-codex-'+offset,turn_id,item:{type,id},started_at_ms:start+begin,completed_at_ms:start+end}});
        }
        rows.push({...response('demo-codex-'+offset,`req-demo-${offset}-${i}`,codexMetrics(input,output,read,Math.round(output*.58)),
          undefined,{text:sentinel,secret:sentinel}),timestamp:new Date(at).toISOString()});
        if(i===0){
          rows.at(-1).payload.turn_id=turn_id;
          rows.at(-1).timestamp=new Date(start+6200).toISOString();
          rows.push({type:'event_msg',timestamp:new Date(start+duration_ms).toISOString(),
            payload:{type:'task_complete',turn_id,duration_ms,time_to_first_token_ms:400+(offset%11)*75}});
        }
      }
      write(join(paths.codex,'sessions',`rollout-demo-${String(offset).padStart(2,'0')}.jsonl`),jsonl(rows));
      for (let i=0;i<5;i++) {
        const at=start+i*6130000;
        const rawOpen=9500+offset*396+i*3980;
        openCodeMessage(code,{id:'open-demo-'+seq,seq,at,input:rawOpen,cacheRead:16000+i*3100,cacheWrite:i*30,output:970+i*100,
          status:i===3&&offset%6===0?'failed':'completed',cost:(.023+offset*.003+i*.01).toFixed(6),extra:{description:sentinel,providerKey:sentinel}});
        antiUsage(anti,{id:'anti-demo-'+seq,idx:seq,at:at+6000,input:4500+i*900,read:1100+i*876,write:0,output:830+i*70,reasoning:45,mirror:i===0});
        dsh.push({...dshRequest(seq,{inputTokens:2100+i*780,outputTokens:414+i*50,cacheReadTokens:8000+i*108,cacheWriteTokens:0,
          totalTokens:10514+i*938},{interrupted:i===3&&offset%3===0,message:{text:sentinel}}),time:at+25000});
        seq++;
      }
      const metricBase=offset*10;
      transaction(db,()=>{
        for (let i=0;i<10;i++) {
          const input=10000+i*2400,output=1250+i*300;
          metrics.row({key:'timing-'+(metricBase+i),session:'timing-'+offset,project:'demo-compare-'+offset%3,
            at:start+i*2710000,grain:'request',status:i===5&&offset%5===0?'failed':'success',model:'demo-gemini-flash',provider:'demo-provider',
            schema:'synthetic-timing-v1',basis:'Test data. Explicit timestamp fields.',tokens:{input,output,cacheRead:3200+i*533,cacheWrite:0,reasoning:500},
            duration:6400+(i+offset)%15*2900,ttft:400+(i*7+offset)%24*115,generationMs:4600+(i+offset)%15*2200,writeMode:'exclusive'});
        }
      });
    }
    write(dshProject,jsonl(dsh));
    code.prepare('INSERT INTO provider_secret VALUES (?,?)').run('fake',sentinel);
    saveRates(db,[['openai','fixture-terra','4','16','0.22'],['demo-provider','demo-gemini-flash','0.8','4','0.1'],
      ['deepseek-official','demo-flash','0.4','1.2','0.01'],['openai','gpt-6.2-sol','2','10','0.1']]
      .flatMap(([provider,model,input,output,cacheRead])=>['historical','reference'].map(kind=>({
        provider,model,input,output,cacheRead,kind,currency:'USD',source:'本地测试费率',verified:date(0),start:date(62),
        unit:1000000,writeMode:'exclusive',cacheWrite:'0.25',
      }))));
    addPayment(db,{start:date(19),end:new Date(day(-11)).toISOString().slice(0,10),amount:'100',currency:'USD',label:'测试订阅'});
    const imported=await scan(db,{auto:false});
    if(imported.errors) throw new Error('Demo source error');
    return {sentinel,imported:imported.inserted};
  } finally { code.close(); anti.close(); db.close(); }
}
