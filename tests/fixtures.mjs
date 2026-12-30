import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const LINE_TIME = '2026-08-15T07:30:00.000Z';
export const EPOCH = Date.parse(LINE_TIME);
const encode = value => JSON.stringify(value);
export const jsonl = rows => rows.map(encode).join('\n')+'\n';
export const write = (path,bytes) => { mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,bytes); return path; };
export const append = (path,value) => appendFileSync(path,encode(value)+'\n');
export const codexHeader = (id='codex-fixture', extra={}) => ({
  timestamp:LINE_TIME,type:'session_meta',payload:{id,timestamp:LINE_TIME,cwd:'X:/synthetic/project-a',model_provider:'openai',cli_version:'0.171.0',...extra},
});
export const codexModel = (model='fixture-sol') => ({timestamp:LINE_TIME,type:'turn_context',payload:{model,service_tier:'standard'}});
export const codexMetrics = (input,output=0,read=0,reasoning=0) =>
  ({input_tokens:input,cached_input_tokens:read,output_tokens:output,reasoning_output_tokens:reasoning,total_tokens:input+output});
export const snapshot = (total,last,at=LINE_TIME) => ({
  timestamp:at,type:'event_msg',payload:{type:'token_count',info:{total_token_usage:total,...(last?{last_token_usage:last}:{})}},
});
export const response = (thread,response,usage,total,extra={}) => ({
  timestamp:LINE_TIME,type:'token_usage_record',payload:{thread_id:thread,response_id:response,usage,thread_token_usage:total,...extra},
});
export const dshHeader = (id='dsh-fixture',extra={}) => ({type:'session',version:4,id,createdAt:EPOCH,cwd:'X:/synthetic/project-b',...extra});
export const dshRoute = {type:'request/header',seq:1,time:EPOCH,data:{header:{config:{provider:'deepseek-official',model:'fixture-flash'}}}};
export const dshRequest = (seq,usage,extra={})=>({type:'assistant/message',seq,time:EPOCH+seq*60000,data:{usage,...extra}});

export function openCodeFixture(path) {
  mkdirSync(dirname(path),{recursive:true});
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE session_v2(id TEXT PRIMARY KEY,project_id TEXT,parent_id TEXT,time_created INTEGER,fork_session_id TEXT,fork_boundary TEXT);
    CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,time_updated INTEGER,data TEXT);
    CREATE TABLE provider_secret(id TEXT,value TEXT);
    INSERT INTO session_v2 VALUES ('parent','proj',NULL,${EPOCH},NULL,NULL);
    INSERT INTO session_v2 VALUES ('fork','proj',NULL,${EPOCH},'parent','{"type":"through","messageID":"base-1"}');`);
  return db;
}

export function openCodeMessage(db,{id='base-1',session='parent',seq=1,kind='assistant',at=EPOCH,status='completed',
  cost='0.0012300000000000000001',input=20,cacheRead=70,cacheWrite=10,output=9,reasoning=3,extra={}}={}) {
  const data={model:{modelID:'fixture-terra',providerID:'openai'},tokens:{input,cache:{read:cacheRead,write:cacheWrite},output,reasoning,
    total:input+cacheRead+cacheWrite+output+reasoning},time:{created:at,completed:at+3000},status,...extra};
  const exactRaw=encode(data).slice(0,-1)+',"cost":'+cost+'}';
  db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?,?)').run(id,session,kind,seq,at,at+3000,exactRaw);
}

function varint(value) {
  const out=[];
  let n=BigInt(value);
  while(n>=128n){ out.push(Number(n&127n)|128); n>>=7n; }
  out.push(Number(n));
  return Buffer.from(out);
}
export function message(fields) {
  return Buffer.concat(fields.map(([id,value])=>{
    if (typeof value==='number'||typeof value==='bigint') return Buffer.concat([varint(id<<3),varint(value)]);
    const text=Buffer.isBuffer(value)?value:Buffer.from(value,'utf8');
    return Buffer.concat([varint(id<<3|2),varint(text.length),text]);
  }));
}
export function antigravityFixture(path) {
  mkdirSync(dirname(path),{recursive:true});
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,metadata BLOB)');
  return db;
}
export function antiUsage(db,{id='anti-1',at=EPOCH,idx=1,input=20,read=90,write=5,output=30,reasoning=5,mirror=true}={}) {
  const ts=message([[1,Math.floor(at/1000)]]);
  const metrics=message([[2,input],[3,output],[4,write],[5,read],[9,reasoning],[11,id]]);
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(idx,
    message([[1,message([[4,metrics],[9,message([[4,ts]])],[19,'fixture-antigravity']])]]));
  if(mirror) db.prepare('INSERT INTO steps VALUES (?,?)').run(idx,
    message([[8,ts],[9,metrics],[24,message([[12,'fixture-antigravity']])]]));
}

export function rawZstd(input) {
  const data=Buffer.from(input);
  const header=Buffer.alloc(9);
  header.writeUInt32LE(0xfd2fb528);
  header[4]=0xa0;
  header.writeUInt32LE(data.length,5);
  const blocks=[header];
  for(let offset=0;offset<data.length||offset===0;offset+=131072) {
    const chunk=data.subarray(offset,offset+131072);
    const meta=Buffer.alloc(3);
    meta.writeUIntLE(chunk.length*8+(offset+chunk.length===data.length?1:0),0,3);
    blocks.push(meta,chunk);
  }
  return Buffer.concat(blocks);
}

export function sourcePaths(root) {
  return {codex:join(root,'codex'),opencode:join(root,'opencode'),antigravity:join(root,'antigravity'),dsh:join(root,'dsh')};
}
