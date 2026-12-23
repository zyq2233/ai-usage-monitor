import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { alias, count, HARNESS, json, normalize, TOKEN_FIELDS } from './model.mjs';

export const SCHEMA_VERSION = 7;
const APPLICATION_ID = 0x41554d32;
export function defaultPath() {
  return join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'AI Usage Monitor', 'usage.sqlite');
}

const migrations = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sources (
      id TEXT PRIMARY KEY, harness TEXT NOT NULL, root TEXT NOT NULL, enabled INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', checked INTEGER, detail TEXT, automatic INTEGER NOT NULL
    );
    CREATE TABLE cursors (
      source TEXT NOT NULL, file TEXT NOT NULL, signature TEXT NOT NULL, offset INTEGER NOT NULL,
      state TEXT NOT NULL, finished INTEGER NOT NULL, PRIMARY KEY(source,file)
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, harness TEXT NOT NULL, parent TEXT, project TEXT, relation TEXT,
      start INTEGER, alias TEXT
    );
    CREATE TABLE projects (id TEXT PRIMARY KEY, alias TEXT NOT NULL);
    CREATE TABLE usage (
      id TEXT PRIMARY KEY, harness TEXT NOT NULL, source TEXT NOT NULL, file TEXT NOT NULL,
      session TEXT NOT NULL, project TEXT, at INTEGER, start INTEGER,
      time_basis TEXT NOT NULL, grain TEXT NOT NULL, status TEXT NOT NULL,
      provider TEXT, model TEXT, tier TEXT, effort TEXT, schema TEXT NOT NULL, version TEXT, basis TEXT NOT NULL,
      input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER, reasoning INTEGER,
      source_total INTEGER, total INTEGER, fields TEXT NOT NULL, duration INTEGER, ttft INTEGER,
      reported TEXT, currency TEXT, write_mode TEXT, loc INTEGER
    );
    CREATE INDEX usage_at ON usage(at,id);
    CREATE INDEX usage_session ON usage(session,at);
    CREATE INDEX usage_source ON usage(source,at);
    CREATE INDEX usage_model ON usage(provider,model,at);
    CREATE TABLE scans (
      id INTEGER PRIMARY KEY, started INTEGER NOT NULL, finished INTEGER, state TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE issues (
      source TEXT NOT NULL, file TEXT NOT NULL, loc INTEGER NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(source,file,loc,code)
    );
    CREATE TABLE rates (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT NOT NULL, kind TEXT NOT NULL,
      start INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX rates_match ON rates(kind,provider,model,start);
    CREATE TABLE payments (id TEXT PRIMARY KEY, start INTEGER NOT NULL, end INTEGER NOT NULL, currency TEXT NOT NULL, amount TEXT NOT NULL, label TEXT NOT NULL);`,
  `CREATE INDEX usage_harness ON usage(harness,at);
    CREATE INDEX usage_project ON usage(project,at);
    CREATE INDEX usage_status ON usage(status,at);`,
  `CREATE TABLE usage_identities (alias TEXT PRIMARY KEY, usage_id TEXT NOT NULL);
    CREATE INDEX usage_identities_record ON usage_identities(usage_id);`,
  'CREATE TABLE suppressed_usage (id TEXT PRIMARY KEY);',
  `CREATE INDEX usage_total_order ON usage(total DESC,id);
    CREATE INDEX usage_duration_order ON usage(duration DESC,id);
    CREATE INDEX usage_latest_order ON usage(at DESC,id);`,
  `ALTER TABLE usage ADD COLUMN generation_ms INTEGER;
    CREATE TABLE codex_turns (
      id TEXT PRIMARY KEY, source TEXT NOT NULL, session TEXT NOT NULL, project TEXT,
      at INTEGER, duration INTEGER, turn_ttft INTEGER, status TEXT NOT NULL,
      provider TEXT, model TEXT, tier TEXT, effort TEXT
    );
    CREATE INDEX codex_turns_at ON codex_turns(at);`,
  `ALTER TABLE codex_turns ADD COLUMN output_ms INTEGER;
    ALTER TABLE codex_turns ADD COLUMN output_tokens INTEGER;
    ALTER TABLE codex_turns ADD COLUMN tps_reason TEXT;`,
];

export function openStore(path = defaultPath(), { readOnly = false, allowOlder = false } = {}) {
  if (!readOnly) mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { readOnly, enableExtension: false });
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA trusted_schema=OFF');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const identity = db.prepare('PRAGMA application_id').get().application_id;
    if (identity !== APPLICATION_ID && (identity !== 0 || version !== 0 || db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get())) {
      throw new Error('invalid_database');
    }
    if (version > SCHEMA_VERSION || (readOnly && (version < 1 || (!allowOlder && version !== SCHEMA_VERSION)))) throw new Error('unsupported_database_version');
    if (!readOnly) {
      // Batched imports update several indexes. Keep hot pages available between
      // batches and checkpoint less often without changing commit durability.
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-16384; PRAGMA wal_autocheckpoint=4096');
      if (version < SCHEMA_VERSION) transaction(db, () => {
        const applied = db.prepare('PRAGMA user_version').get().user_version;
        for (let index = applied; index < SCHEMA_VERSION; index++) db.exec(migrations[index]);
        db.exec(`PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=${SCHEMA_VERSION}`);
        db.prepare('INSERT OR IGNORE INTO settings VALUES (?,?)').run('identitySalt', json(randomBytes(32).toString('hex')));
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function transaction(db, update) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = update();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function bigStatement(db,sql) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
}

export function* bigRows(db,sql,params) {
  const statement = bigStatement(db,sql);
  try { yield* statement.iterate(...params); }
  finally {
    // Keep the statement alive while its Node 22 iterator is active.
    statement.setReadBigInts(false);
  }
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}

export function putSetting(db, key, value) {
  db.prepare('INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, json(value));
}

export function sourceList(db, withRoots = false) {
  return db.prepare(`SELECT id,harness,enabled,status,checked,detail,automatic${withRoots ? ',root' : ''} FROM sources ORDER BY harness,id`).all()
    .map(row => ({ ...row, detail: row.detail ? JSON.parse(row.detail) : null }));
}

export function upsertSource(db, harness, root, automatic = false) {
  if (!Object.hasOwn(HARNESS, harness)) throw new Error('invalid_harness');
  const path = process.platform === 'win32' ? root.toLowerCase() : root;
  const id = alias(getSetting(db, 'identitySalt'), `source:${harness}`, path);
  db.prepare(`INSERT INTO sources(id,harness,root,enabled,automatic) VALUES (?,?,?,1,?)
    ON CONFLICT(id) DO UPDATE SET automatic=0 WHERE excluded.automatic=0 AND sources.automatic=1`)
    .run(id, harness, root, Number(automatic));
  return id;
}

const SESSIONS = `INSERT INTO sessions(id,harness,parent,project,relation,start) VALUES (?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET parent=coalesce(excluded.parent,parent), project=coalesce(excluded.project,project),
  relation=coalesce(excluded.relation,relation), start=coalesce(min(start,excluded.start),start,excluded.start)`;
const USAGE = `INSERT INTO usage(id,harness,source,file,session,project,at,start,time_basis,grain,status,
  provider,model,tier,effort,schema,version,basis,input,output,cache_read,cache_write,reasoning,source_total,total,
  fields,duration,ttft,reported,currency,write_mode,loc,generation_ms) VALUES (${Array(33).fill('?').join(',')})
  ON CONFLICT(id) DO UPDATE SET grain=excluded.grain,status=excluded.status,basis=excluded.basis,
    at=excluded.at,start=excluded.start,time_basis=excluded.time_basis,loc=excluded.loc,fields=excluded.fields,
    cache_read=excluded.cache_read,cache_write=excluded.cache_write,reasoning=excluded.reasoning,source_total=excluded.source_total,
    provider=coalesce(excluded.provider,usage.provider),model=coalesce(excluded.model,usage.model),
    tier=coalesce(excluded.tier,usage.tier),effort=coalesce(excluded.effort,usage.effort),
    write_mode=coalesce(excluded.write_mode,usage.write_mode),duration=coalesce(excluded.duration,usage.duration),
    ttft=coalesce(excluded.ttft,usage.ttft),generation_ms=coalesce(excluded.generation_ms,usage.generation_ms)
  WHERE usage.grain='session_delta' AND usage.basis='cumulative_advance' AND excluded.grain='request' AND usage.total IS excluded.total
    AND usage.input IS excluded.input AND usage.output IS excluded.output`;

export function createWriter(db, source, file) {
  const salt = getSetting(db, 'identitySalt');
  const insert = db.prepare(USAGE);
  const insertSession = db.prepare(SESSIONS);
  const createProject = db.prepare('INSERT OR IGNORE INTO projects VALUES (?,?)');
  const issue = db.prepare('INSERT OR IGNORE INTO issues VALUES (?,?,?,?,?)');
  const lookupIdentity = db.prepare('SELECT usage_id FROM usage_identities WHERE alias=?');
  const saveIdentity = db.prepare('INSERT OR IGNORE INTO usage_identities VALUES (?,?)');
  const findUsage = bigStatement(db,'SELECT total,input,output,status,source,file,provider,model FROM usage WHERE id=?');
  // OpenCode can commit an unfinished assistant message, then settle it in place.
  const snapshot = source.harness==='codex' && db.prepare(`SELECT id FROM usage WHERE session=? AND at=? AND source=? AND file=?
    AND loc=? AND start IS ? AND input IS ? AND output IS ? AND cache_read IS ? AND cache_write IS ? AND reasoning IS ?
    AND source_total IS ? AND basis='cumulative_advance' LIMIT 2`);
  const settle = openCodeSettlement(db,source.harness);
  const metadata = db.prepare(`UPDATE usage SET model=coalesce(?,model),provider=coalesce(?,provider) WHERE id=?`);
  const enrich = ['antigravity','opencode','dsh'].includes(source.harness) && db.prepare(`UPDATE usage
    SET at=?,start=coalesce(?,start),time_basis=?,grain=?,basis=coalesce(?,basis),
        duration=coalesce(?,duration),ttft=coalesce(?,ttft),generation_ms=coalesce(?,generation_ms)
    WHERE id=? AND (at IS NULL OR duration IS NULL AND ? IS NOT NULL OR ttft IS NULL AND ? IS NOT NULL
      OR generation_ms IS NULL AND ? IS NOT NULL OR grain='turn' AND ?='request')`);
  const suppressed = db.prepare('SELECT 1 FROM suppressed_usage WHERE id=?');
  const harness = source.harness;
  const sessionAlias = (id) => alias(salt, `session:${harness}`, id);
  return {
    issue(code, loc = -1) { issue.run(source.id, file, loc, code, Date.now()); },
    row(raw) {
      const row = normalize(raw);
      const canonical = alias(salt, `usage:${harness}`, row.key);
      let id = canonical;
      const session = sessionAlias(row.session);
      const project = alias(salt, `project:${harness}`, row.project);
      if (!id || !session) return false;
      const identities = (row.identities ?? []).map(value => alias(salt,`usage:${harness}`,value));
      if (row.replaces) {
        const previous = alias(salt,`usage:${harness}`,row.replaces);
        identities.push(previous);
        if (previous && (findUsage.get(previous) || suppressed.get(previous))) id=previous;
        identities.push(canonical);
      }
      const linked = new Set(identities.map(value => lookupIdentity.get(value)?.usage_id).filter(Boolean));
      if (snapshot && row.grain==='session_delta' && row.at!=null && row.loc!=null && !linked.size && !findUsage.get(id)) {
        const t=row.tokens;
        const found=snapshot.all(session,row.at,source.id,file,row.loc,row.start??null,t.input,t.output,t.cacheRead,t.cacheWrite,t.reasoning,t.sourceTotal);
        if(found.length>1) { issue.run(source.id,file,row.loc,'ambiguous_identity_bridge',Date.now());return false; }
        if(found.length) linked.add(found[0].id);
      }
      if (linked.size > 1) {
        issue.run(source.id,file,row.loc ?? -1,'ambiguous_identity_bridge',Date.now());
        return false;
      }
      if (linked.size === 1) {
        id = linked.values().next().value;
        if(harness==='codex' && id!==canonical) identities.push(canonical);
      }
      if (suppressed.get(id) || (id!==canonical && suppressed.get(canonical)) || identities.some(identity => suppressed.get(identity))) return false;
      insertSession.run(session, harness, sessionAlias(row.parent), project, row.relation ?? null, row.sessionStart ?? null);
      if (project) createProject.run(project, '项目 ' + project.slice(0, 8));
      if (row.total != null && row.tokens.sourceTotal != null && row.total !== row.tokens.sourceTotal) {
        issue.run(source.id, file, row.loc ?? -1, 'source_total_differs', Date.now());
      }
      if(row.partial) issue.run(source.id,file,row.loc??-1,'partial_message_usage',Date.now());
      const prior = findUsage.get(id);
      if (settle && prior && prior.source===source.id && prior.file===file &&
          ((prior.status==='unknown' && row.status!=='unknown') ||
           (prior.total==null && (row.status===prior.status||prior.status==='unknown'))) && row.total!=null) {
        settle.run(row.status,row.duration,row.tokens.input,row.tokens.output,row.tokens.cacheRead,row.tokens.cacheWrite,
          row.tokens.reasoning,row.tokens.sourceTotal,row.total,json(row.fields),row.reportedAmount,row.currency,
          row.grain,row.basis,row.ttft??null,row.generationMs??null,row.model,row.provider,row.tier,row.effort,row.at??null,row.start??null,id);
        return 'updated';
      }
      const conflict = prior && ['total','input','output'].some(field => {
        const current = field === 'total' ? row.total : row.tokens[field];
        return prior[field] != null && current != null && prior[field] !== current;
      });
      if (conflict) issue.run(source.id,file,row.loc ?? -1,'identity_usage_conflict',Date.now());
      let metadataChanged=false;
      if(prior && !conflict && row.total!=null && row.total===prior.total &&
        ((harness==='antigravity' && identities.length && row.status!=='failed') ||
         (harness==='opencode' && prior.source===source.id && prior.file===file))) {
        const better=(old,value)=>value && (!old || (/^(model|provider)-code:/.test(old) && !/^(model|provider)-code:/.test(value)));
        const model=better(prior.model,row.model)?row.model:null;
        const provider=better(prior.provider,row.provider)?row.provider:null;
        if(model||provider) metadataChanged=metadata.run(model,provider,id).changes>0;
      }
      // A mirrored step may arrive later or in a copied conversation.
      // Keep counters and provenance while completing the timing.
      if (prior && enrich && !conflict && row.at!=null && row.total!=null && row.total===prior.total &&
          (harness==='antigravity' ? row.basis==='steps' && identities.length && row.status!=='failed' :
            prior.source===source.id && prior.file===file && row.duration!=null)) {
        const timing=[row.duration??null,row.ttft??null,row.generationMs??null];
        const changed=enrich.run(row.at,row.start??null,row.timeBasis??'source_timestamp',row.grain,
          harness==='antigravity' ? null : row.basis,...timing,id,...timing,row.grain);
        if (changed.changes) {
          for (const identity of identities) saveIdentity.run(identity,id);
          return 'updated';
        }
      }
      const inserted = insert.run(id, harness, source.id, file, session, project, row.at ?? null, row.start ?? null,
        row.timeBasis ?? (row.at == null ? 'unknown' : 'source_timestamp'), row.grain, row.status ?? 'unknown',
        row.provider, row.model, row.tier, row.effort, row.schema, row.version ?? null, row.basis,
        ...TOKEN_FIELDS.map(field => row.tokens[field]), row.total, json(row.fields), row.duration ?? null, row.ttft ?? null,
        row.reportedAmount, row.currency, row.writeMode ?? null, row.loc ?? null,row.generationMs??null).changes > 0;
      for (const identity of identities) saveIdentity.run(identity,id);
      return metadataChanged || (inserted && prior) ? 'updated' : inserted;
    },
  };
}

function openCodeSettlement(db,harness) {
  if (harness!=='opencode') return null;
  return db.prepare(`UPDATE usage SET status=?,duration=?,input=?,output=?,cache_read=?,cache_write=?,reasoning=?,
    source_total=?,total=?,fields=?,reported=coalesce(?,reported),currency=coalesce(?,currency),
    grain=?,basis=?,ttft=coalesce(?,ttft),generation_ms=coalesce(?,generation_ms),
    model=coalesce(?,model),provider=coalesce(?,provider),tier=coalesce(?,tier),effort=coalesce(?,effort),
    at=coalesce(?,at),start=coalesce(?,start) WHERE id=?`);
}

export function createCodexTurnWriter(db, source) {
  const salt = getSetting(db,'identitySalt');
  const insert = db.prepare(`INSERT INTO codex_turns VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET duration=coalesce(codex_turns.duration,excluded.duration),
      turn_ttft=coalesce(codex_turns.turn_ttft,excluded.turn_ttft),
      output_ms=coalesce(codex_turns.output_ms,excluded.output_ms),
      output_tokens=coalesce(codex_turns.output_tokens,excluded.output_tokens),
      tps_reason=CASE WHEN codex_turns.output_ms IS NOT NULL OR excluded.output_ms IS NOT NULL THEN NULL
        ELSE coalesce(codex_turns.tps_reason,excluded.tps_reason) END
    WHERE (codex_turns.duration IS NULL AND excluded.duration IS NOT NULL)
       OR (codex_turns.turn_ttft IS NULL AND excluded.turn_ttft IS NOT NULL)
       OR (codex_turns.output_ms IS NULL AND (excluded.output_ms IS NOT NULL OR
         (codex_turns.tps_reason IS NULL AND excluded.tps_reason IS NOT NULL)))`);
  return row => insert.run(alias(salt,'codex-turn',row.turnId),source.id,alias(salt,'session:codex',row.session),
    alias(salt,'project:codex',row.project),row.at??null,row.duration,row.turnTTFT,row.status,
    row.provider??null,row.model??null,row.tier??null,row.effort??null,row.outputMs??null,row.outputTokens??null,row.tpsReason??null).changes;
}

export function dbStats(db, path) {
  const span = db.prepare("SELECT min(at) AS first,max(at) AS last,count(*) AS records FROM usage WHERE basis NOT IN ('covered_initial_baseline','covered_snapshot','inherited_seed')").get();
  const end = db.prepare('SELECT started,finished,state,detail FROM scans ORDER BY id DESC LIMIT 1').get();
  return { ...span, bytes: statSync(path).size, scan: end ? { ...end, detail: JSON.parse(end.detail) } : null };
}

export function backupStore(db, path) {
  if (existsSync(path)) throw new Error('destination_exists');
  db.prepare('VACUUM INTO ?').run(path);
}

export function checkBackup(path) {
  if (!existsSync(path)) throw new Error('backup_not_found');
  const db = openStore(path, { readOnly: true, allowOlder:true });
  try {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || !getSetting(db, 'identitySalt')) {
      throw new Error('invalid_backup');
    }
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally { db.close(); }
}

export function readCursor(db, source, file) {
  const row = db.prepare('SELECT signature,offset,state,finished FROM cursors WHERE source=? AND file=?').get(source,file);
  return row ? { ...row, state: JSON.parse(row.state) } : null;
}

export function saveCursor(db, source, file, signature, offset, state, finished = false) {
  if (count(offset) == null) throw new Error('invalid_offset');
  db.prepare(`INSERT INTO cursors VALUES (?,?,?,?,?,?) ON CONFLICT(source,file)
    DO UPDATE SET signature=excluded.signature,offset=excluded.offset,state=excluded.state,finished=excluded.finished`)
    .run(source,file,signature,offset,json(state),Number(finished));
}
