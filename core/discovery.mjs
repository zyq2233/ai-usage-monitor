import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { compressed, fileExists, fileKey, plainName, walk } from './files.mjs';

const split = (value) => value?.split(',').map(part => part.trim()).filter(Boolean) ?? [];
export function candidates(env = process.env, home = homedir()) {
  const codex = split(env.CODEX_HOME);
  const dsh = split(env.DSH_HOME);
  const antigravity = split(env.ANTIGRAVITY_DATA_DIR);
  return {
    codex: codex.length ? codex : [join(home, '.codex')],
    opencode: [
      ...split(env.OPENCODE_DB).filter(value => isAbsolute(value) && /\.(?:db|sqlite|sqlite3)$/i.test(value)),
      ...(env.OPENCODE_DATA_DIR == null ? [
        join(env.XDG_DATA_HOME || join(home, '.local','share'), 'opencode'),
      ] : split(env.OPENCODE_DATA_DIR)),
    ],
    antigravity: antigravity.length ? antigravity : [
      ...['antigravity','antigravity-cli','antigravity-ide','antigravity-backup','antigravity-acp'].map(name => join(home,'.gemini',name)),
      join(home,'.config','antigravity'),
    ],
    dsh: dsh.length ? dsh : [join(home,'.dsh')],
  };
}

export function canonicalRoot(path) {
  const full = resolve(path);
  try { return realpathSync(full); }
  catch (error) { if (['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)) return full; throw error; }
}

const jsonl = name => /\.jsonl(?:\.(?:zstd?))?$/i.test(name);
const byRepresentation = (paths, key) => {
  const map = new Map();
  for (const path of paths) {
    const k = key(path);
    if (!map.has(k) || (compressed(map.get(k)) && !compressed(path))) map.set(k,path);
  }
  return [...map.values()];
};

export function discover(harness, root, directSelection = false) {
  if (harness === 'codex') {
    const sessions = join(root, 'sessions');
    const archives = join(root, 'archived_sessions');
    const active = byRepresentation(walk(sessions, jsonl, 5), path => fileKey(sessions,path));
    const archived = byRepresentation(walk(archives, jsonl, 4), path => fileKey(archives,path));
    if (active.length || archived.length) {
      const keys = new Set(active.map(path => fileKey(sessions,path).split('/').at(-1)));
      return [...active, ...archived.filter(path => !keys.has(fileKey(archives,path).split('/').at(-1)))];
    }
    // A default CODEX_HOME may also contain unrelated JSONL, including history.
    // Loose exec streams belong only to a directory the user picked explicitly.
    return directSelection ? byRepresentation(walk(root,jsonl,0), plainName) : [];
  }
  if (harness === 'opencode') {
    if (/\.(db|sqlite|sqlite3)$/i.test(root) && fileExists(root)) return [{ path: root, variant: 'db' }];
    const path = join(root, 'opencode.db');
    const db = fileExists(path) ? [{path,variant:'db'}] : [];
    const legacy = walk(join(root,'storage','message'), name => /\.json$/i.test(name), 1)
      .map(path => ({path,variant:'legacy'}));
    return [...db,...legacy];
  }
  if (harness === 'antigravity') {
    const child = join(root, 'conversations');
    const configured = split(process.env.ANTIGRAVITY_DATA_DIR).some(path=>canonicalRoot(path)===canonicalRoot(root));
    const direct = /[\\/]conversations[\\/]?$/i.test(root) || ((directSelection || configured) && !rootPresent(child));
    return walk(direct ? root : child, name => /\.db$/i.test(name), 5);
  }
  const base = /[\\/]sessions[\\/]?$/i.test(root) ? root : join(root,'sessions');
  const files = walk(base, name => /^session(?:\.v\d+)?\.jsonl(?:\.zstd?)?$/i.test(name), 2);
  const map = new Map();
  const generation = path => Number(/\.v(\d+)\.jsonl/i.exec(path)?.[1] ?? 1);
  for (const path of files) {
    const key = dirname(path);
    const previous = map.get(key);
    if (!previous || generation(path) > generation(previous) ||
        (generation(path) === generation(previous) && compressed(previous) && !compressed(path))) map.set(key,path);
  }
  return [...map.values()];
}

export function rootPresent(path) {
  try { const info = statSync(path); return info.isDirectory() || info.isFile(); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}
