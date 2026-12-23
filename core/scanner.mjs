import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { setImmediate as yieldWorker } from 'node:timers/promises';
import manifest from '../package.json' with { type: 'json' };
import { canonicalRoot, candidates, discover, rootPresent } from './discovery.mjs';
import { alias, HARNESS, json, parse } from './model.mjs';
import { anchor, compressed, fileExists, fileKey, fileStamp, lines } from './files.mjs';
import { codexLine, fingerprint } from './codex.mjs';
import { dshLine } from './dsh.mjs';
import { reconcileCodexBaselines } from './codex-baseline.mjs';
import { antigravityReader } from './antigravity.mjs';
import { openCodeLegacy, openCodeReader } from './opencode.mjs';
import { openSourceDb } from './probe.mjs';
import { createCodexTurnWriter, createWriter, getSetting, readCursor, saveCursor, sourceList, transaction, upsertSource } from './storage.mjs';

const BATCH = 512;
// Codex and DSH use integer counters. Avoid visiting every field and text payload
// with a reviver unless the line could contain an integer outside Number's safe range.
const parseEvent = text => /\d{16}/.test(text) ? parse(text) : JSON.parse(text);
const empty = () => ({ files:0, processed:0, unchanged:0, parsed:0, inserted:0, updated:0, duplicates:0, skipped:0, errors:0, issues:0, deferred:0 });
function safeError(error) {
  if (['EACCES','EPERM','SQLITE_PERM','SQLITE_READONLY'].includes(error.code)) return 'source_permission';
  if (['ENOENT','ENOTDIR'].includes(error.code)) return 'source_missing';
  if (['SQLITE_BUSY','SQLITE_LOCKED'].includes(error.code) || [5,6].includes((error.errcode ?? 0) & 255)) return 'source_busy';
  if (error.message === 'unsupported_schema') return 'unsupported_schema';
  if (['invalid_zstd_frame','invalid_zstd_block','zstd_frame_too_large','jsonl_line_too_large'].includes(error.message)) return error.message;
  return 'source_read_error';
}

function seedBoundary(path,size) {
  const iterator = lines(path,size,0);
  try {
    const first = iterator.next();
    if (first.done) return null;
    let header;
    try { header = parseEvent(first.value.text); } catch { return null; }
    if (header?.isSeeded !== true) return null;
    let cut = null;
    for (const line of iterator) {
      if (!line.text.includes('session/end-seed')) continue;
      let event;
      try { event = parseEvent(line.text); } catch { continue; }
      if (event?.type === 'session/end-seed' && event?.data?.inherited === true) cut = line.at;
    }
    return cut;
  } finally { iterator.return(); }
}

function writer(db,source,key,counts,reasons) {
  const storage = createWriter(db,source,key);
  const reason = (code,n=1) => { if(n) reasons[code] = (reasons[code] ?? 0) + n; };
  return {
    row(value) {
      const result=storage.row(value);
      if (result==='updated') counts.updated++;
      else if (result) counts.inserted++;
      else { counts.duplicates++; reason('existing_or_suppressed'); }
    },
    inherited(eventKey,loc) {
      const id=alias(getSetting(db,'identitySalt'),'usage:dsh',eventKey);
      db.prepare("UPDATE usage SET basis='inherited_seed' WHERE id=? AND source=? AND file=? AND loc=? AND harness='dsh'").run(id,source.id,key,loc);
    },
    turn:source.harness === 'codex' ? createCodexTurnWriter(db,source) : undefined,
    parsed() { counts.parsed++; },
    skip:reason,
    issue(code,loc) { counts.issues++; reason(code); storage.issue(code,loc); },
  };
}

