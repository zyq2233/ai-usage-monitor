import { count, duration, epochTime, parse, sumFields } from './model.mjs';
import { fingerprint } from './codex.mjs';
import { columns } from './probe.mjs';

function parseTokens(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const fresh=count(raw.input), visible=count(raw.output), sourceTotal=count(raw.total);
  let cacheRead=count(raw.cache?.read), cacheWrite=count(raw.cache?.write), reasoning=count(raw.reasoning);
  const known=sumFields(fresh,visible,cacheRead??0n,cacheWrite??0n,reasoning??0n);
  const inferred={};
  if(known!=null && sourceTotal===known) {
    if(raw.cache?.read==null) {cacheRead=0n; inferred.cacheRead='derived';}
    if(raw.cache?.write==null) {cacheWrite=0n; inferred.cacheWrite='derived';}
    if(raw.reasoning==null) {reasoning=0n; inferred.reasoning='derived';}
  }
  let input=sumFields(fresh,cacheRead,cacheWrite), output=sumFields(visible,reasoning);
  if(known!=null && sourceTotal!=null && sourceTotal>=known) {
    if(input==null && output!=null) input=sourceTotal-output;
    if(output==null && input!=null) output=sourceTotal-input;
  }
  return { input,output,cacheRead,cacheWrite,reasoning,sourceTotal,fresh,visible,inferred };
}

function makeRecord(value, owner, schema, loc) {
  const id = fingerprint(value.id), session = fingerprint(value.sessionID);
  const tokens = parseTokens(value.tokens);
  if (!id || !session || !tokens) return null;
  if (!Object.values(tokens).some(value => typeof value==='bigint' && value > 0n) && !(Number(value.cost) > 0)) return null;
  const start = epochTime(value.time?.created);
  const finish = epochTime(value.time?.completed);
  // In v2 a streamed assistant step ends before any tools settle. completed
  // can be minutes later and must not inflate the generation window.
  const streamed = schema==='opencode-sqlite-v2' ? epochTime(value.time?.streamed) : null;
  const first = epochTime(value.time?.firstToken);
  const request = duration(start,streamed)!=null && (finish==null || streamed<=finish);
  const validFirst = request && first!=null && start<=first && first<=streamed;
  const compaction = value.type === 'compaction';
  const failed = value.failed === true || Boolean(value.error) || value.status === 'failed';
  const interrupted = value.status === 'aborted' || value.status === 'interrupted' || value.error?.name === 'MessageAbortedError';
  return {
    key:`message:${session}:${id}`, session, parent:fingerprint(owner?.parent), project:fingerprint(owner?.project),
    relation: owner?.relation, sessionStart:epochTime(owner?.start),
    provider:value.model?.providerID ?? value.providerID,
    model:value.model?.id ?? value.model?.modelID ?? value.modelID,
    tier:value.serviceTier, effort:value.reasoningEffort,
    at:start, start, loc, grain:request || compaction ? 'request' : 'turn',
    duration:request ? duration(start,streamed) : compaction ? null : duration(start,finish),
    ttft:validFirst ? first-start : null,
    generationMs:validFirst && streamed>first ? streamed-first : null,
    status:interrupted ? 'interrupted' : failed ? 'failed' : finish != null || value.status === 'completed' ? 'success' : 'unknown',
    schema, basis:request?'streamed_message':'message_usage', tokens, writeMode:'exclusive',
    reportedAmount:value.cost, currency:value.cost == null ? null : 'USD',
    fieldStates:{input:'derived',output:'derived',...tokens.inferred},
    partial:tokens.input==null||tokens.output==null ? {fresh:tokens.fresh,visible:tokens.visible} : null,
  };
}

export function openCodeLegacy(value, loc, write) {
  if (value?.role !== 'assistant') { write.skip?.('non_assistant_message'); return; }
  if (!value.tokens || typeof value.tokens !== 'object') { write.skip?.('missing_message_usage'); return; }
  write.parsed?.();
  const record = makeRecord(value,null,'opencode-legacy-message-json',loc);
  if (record) write.row(record); else write.skip?.('empty_or_invalid_message_usage');
}

function inspectSessions(db, modern, hasSeq) {
  const table = modern ? 'session_v2' : 'session';
  const names = columns(db,table);
  const entries = new Map();
  if (!names.has('id')) return entries;
  const column = field => names.has(field) ? field : 'NULL';
  const begin = hasSeq ? ['fork_session_id','fork_boundary'].every(field => names.has(field)) : false;
  const fork = begin ? 'fork_session_id' : 'NULL';
  const boundary = begin ? 'fork_boundary' : 'NULL';
  const select = db.prepare(`SELECT id,${column('project_id')} AS project,${column('parent_id')} AS parent,
    ${column('time_created')} AS start,${fork} AS fork,${boundary} AS boundary FROM ${table}`);
  const through = begin ? db.prepare('SELECT seq FROM session_message WHERE session_id=? AND id=?') : null;
  const before = begin ? db.prepare('SELECT max(seq) AS seq FROM session_message WHERE session_id=? AND seq<?') : null;
  for (const row of select.all()) {
    const info = { project:row.project, start:row.start, parent:row.fork ?? row.parent,
      relation:row.fork ? 'fork' : row.parent ? 'subagent' : null, cutoff:null, unresolved:false };
    if (row.fork) {
      let parsed;
      try { parsed = JSON.parse(row.boundary); } catch { parsed = null; }
      if (parsed?.messageID && ['through','before'].includes(parsed.type)) {
        const cut = through.get(row.fork,parsed.messageID)?.seq;
        if (cut != null) info.cutoff = parsed.type === 'through' ? cut : before.get(row.fork,cut)?.seq ?? -1;
      }
      info.unresolved = info.cutoff == null;
    }
    entries.set(row.id,info);
  }
  return entries;
}

