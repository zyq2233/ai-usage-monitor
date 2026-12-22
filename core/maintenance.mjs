import { backupStore, checkBackup, SCHEMA_VERSION, transaction } from './storage.mjs';
import { isValued, selected } from './query.mjs';
import { createHash } from 'node:crypto';
import { json } from './model.mjs';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { bigRows, openStore, getSetting, putSetting, sourceList } from './storage.mjs';
import { scan } from './scanner.mjs';
import { priceIndex } from './pricing.mjs';

const tables = {
  settings:'key,value',
  sources:'id,harness,root,enabled,status,checked,detail,automatic',
  cursors:'source,file,signature,offset,state,finished',
  projects:'id,alias',
  sessions:'id,harness,parent,project,relation,start,alias',
  usage:`id,harness,source,file,session,project,at,start,time_basis,grain,status,provider,model,tier,effort,schema,version,basis,input,output,
    cache_read,cache_write,reasoning,source_total,total,fields,duration,ttft,reported,currency,write_mode,loc,generation_ms`,
  codex_turns:'id,source,session,project,at,duration,turn_ttft,status,provider,model,tier,effort,output_ms,output_tokens,tps_reason',
  usage_identities:'alias,usage_id',
  suppressed_usage:'id',
  scans:'id,started,finished,state,detail',
  issues:'source,file,loc,code,at',
  rates:'id,provider,model,kind,start,data,created',
  payments:'id,start,end,currency,amount,label',
};

export function restoreStore(db,path,recovery,progress = () => {}) {
  progress({stage:'checking'});
  const version=checkBackup(path);
  progress({stage:'saving_recovery'});
  backupStore(db,recovery);
  progress({stage:'restoring'});
  const root = version < SCHEMA_VERSION ? mkdtempSync(join(dirname(recovery),'restore-')) : null;
  const incoming = root ? join(root,'migrated.sqlite') : path;
  try {
    if (root) {
      const old=openStore(path,{readOnly:true,allowOlder:true});
      try { backupStore(old,incoming); } finally { old.close(); }
      openStore(incoming).close();
    }
    db.prepare('ATTACH DATABASE ? AS incoming').run(incoming);
    try {
      transaction(db, () => {
        for (const [table,columns] of Object.entries(tables)) {
          db.exec(`DELETE FROM main.${table}; INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM incoming.${table}`);
        }
      });
    } finally { db.exec('DETACH DATABASE incoming'); }
  } finally { if (root) removeStaging(root,incoming); }
  progress({stage:'complete'});
  return {recovery};
}

function deletionScope(db,input) {
  const {sql,params,period} = selected(input,undefined,true);
  const requiresPrice=['historical','reference','reported'].includes(input.unpriced);
  const index=requiresPrice?priceIndex(db):null;
  const fields=requiresPrice?'id, provider, model, tier, at, grain, input, output, cache_read, cache_write, reported, currency':'id';
  const hash=createHash('sha256').update(json({sql,params,input}));
  const ids=[];
  for (const row of bigRows(db,'SELECT '+fields+' FROM usage'+sql+' ORDER BY id',params)) {
    if (index && isValued(index,row,input.unpriced,input.referenceAt,input.currency)) continue;
    ids.push(row.id);
    hash.update(row.id);
  }
  return {ids,count:ids.length,period,fingerprint:hash.digest('hex')};
}

export function previewDeletion(db,input) {
  const {ids,...visible}=deletionScope(db,input);
  return visible;
}

export function deleteHistory(db,input,fingerprint) {
  return transaction(db,() => {
    const preview = deletionScope(db,input);
    if (preview.fingerprint !== fingerprint) throw new Error('history_preview_changed');
    if (!preview.count) return 0;
    db.exec('CREATE TEMP TABLE history_target (id TEXT PRIMARY KEY)');
    const pick=db.prepare('INSERT INTO history_target VALUES (?)');
    try {
      preview.ids.forEach(id=>pick.run(id));
      db.exec(`INSERT OR IGNORE INTO suppressed_usage SELECT id FROM history_target;
        INSERT OR IGNORE INTO suppressed_usage SELECT alias FROM usage_identities WHERE usage_id IN (SELECT id FROM history_target);
        DELETE FROM usage_identities WHERE usage_id IN (SELECT id FROM history_target)`);
      return db.prepare('DELETE FROM usage WHERE id IN (SELECT id FROM history_target)').run().changes;
    } finally { db.exec('DROP TABLE history_target'); }
  });
}

export async function reparseHistory(db,database,harness,notify=()=>{}) {
  const root = mkdtempSync(join(dirname(database),'reparse-'));
  const path = join(root,'staging.sqlite');
  const stages = stage => notify({stage});
  let replay = openStore(path);
  try {
    putSetting(replay,'identitySalt',getSetting(db,'identitySalt'));
    const src = sourceList(db,true).filter(row=>row.enabled&&(!harness||harness===row.harness));
    if (!src.length) throw new Error('no_replayable_sources');
    const register = replay.prepare('INSERT INTO sources(id,harness,root,enabled,automatic) VALUES (?,?,?,?,?)');
    src.forEach(row=>register.run(row.id,row.harness,row.root,1,row.automatic));
    stages('replaying_sources');
    const report = await scan(replay,{auto:false,progress:notify});
    replay.close();
    replay = null;
    stages('comparing_replayed_records');
    db.prepare('ATTACH DATABASE ? AS replay').run(path);
    try {
      return transaction(db,()=>{
        const proven = db.prepare(`SELECT count(*) AS n FROM main.usage u JOIN replay.usage r ON u.id=r.id
          WHERE u.harness=r.harness AND u.session=r.session AND u.source IN (SELECT id FROM replay.sources)`).get().n;
        const count = db.prepare('SELECT count(*) AS n FROM main.usage WHERE source IN (SELECT id FROM replay.sources)').get().n;
        const retained = count-proven;
        const fields = ['at','start','time_basis','grain','status','provider','model','tier','effort','schema','version','basis','input',
          'output','cache_read','cache_write','reasoning','source_total','total','fields','duration','ttft','generation_ms','reported','currency','write_mode'];
        db.exec(`UPDATE main.usage AS u SET ${fields.map(key=>key+'=r.'+key).join(',')}
          FROM replay.usage r WHERE u.id=r.id AND u.harness=r.harness AND u.session=r.session
          AND u.basis<>'covered_initial_baseline' AND u.source IN (SELECT id FROM replay.sources)`);
        const result = {proven,retained,sourceErrors:report.errors,updatedAt:Date.now()};
        putSetting(db,'lastReparse',result);
        return result;
      });
    } finally { db.exec('DETACH DATABASE replay'); }
  } finally {
    replay?.close();
    removeStaging(root,path);
  }
}

function removeStaging(root,path) {
  for (const entry of [path,path+'-wal',path+'-shm']) {
    try { unlinkSync(entry); } catch (error) { if (error.code!=='ENOENT') throw error; }
  }
  rmdirSync(root);
}

export function rename(db,kind,id,label) {
  const table = kind === 'session' ? 'sessions' : kind === 'project' ? 'projects' : null;
  if (!table || !/^[a-f0-9]{64}$/.test(id) || typeof label !== 'string' || !label.trim() || label.length > 80) throw new Error('invalid_alias');
  if (!db.prepare(`UPDATE ${table} SET alias=? WHERE id=?`).run(label.trim(),id).changes) throw new Error('missing_alias_target');
  return true;
}