async function scanJsonl(db,source,path,key,counts,control) {
  const stamp = fileStamp(path);
  const saved = control.recheck ? null : readCursor(db,source.id,key);
  const cursor = source.harness==='dsh' && !saved?.state.stepTiming ? null : saved;
  const packed = compressed(path);
  const signature = json([stamp.identity,stamp.changed,stamp.size]);
  if (cursor?.signature === signature && cursor.finished) {
    counts.unchanged++;
    if (cursor.state.deferred) counts.deferred++;
    return cursor.state.recognized;
  }
  let offset = 0;
  let state = source.harness==='dsh' ? {stepTiming:true} : {};
  if (cursor?.signature === signature || (!packed && cursor?.state.anchor != null && stamp.size >= cursor.offset &&
      JSON.parse(cursor.signature)[0] === stamp.identity && anchor(path,cursor.offset) === cursor.state.anchor)) {
    offset = cursor.offset;
    state = cursor.state;
  }
  if (source.harness==='dsh' && (!offset || state.seeded)) {
    const cut=seedBoundary(path,stamp.size);
    if(cut!=null && state.cut!==cut) {
      // Re-read the same session and prove inherited IDs, not just byte offsets.
      offset=0;
      state={stepTiming:true,cut};
    }
  }
  const parseLine = source.harness === 'codex' ? codexLine : dshLine;
  const sourceWrite = writer(db,source,key,counts,control.reasons);
  const result = {};
  const iterator = lines(path,stamp.size,offset,result);
  let done = false;
  try {
    while (!done && !control.cancelled()) {
      transaction(db, () => {
        for (let number = 0; number < BATCH; number++) {
          const item = iterator.next();
          if (item.done) { done = true; break; }
          const line = item.value;
          offset = line.end;
          if (!line.text) continue;
          let event;
          try { event = parseEvent(line.text); }
          catch { counts.skipped++; sourceWrite.issue('invalid_json_line',line.at); continue; }
          parseLine(event,state,{path,loc:line.at,write:sourceWrite});
        }
        if (!packed) state.anchor = anchor(path,offset);
        if (done) {
          state.deferred = Boolean(result.incompleteLine || result.incompleteFrame);
          if (state.seeded && state.cut == null) sourceWrite.issue('seed_boundary_missing');
        }
        saveCursor(db,source.id,key,signature,offset,state,done);
      });
      control.notify();
      await yieldWorker();
    }
  } finally { iterator.return(); }
  if (result.incompleteLine || result.incompleteFrame) counts.deferred++;
  return Boolean(state.recognized);
}

async function scanSourceDb(db,source,path,key,counts,control) {
  const main = fileStamp(path);
  const wal = fileExists(path+'-wal') ? fileStamp(path+'-wal') : null;
  // Recompute OpenCode coverage for sessions with no surviving messages.
  const parserVersion={opencode:4,antigravity:3};
  const signature = json([main,wal,parserVersion[source.harness]]);
  const saved = control.recheck ? null : readCursor(db,source.id,key);
  if (saved?.signature === signature && saved.finished) { counts.unchanged++; return saved.state.schema; }
  const input = openSourceDb(path);
  const output = writer(db,source,key,counts,control.reasons);
  try {
    const reader = source.harness === 'opencode' ? openCodeReader(input) :
      antigravityReader(input,fingerprint(basename(path,'.db')));
    let cursor = saved?.signature === signature ? saved.state.progress : source.harness === 'opencode' ? -1 : null;
    if (cursor===-1) reader.skips?.(output);
    let finished = false;
    while (!finished && !control.cancelled()) {
      transaction(db, () => {
        cursor = reader.page(cursor,BATCH,output);
        finished = cursor == null;
        saveCursor(db,source.id,key,signature,0,{progress:cursor,schema:reader.schema},finished);
      });
      control.notify();
      await yieldWorker();
    }
    return reader.schema;
  } finally { input.close(); }
}

function scanLegacy(db,source,path,key,counts,control) {
  const signature = json([fileStamp(path),'legacy-usage-v2']);
  if (!control.recheck && readCursor(db,source.id,key)?.signature === signature) { counts.unchanged++; return true; }
  const output = writer(db,source,key,counts,control.reasons);
  let value;
  try { value = parse(readFileSync(path,'utf8')); }
  catch (error) { if (error.code) throw error; output.issue('invalid_legacy_message'); return false; }
  transaction(db,() => {
    openCodeLegacy(value,0,output);
    saveCursor(db,source.id,key,signature,0,{},true);
  });
  return true;
}

