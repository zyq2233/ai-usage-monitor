import { createService } from './service.mjs';
import { defaultPath } from './storage.mjs';
import { json } from './model.mjs';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const text = (value) => process.stdout.write(json(value,2)+'\n');
const options = {
  db:{type:'string'}, harness:{type:'string'}, root:{type:'string'}, range:{type:'string'},
  zone:{type:'string'}, from:{type:'string'}, to:{type:'string'}, view:{type:'string'}, grain:{type:'string'},
  out:{type:'string'}, format:{type:'string'}, 'no-auto':{type:'boolean'}, test:{type:'boolean'},
};
const prog = `usage probe|scan|status|summary|records|export|backup|reparse|backfill-timings
  [--db PATH] [--harness NAME] [--root PATH] [--no-auto] [--test]
  [--range all|today|yesterday|week|month|7|30|90|custom] [--zone IANA]
  [--from YYYY-MM-DD --to YYYY-MM-DD] [--view VIEW] [--grain GRAIN]
  [--out FILE] [--format json|csv]`;

export async function cli(argv = process.argv.slice(2)) {
  if (!argv.length || argv.includes('--help')) { process.stdout.write(prog+'\n'); return 0; }
  let service;
  try {
    const {values:v,positionals:[command]} = parseArgs({args:argv,options,allowPositionals:true});
    if (v.test && !v.db) throw new Error('test_database_required');
    const filter = {harness:v.harness,preset:v.range ?? (v.from||v.to?'custom':'all'), zone:v.zone,from:v.from,to:v.to,view:v.view,grain:v.grain};
    if (command === 'probe' && !v.db) {
      const { probe } = await import('./probe.mjs');
      text(probe());
      return 0;
    }
    service = createService(resolve(v.db ?? defaultPath()),{test:v.test});
    const invoke = (name,input,context) => service.invoke(name,input,context);
    if (command === 'scan') {
      if (v.root) await invoke('source',{harness:v.harness,root:v.root});
      let stopped = false;
      const cancel = () => { stopped = true; };
      process.once('SIGINT',cancel);
      try { text(await invoke('scan',{auto:!v['no-auto'],only:v.harness},{cancelled:()=>stopped})); }
      finally { process.removeListener('SIGINT',cancel); }
    } else if (command === 'probe') text(await invoke('diagnostic'));
    else if (command === 'status') {
      const data = await invoke('config');
      text({version:data.version,stats:data.stats,sources:data.sources.map(({root,...safe})=>safe)});
    } else if (command === 'summary') text(await invoke('dashboard',filter));
    else if (command === 'records') text(await invoke('records',filter));
    else if (command === 'export' && v.out) text(await invoke('export',{filter,path:resolve(v.out),format:v.format ?? 'json'}));
    else if (command === 'backup' && v.out) text(await invoke('backup',{path:resolve(v.out)}));
    else if (command === 'reparse') text(await invoke('reparse',{harness:v.harness}));
    else if (command === 'backfill-timings') {
      if (v.root) await invoke('source',{harness:'codex',root:v.root});
      text(await invoke('timingBackfill',{auto:!v['no-auto']}));
    }
    else throw new Error('invalid_command');
    return 0;
  } catch (error) {
    process.stderr.write((/^[a-z][a-z_]{1,60}$/.test(error?.message ?? '') ? error.message : 'operation_failed')+'\n');
    return 1;
  } finally { service?.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await cli();
