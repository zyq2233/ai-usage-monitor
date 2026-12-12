import { DatabaseSync } from 'node:sqlite';
import { candidates, discover } from './discovery.mjs';
import { fileStamp, lines } from './files.mjs';

const KEYS = ['id','timestamp','type','payload','info','total_token_usage','last_token_usage','response_id','token_usage',
  'thread_token_usage','model','model_provider','cli_version','forked_from_id','session_source','source','history_base',
  'forked_from_ordinal_exclusive','subagent_history_start_ordinal','version','seq','time','data','isSeeded',
  'delegationDepth','parentSessionId','inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens',
  'usage','stream','thread_id','service_tier','provider','metadata','input_tokens','cached_input_tokens','output_tokens',
  'reasoning_output_tokens','total_tokens','thread_settings','inherited','header',
  'turn_id','started_at','completed_at','duration_ms','time_to_first_token_ms'];
const TYPES = new Set(['session_meta','token_usage_record','event_msg','turn_context','response_item','token_count',
  'thread_settings_applied','task_started','task_complete','session','request/header','request/context','assistant/message',
  'assistant/attempt','compaction/summary','session/end-seed','turn.completed','thread.started','turn_aborted']);
const DB_COLUMNS = {
  message: ['id','session_id','time_created','time_updated','data'],
  session_message: ['id','session_id','type','seq','created','time_created','updated','time_updated','data'],
  session: ['id','project_id','parent_id','time_created','time_updated','directory','revert'],
  session_v2: ['id','project_id','parent_id','time_created','fork_session_id','fork_boundary'],
  gen_metadata: ['idx','data'], steps: ['idx','metadata'],
};

export function openSourceDb(path) {
  const db = new DatabaseSync(path,{readOnly:true,enableExtension:false});
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250');
    return db;
  } catch (error) { db.close(); throw error; }
}

export function columns(db, table) {
  return new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
}

export function probe(roots = candidates()) {
  const report = {};
  for (const [kind, paths] of Object.entries(roots)) {
    const result = { roots: paths.length, files: 0, sampled: 0, recognized: {}, schema: {}, errors: 0 };
    report[kind] = result;
    for (const root of paths) {
      try {
        const files = typeof root==='string' ? discover(kind,root) : discover(kind,root.path,root.direct);
        result.files += files.length;
        const dbKind = kind === 'opencode' || kind === 'antigravity';
        for (const entry of files.slice(0, kind === 'codex' ? 12 : 4)) {
          try {
            if (dbKind) {
              if (entry.variant === 'legacy') continue;
              const db = openSourceDb(entry.path ?? entry);
              try {
                for (const [table, allowed] of Object.entries(DB_COLUMNS)) {
                  if (kind === 'opencode' ? ['gen_metadata','steps'].includes(table) : !['gen_metadata','steps'].includes(table)) continue;
                  const fields = columns(db, table);
                  if (fields.size) result.schema[table] = allowed.filter(field => fields.has(field));
                }
              } finally { db.close(); }
            } else {
              let row = 0;
              for (const line of lines(entry,fileStamp(entry).size,0)) {
                if (++row > 4000) break;
                let value;
                try { value = JSON.parse(line.text); } catch { continue; }
                const type = value?.type === 'event_msg' ? value?.payload?.type : value?.type;
                if (!TYPES.has(type)) continue;
                const slot = result.recognized[type] ??= { rows: 0, fields: {} };
                slot.rows++;
                for (const [name, object] of [['top',value],['payload',value.payload],['info',value.payload?.info],
                  ['source',value.payload?.source],['usage',value.payload?.usage ?? value.data?.usage],['data',value.data]]) {
                  if (!object || typeof object !== 'object') continue;
                  for (const key of KEYS) if (Object.hasOwn(object,key)) {
                    const group = slot.fields[name] ??= {};
                    group[key] = object[key] === null ? 'null' : Array.isArray(object[key]) ? 'array' : typeof object[key];
                  }
                }
              }
            }
            result.sampled++;
          } catch { result.errors++; }
        }
      } catch { result.errors++; }
    }
  }
  return report;
}