export async function scan(db,{ auto = true, only = null, cancelled = () => false, progress = () => {} } = {}) {
  const started = Date.now();
  const totals = empty();
  const diagnostics = [];
  const id = db.prepare("INSERT INTO scans(started,state,detail) VALUES (?,'running',?)").run(started,json(totals)).lastInsertRowid;
  let kind = null, lastUpdate = 0;
  const notify = (force = false) => {
    const now = Date.now();
    if (!force && now-lastUpdate < 100) return;
    lastUpdate = now;
    progress({ ...totals, harness:kind, elapsed:now-started, started });
  };
  try {
    if (auto) {
      for (const [harness,roots] of Object.entries(candidates())) {
        if (only && harness !== only) continue;
        for (const root of roots) {
          try { if (rootPresent(root)) upsertSource(db,harness,canonicalRoot(root),true); }
          catch (error) {
            diagnostics.push({ harness, code:safeError(error) });
            upsertSource(db,harness,canonicalRoot(root),true);
          }
        }
      }
    }
    const salt = getSetting(db,'identitySalt');
    for (const entry of sourceList(db,true)) {
      if (cancelled()) break;
      if (!entry.enabled || (only && only !== entry.harness)) continue;
      const {harness,root} = entry;
      kind = harness;
      const counts = empty(), schemas = new Set(), issues = new Set();
      const base = { ...totals };
      const reasons = {};
      const control = { cancelled, reasons, recheck:harness!=='codex' && !entry.detail?.lastParsed, notify: () => {
        for (const key of Object.keys(counts)) totals[key] = base[key] + counts[key];
        notify();
      }};
      let status = 'available';
      try {
        const files = discover(harness,root,!entry.automatic);
        counts.files = files.length;
        control.notify();
        let hasSchema = false;
        for (const item of files) {
          if (cancelled()) break;
          const path = item.path ?? item;
          const relative = harness === 'dsh' ? fileKey(root,dirname(path)) : harness === 'codex' ? basename(fileKey(root,path)) : fileKey(root,path);
          const key = alias(salt,`file:${harness}`,relative || basename(path));
          try {
            const schema = harness === 'antigravity' || item.variant === 'db' ?
              await scanSourceDb(db,entry,path,key,counts,control) : item.variant === 'legacy' ?
                scanLegacy(db,entry,path,key,counts,control) : await scanJsonl(db,entry,path,key,counts,control);
            if (schema) {
              hasSchema = true;
              schemas.add(typeof schema === 'string' ? schema : harness === 'dsh' ? 'dsh-session-jsonl' :
                harness === 'codex' ? 'codex-jsonl' : 'opencode-legacy-message-json');
            } else { counts.skipped++; reasons.unrecognized_file = (reasons.unrecognized_file ?? 0) + 1; }
          } catch (error) {
            const code = safeError(error);
            issues.add(code);
            counts.errors++;
            writer(db,entry,key,counts,reasons).issue(code);
          }
          counts.processed++;
          control.notify();
        }
        status = cancelled() ? 'cancelled' : !files.length ? 'not_found' :
          hasSchema && (counts.errors || counts.issues || counts.skipped || counts.deferred) ? 'partial' :
          hasSchema ? 'available' : issues.has('source_busy') ? 'busy' :
          issues.has('source_permission') ? 'no_access' : 'unsupported';
      } catch (error) {
        const code = safeError(error);
        status = code === 'source_permission' ? 'no_access' : 'error';
        issues.add(code);
        counts.errors++;
      }
      if (harness==='codex' && !cancelled()) {
        const result=reconcileCodexBaselines(db,entry.id);
        counts.updated+=result.updated;
        if (result.matched) reasons.covered_initial_baseline=result.matched;
      }
      control.notify();
      const coverage = db.prepare(`SELECT count(*) AS records,min(at) AS first,max(at) AS last,
        count(at) AS timestamps,count(CASE WHEN grain='turn' THEN duration END) AS turnDurations,
        count(CASE WHEN grain='request' AND basis<>'message_usage' THEN duration END) AS requestDurations,
        count(ttft) AS requestTTFT,count(generation_ms) AS generationDurations FROM usage
        WHERE source=? AND basis NOT IN ('covered_initial_baseline','covered_snapshot','inherited_seed')`).get(entry.id);
      if (harness==='codex') {
        coverage.turnDurations=db.prepare('SELECT count(duration) AS n FROM codex_turns WHERE source=?').get(entry.id).n;
      }
      if (!counts.files) reasons[status === 'not_found' ? 'no_candidates' : status] = 1;
      if (counts.unchanged) reasons.unchanged = counts.unchanged;
      if (counts.deferred) reasons.deferred = counts.deferred;
      if (harness==='dsh' && counts.parsed && !coverage.records) reasons.no_billable_session=1;
      const lastParsed = (status==='cancelled' || (counts.files && counts.files === counts.unchanged)) && entry.detail?.lastParsed
        ? entry.detail.lastParsed : {parsed:counts.parsed,inserted:counts.inserted,reasons};
      const report = { ...counts, ...coverage, schemas:schemas.size ? [...schemas] : entry.detail?.schemas ?? [],
        issueCount:counts.issues, issues:[...issues], reasons,
        ...(status==='cancelled' && !entry.detail?.lastParsed ? {} : {lastParsed}),adapter:manifest.version };
      db.prepare("UPDATE sources SET status=CASE WHEN enabled THEN ? ELSE 'disabled' END,checked=?,detail=? WHERE id=?")
        .run(status,Date.now(),json(report),entry.id);
      diagnostics.push({harness,status,...report});
    }
    const state = cancelled() ? 'cancelled' : totals.errors || totals.issues || totals.skipped || totals.deferred ? 'partial' : 'done';
    const finish = { ...totals, state, elapsed:Date.now()-started, sources:diagnostics };
    // Keep recent successful idle scans and all runs with changes or failures.
    db.prepare(`DELETE FROM scans WHERE id<? AND state='done' AND json_extract(detail,'$.inserted')=0
      AND json_extract(detail,'$.updated')=0 AND json_extract(detail,'$.errors')=0 AND json_extract(detail,'$.issues')=0`).run(id-500);
    db.prepare('UPDATE scans SET finished=?,state=?,detail=? WHERE id=?').run(Date.now(),state,json(finish),id);
    notify(true);
    return finish;
  } catch (error) {
    db.prepare("UPDATE scans SET finished=?,state='error',detail=? WHERE id=?").run(Date.now(),json(totals),id);
    throw error;
  }
}