// Session lifetime counters can include auxiliary calls whose message, model
// and date were never persisted. Show the gap without creating fake requests.
function sessionGap(db) {
  const fields = columns(db,'session_v2');
  const counters = ['input','output','reasoning','cache_read','cache_write'];
  if (!fields.has('id') || !counters.every(key=>fields.has('tokens_'+key))) return 0;
  const total=counters.map(key=>'s.tokens_'+key).join('+');
  const parts=counters.map(key=>"coalesce(json_extract(data,'$.tokens."+key.replace('_','.')+"'),0)").join('+');
  const root=fields.has('fork_session_id')?'WHERE s.fork_session_id IS NULL':'';
  return db.prepare(`WITH messages AS (
      SELECT session_id,sum(${parts}) AS recorded FROM session_message
      WHERE type IN ('assistant','compaction') AND json_valid(data) AND json_type(data,'$.tokens')='object'
      GROUP BY session_id
    ) SELECT coalesce(sum(max(0,(${total})-coalesce(m.recorded,0))),0) AS gap
    FROM session_v2 s LEFT JOIN messages m ON m.session_id=s.id ${root}`).get().gap;
}

export function openCodeReader(db) {
  const modern = columns(db,'session_message');
  const legacy = columns(db,'message');
  const kind = modern.size ? modern : legacy;
  if (!['id','session_id','data'].every(column => kind.has(column)) || (modern.size && !modern.has('type'))) throw new Error('unsupported_schema');
  const table = modern.size ? 'session_message' : 'message';
  const type = modern.size ? 'type' : "json_extract(data,'$.role')";
  const time = kind.has('time_created') ? 'time_created' : 'NULL';
  const seq = modern.has('seq') ? 'seq' : 'NULL';
  const owners = inspectSessions(db,modern.size > 0,modern.has('seq'));
  const skipped = db.prepare(`SELECT
    sum(CASE WHEN NOT json_valid(data) THEN 1 ELSE 0 END) AS invalid,
    sum(CASE WHEN json_valid(data) THEN CASE WHEN ${type} IN ('assistant','compaction')
      AND json_type(data,'$.tokens') IS NOT 'object' THEN 1 ELSE 0 END ELSE 0 END) AS missing,
    sum(CASE WHEN json_valid(data) THEN CASE WHEN coalesce(${type},'') NOT IN ('assistant','compaction')
      THEN 1 ELSE 0 END ELSE 0 END) AS other FROM ${table}`);
  const select = db.prepare(`SELECT rowid AS locator,id,session_id,${seq} AS seq,${type} AS kind,
    ${time} AS created, json_extract(data,'$.time.created') AS start,
    json_extract(data,'$.time.completed') AS finish, json_extract(data,'$.time.firstToken') AS first_token,
    json_extract(data,'$.time.streamed') AS streamed, json_extract(data,'$.status') AS status,
    json_extract(data,'$.model.id') AS model_id, json_extract(data,'$.model.modelID') AS model_nested,
    json_extract(data,'$.modelID') AS model, json_extract(data,'$.model.providerID') AS provider_nested,
    json_extract(data,'$.providerID') AS provider, json_extract(data,'$.error.name') AS error_name,
    json_type(data,'$.error') AS has_error, json_extract(data,'$.serviceTier') AS tier,
    json_extract(data,'$.reasoningEffort') AS effort, data -> '$.cost' AS cost,
    json_object('input',json_extract(data,'$.tokens.input'),'output',json_extract(data,'$.tokens.output'),
      'reasoning',json_extract(data,'$.tokens.reasoning'),'total',json_extract(data,'$.tokens.total'),
      'cache',json_object('read',json_extract(data,'$.tokens.cache.read'),'write',json_extract(data,'$.tokens.cache.write'))) AS tokens
    FROM ${table}
    WHERE rowid > ? AND json_valid(data) AND json_type(data,'$.tokens')='object' AND ${type} IN ('assistant','compaction')
    ORDER BY rowid LIMIT ?`);
  return {
    schema:modern.size ? 'opencode-sqlite-v2' : 'opencode-sqlite-v1',
    skips(write) {
      const {invalid,missing,other}=skipped.get();
      write.skip?.('invalid_message_json',invalid);
      write.skip?.('missing_message_usage',missing);
      write.skip?.('non_assistant_message',other);
      if (modern.size) write.skip?.('session_usage_gap_tokens',sessionGap(db));
    },
    page(after,size,write) {
      const page = select.all(after,size);
      for (const row of page) {
        if (!row.tokens) continue;
        write.parsed?.();
        const owner = owners.get(row.session_id);
        if (owner?.unresolved) {
          write.issue('opencode_unresolved_fork_boundary',row.locator);
          continue;
        }
        if (owner?.cutoff != null && row.seq != null && row.seq <= owner.cutoff) {
          write.skip?.('inherited_message'); continue;
        }
        const tokens = parse(row.tokens);
        const cost = row.cost == null || row.cost==='null' ? null : row.cost.replace(/^"|"$/g,'');
        const record = makeRecord({
          id:row.id, sessionID:row.session_id, type:row.kind, status:row.status, tokens,
          modelID:row.model_id ?? row.model_nested ?? row.model, providerID:row.provider_nested ?? row.provider,
          serviceTier:row.tier, reasoningEffort:row.effort,
          error:row.has_error === 'object' ? {name:row.error_name} : null,
          time:{created:row.start ?? row.created,completed:row.finish,firstToken:row.first_token,streamed:row.streamed}, cost,
        },owner,this.schema,row.locator);
        if (record) write.row(record); else write.skip?.('empty_or_invalid_message_usage');
      }
      return page.length < size ? null : page.at(-1).locator;
    },
  };
}
