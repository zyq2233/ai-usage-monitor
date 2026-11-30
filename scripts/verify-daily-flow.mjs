import { _electron } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const arg=name=>process.argv.find(value=>value.startsWith(name+'='))?.slice(name.length+1);
const exe=arg('--packaged');
if(!exe)throw new Error('Supply the extracted Windows executable with --packaged.');
const executablePath=resolve(exe);
const output=resolve(arg('--output')??'.local/daily-flow');
mkdirSync(output,{recursive:true});
const profile=mkdtempSync(join(output,'native-profile-'));
const app=await _electron.launch({executablePath,args:['--data-root='+profile],cwd:dirname(executablePath),chromiumSandbox:true,timeout:35000});
try {
  const page=await app.firstWindow();
  await page.getByRole('button',{name:'今日',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'今日',exact:true}).getAttribute('aria-pressed'),'true');
  const deadline=Date.now()+150000;
  for (;;) {
    const finished=await page.evaluate(async()=>{
      const {stats,test}=await window.usage.invoke('config');
      return !test && stats.scan?.finished>0 && stats.records>0;
    });
    if(finished)break;
    if(Date.now()>deadline)throw new Error('Startup scan did not finish with readable data.');
    await delay(1000);
  }
  await page.getByRole('heading',{name:'用量趋势',exact:true}).waitFor();
  await page.getByRole('navigation',{name:'页面导航'}).getByRole('button',{name:'项目与会话',exact:true}).click();
  const panel=page.locator('section.panel').filter({has:page.getByRole('heading',{name:'会话列表',exact:true})});
  await panel.locator('tbody tr').first().waitFor({timeout:20000});
  const snapshot=await page.evaluate(async()=>{
    const config=await window.usage.invoke('config');
    const prefs=config.preferences;
    const filter={preset:'today',zone:prefs.zone,weekStart:prefs.weekStart,granularity:'hour',view:'overview'};
    const result=await window.usage.invoke('dashboard',filter);
    const list=await window.usage.invoke('sessionList',filter);
    return {
      nativeNormalProfile:!config.test, startupScanFinished:Boolean(config.stats.scan?.finished),
      imported:config.stats.records,todayRows:result.summary.records,todaySessions:list.total,
      sources:config.sources.map(row=>({harness:row.harness,status:row.status,recognized:row.detail?.files??0,records:row.detail?.records??0})),
    };
  });
  assert.ok(snapshot.todayRows>0&&snapshot.todaySessions>0);
  await panel.locator('tbody tr').first().click();
  await page.getByRole('button',{name:'在日志中查看'}).waitFor();
  await page.getByRole('button',{name:'在日志中查看'}).click();
  await page.getByRole('heading',{name:'请求与用量记录'}).waitFor();
  snapshot.sessionDrilldown=true;
  writeFileSync(join(output,'daily-flow-results.json'),JSON.stringify(snapshot,null,2));
  console.log(JSON.stringify(snapshot,null,2));
} finally { await app.close(); }