export async function backfillCodexTurns(db,{ auto = true, progress = () => {}, cancelled = () => false } = {}) {
  const result = {files:0,checked:0,paired:0,timed:0,turnTTFT:0,turnTPS:0,written:0,reasons:{}};
  const skip = code => { result.reasons[code] = (result.reasons[code] ?? 0) + 1; };
  if (auto) for (const root of candidates().codex) {
    try {
      if (rootPresent(root)) upsertSource(db,'codex',canonicalRoot(root),true);
    } catch (error) { skip(safeError(error)); }
  }
  const seen = new Set();
  for (const source of sourceList(db,true).filter(item=>item.harness==='codex' && item.enabled)) {
    let files;
    try { files=discover('codex',source.root,!source.automatic); }
    catch (error) { skip(safeError(error)); continue; }
    const save = createCodexTurnWriter(db,source);
    for (const path of files) {
      if (cancelled()) return {...result,cancelled:true};
      if (seen.has(path)) continue;
      seen.add(path);
      result.files++;
      try {
        const stamp = fileStamp(path), state = {}, pending = [];
        const info = {};
        const write = {row:()=>{},issue:()=>{},turn:row=>pending.push(row)};
        const flush = () => transaction(db,()=>{
          for (const row of pending) {
            result.paired++;
            if (row.duration != null) result.timed++; else skip('duration_missing');
            if (row.turnTTFT != null) result.turnTTFT++;
            if (row.outputMs!=null) result.turnTPS++; else if(row.tpsReason) skip(row.tpsReason);
            result.written += save(row);
          }
          pending.length=0;
        });
        let read = 0;
        for (const line of lines(path,stamp.size,0,info)) {
          if (!line.text) continue;
          if (/session_meta|thread\.started|turn_context|thread_settings_applied|item_completed|token_(?:usage_record|count)|(?:task|turn)_(?:started|complete|aborted)/.test(line.text)) {
            let event;
            try { event=parseEvent(line.text); } catch { skip('invalid_json_line'); continue; }
            codexLine(event,state,{path,loc:line.at,write});
          } else state.ordinal=(state.ordinal??-1)+1;
          if (++read % 4096 === 0) {
            if (pending.length) flush();
            if (cancelled()) return {...result,cancelled:true};
            await yieldWorker();
          }
        }
        if (pending.length) flush();
        if (Object.keys(state.turnStarts??{}).length) skip('unmatched_turn_start');
        if (info.incompleteLine || info.incompleteFrame) skip('trailing_incomplete_log');
        result.checked++;
      } catch (error) { skip(safeError(error)); }
      if (result.files%12===0) progress({current:result.checked,files:result.files,timed:result.timed});
      await yieldWorker();
    }
  }
  if (!result.files) skip('no_candidates');
  return result;
}

export function configureSource(db,harness,root) {
  if (!Object.hasOwn(HARNESS,harness) || typeof root !== 'string' || !root.trim()) throw new Error('invalid_source');
  return upsertSource(db,harness,canonicalRoot(root));
}
