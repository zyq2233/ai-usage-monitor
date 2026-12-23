// Explicit maintenance. No source identifiers or message content in the preview.
import { basename, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { openStore,getSetting,sourceList,backupStore,checkBackup,transaction,bigStatement } from '../core/storage.mjs';
import { fileKey,fileStamp,lines } from '../core/files.mjs';
import { discover } from '../core/discovery.mjs';
import { alias,json,parse,normalize } from '../core/model.mjs';
import { codexLine } from '../core/codex.mjs';

const digest=value=>createHash('sha256').update(json(value)).digest('hex');
function preview(db) {
  const salt=getSetting(db,'identitySalt'), groups=new Map(), proven=[];
  const rows=bigStatement(db,`SELECT * FROM usage WHERE harness='codex' AND grain='session_delta'
    AND basis='cumulative_advance' AND at IS NOT NULL AND loc IS NOT NULL ORDER BY id`).all();
  for(const row of rows) {
    const k=[row.source,row.file,row.loc].join('/');
    if(!groups.has(k)) groups.set(k,[]);
    groups.get(k).push(row);
  }
  for(const [k,group] of groups) {
    const [a,b]=group;
    if(group.length!==2||Object.keys(a).some(name=>name!=='id'&&a[name]!==b[name])) groups.delete(k);
  }
  const files=new Set([...groups.values()].map(([a])=>a.file));
  const linked=db.prepare('SELECT 1 FROM usage_identities WHERE usage_id=? OR alias=? UNION SELECT 1 FROM suppressed_usage WHERE id=?');
  for(const source of sourceList(db,true).filter(s=>s.enabled&&s.harness==='codex'&&files.size)) {
    for(const path of discover('codex',source.root,!source.automatic)) {
      const file=alias(salt,'file:codex',basename(fileKey(source.root,path)));
      if(!files.has(file)) continue;
      const state={}, seen=new Map(), hits=[], stamp=fileStamp(path), result={};
      const write={issue(){},row(raw){
        if(raw.grain!=='session_delta') return;
        const row=normalize(raw), key=alias(salt,'usage:codex',row.identities?.[0]);
        seen.set(key,(seen.get(key)??0)+1);
        const group=groups.get([source.id,file,row.loc].join('/'));
        if(!group||!key) return;
        const id=alias(salt,'usage:codex',row.key);
        const next=alias(salt,'usage:codex',row.key.replace(':'+state.ordinal+':',':'+(state.ordinal+1)+':'));
        const a=group.find(v=>v.id===id), b=group.find(v=>v.id===next);
        if(!a||!b||a===b||linked.get(b.id,b.id,b.id)||a.session!==alias(salt,'session:codex',row.session)||
          a.project!==alias(salt,'project:codex',row.project)||a.model!==row.model||a.provider!==row.provider||
          Number(a.at)!==row.at||(a.start===null?null:Number(a.start))!==row.start||a.total!==row.total||
          !['input','output','reasoning','cacheRead','cacheWrite','sourceTotal'].every(field=>
            row.tokens[field]===a[field.replace(/[A-Z]/g,c=>'_'+c.toLowerCase())])) return;
        hits.push({id,duplicate:b.id,total:a.total,key});
      }};
      for(const l of lines(path,stamp.size,0,result)) {
        if(!l.text) continue;
        const event=/\d{16}/.test(l.text)?parse(l.text):JSON.parse(l.text);
        codexLine(event,state,{path,loc:l.at,write});
      }
      if(result.incompleteLine||result.incompleteFrame||json(stamp)!==json(fileStamp(path))) throw Error('source_incomplete_or_changed');
      for(const hit of hits) if(seen.get(hit.key)===1) proven.push(hit);
    }
  }
  proven.sort((a,b)=>a.id.localeCompare(b.id));
  console.log(json({candidates:groups.size,verified:proven.length,tokens:proven.reduce((n,r)=>n+r.total,0n),digest:digest(proven)}));
  return proven;
}

const [, , path, approval]=process.argv;
if(!path) throw Error('ledger_path_required');
const db=openStore(path,{readOnly:true});
db.exec('BEGIN');
const before=preview(db);
db.exec('COMMIT');
if(approval) {
  if(!before.length||approval!==digest(before)) throw Error('preview_mismatch');
  const dir=join(dirname(path),'backups','reconcile');
  mkdirSync(dir,{recursive:true});
  const backup=join(dir,'before-'+Date.now()+'.sqlite');
  backupStore(db,backup);
  checkBackup(backup);
  const copy=openStore(backup,{readOnly:true});
  const snapshot=d=>digest(bigStatement(d,'SELECT * FROM usage ORDER BY id').all());
  const expected=snapshot(copy);
  copy.close();
  db.close();
  const live=openStore(path);
  transaction(live,()=>{
    if(snapshot(live)!==expected||digest(preview(live))!==approval) throw Error('ledger_changed');
    const mark=live.prepare("UPDATE usage SET basis='covered_snapshot' WHERE id=? AND basis='cumulative_advance'");
    const link=live.prepare('INSERT OR IGNORE INTO usage_identities VALUES (?,?)');
    const lookup=live.prepare('SELECT usage_id FROM usage_identities WHERE alias=?');
    for(const r of before) {
      link.run(r.key,r.id);
      if(lookup.get(r.key).usage_id!==r.id||mark.run(r.duplicate).changes!==1) throw Error('mark_failed');
    }
    if(live.prepare('PRAGMA integrity_check').get().integrity_check!=='ok') throw Error('integrity');
  });
  live.close();
  console.log('verified backup and reversible marks committed');
} else db.close();
