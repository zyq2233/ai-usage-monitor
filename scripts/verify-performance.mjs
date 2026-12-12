import { _electron } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { generateBenchmark } from './benchmark.mjs';
import { openStore, putSetting } from '../core/storage.mjs';
import { configureSource } from '../core/scanner.mjs';

const packaged=process.argv.find(arg=>arg.startsWith('--packaged='))?.slice(11);
const output=resolve('.local/benchmark');
mkdirSync(output,{recursive:true});
const root=mkdtempSync(join(output,'native-'));
const dbPath=join(root,'usage.sqlite');
const {source}=generateBenchmark(root);
const db=openStore(dbPath);
try {
  putSetting(db,'preferences',{startup:false,refresh:0,zone:'Asia/Shanghai',weekStart:1,tokenUnit:'full'});
  configureSource(db,'codex',source);
} finally { db.close(); }
const executablePath=packaged?resolve(packaged):resolve('node_modules/electron/dist/electron.exe');
const args=[...(packaged?[]:[resolve('.')]),'--test-data','--data-root='+root];
const app=await _electron.launch({executablePath,args,cwd:packaged?dirname(executablePath):resolve('.'),chromiumSandbox:true,timeout:35000});
try {
  const window=await app.firstWindow();
  const navigate=name=>window.getByRole('navigation',{name:'页面导航'}).getByRole('button',{name,exact:true}).click();
  await window.getByRole('heading',{name:'还没有用量记录',exact:true}).waitFor();
  await navigate('设置');
  await window.getByRole('button',{name:'立即扫描'}).click();
  await window.getByRole('button',{name:'取消扫描'}).waitFor();
  const navStart=performance.now();
  await navigate('总览');
  await window.locator('main.page-overview[aria-busy=false] .source-panel').waitFor();
  const whileScanning=Math.round(performance.now()-navStart);
  await navigate('设置');
  await window.getByRole('button',{name:'取消扫描'}).waitFor();
  const start=performance.now();
  await window.getByRole('button',{name:'取消扫描'}).click();
  await window.getByRole('button',{name:'继续扫描'}).waitFor({timeout:2000});
  const cancel=Math.round(performance.now()-start);
  const {stats}=await window.evaluate(()=>window.usage.invoke('config'));
  assert.equal(stats.scan.state,'cancelled');
  assert.ok(stats.records>0&&stats.records<100000);
  assert.ok(cancel<2000);
  await window.setViewportSize({width:990,height:678});
  await navigate('请求日志');
  await window.getByRole('heading',{name:'请求与用量记录',exact:true}).waitFor();
  assert.equal(await window.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  assert.equal(await window.getByRole('combobox',{name:'时间粒度'}).isVisible(),true);
  const result={packaged:Boolean(packaged),fixtureRows:100000,navigationDuringImportMs:whileScanning,
    cancelVisibleMs:cancel,rowsCommittedBeforeCancel:stats.records,checkedViewport:[990,678]};
  writeFileSync(join(output,'native-performance-results.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
} finally { await app.close(); }
