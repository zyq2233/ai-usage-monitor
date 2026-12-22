import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { dshLine } from '../core/dsh.mjs';
import { openCodeReader } from '../core/opencode.mjs';
import { EPOCH,dshHeader,dshRequest,dshRoute,openCodeMessage } from './fixtures.mjs';

test('OpenCode v2 measures provider streams separately from tool completion and reports unexplained session totals',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,time_updated INTEGER,data TEXT);
    CREATE TABLE session_v2(id TEXT PRIMARY KEY,tokens_input INTEGER,tokens_cache_read INTEGER,tokens_cache_write INTEGER,
      tokens_output INTEGER,tokens_reasoning INTEGER,fork_session_id TEXT);
    INSERT INTO session_v2 VALUES ('parent',68,210,30,27,9,NULL);`);
  const timing={created:EPOCH,firstToken:EPOCH+125,streamed:EPOCH+800,completed:EPOCH+14000};
  openCodeMessage(db,{extra:{time:timing}});
  openCodeMessage(db,{id:'missing',seq:2,extra:{time:{...timing,firstToken:undefined}}});
  openCodeMessage(db,{id:'bad',seq:3,extra:{time:{...timing,firstToken:EPOCH+1200}}});
  const reader=openCodeReader(db),rows=[],skips={};
  const write={row:r=>rows.push(r),skip:(code,n)=>{skips[code]=n}};
  reader.skips(write);
  assert.equal(skips.session_usage_gap_tokens,8);
  db.exec("INSERT INTO session_v2 VALUES ('empty',10,20,0,4,1,NULL),('fork',20,0,0,5,0,'parent')");
  reader.skips(write);
  assert.equal(skips.session_usage_gap_tokens,43);
  reader.page(-1,10,write);
  assert.equal(rows.length,3);
  assert.deepEqual(rows.map(r=>[r.grain,r.basis,r.duration,r.ttft,r.generationMs]),[
    ['request','streamed_message',800,125,675],
    ['request','streamed_message',800,null,null],
    ['request','streamed_message',800,null,null],
  ]);
});

test('DSH joins a single step to its own stream, including packed reasoning, tool deltas and unsuccessful attempts',()=>{
  const rows=[],write={row:r=>rows.push(r)},state={};
  const read=e=>dshLine(e,state,{write,loc:e.seq??0});
  read(dshHeader());
  read(dshRoute);
  const start=step=>read({type:'step/start',time:EPOCH,seq:step,data:{turn:1,step}});
  const finish=(step,stream,type='assistant/message')=>read({...dshRequest(step+5,{inputTokens:10,outputTokens:2,totalTokens:12},
    {turn:1,step,stream}),type,time:EPOCH+2000});
  const packed=[{type:'reasoning-chunks',texts:['','ok'],dt:[50],time0:EPOCH+100}];
  start(1);
  finish(1,packed);
  start(2);
  finish(2,[{type:'tool-call-chunks',args:[''],name:'tool',dt:[],time0:EPOCH+300}]);
  start(3);
  finish(3,[{type:'chunk',time:EPOCH+220,chunk:{type:'text-delta',text:'token'}}],'assistant/attempt');
  finish(3,packed);
  start(4);
  finish(5,packed);
  assert.deepEqual(rows.map(r=>[r.duration,r.ttft,r.generationMs]),[
    [2000,150,1850],[2000,300,1700],[2000,220,1780],
    [undefined,undefined,undefined],[undefined,undefined,undefined],
  ]);
  assert.equal(rows[2].status,'failed');
  assert.ok(!JSON.stringify(state).includes('token'));
});
