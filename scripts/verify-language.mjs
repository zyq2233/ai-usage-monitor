import { _electron } from 'playwright';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { buildDemo } from './demo.mjs';

const packaged=process.argv[2] && resolve(process.argv[2]);
const output=resolve(process.argv[3]??'.local/language-qa');
mkdirSync(output,{recursive:true});
const data=mkdtempSync(join(output,'profile-'));
await buildDemo(data);
const result={packaged:Boolean(packaged),englishPages:[],switchToEnglish:false,rememberedAfterRestart:false,switchToChinese:false};
const executablePath=packaged??resolve('node_modules','electron','dist','electron.exe');
const launch=()=>_electron.launch({
  executablePath,cwd:dirname(executablePath),chromiumSandbox:true,
  args:[...(packaged?[]:[resolve('.')]),'--test-data','--data-root='+data,'--width=1440','--height=960'],
  timeout:30000,
});
const nav=(page,language)=>page.getByRole('navigation',{name:language==='en'?'Page navigation':'页面导航'});
const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const themed=(page,scheme,accent)=>page.waitForFunction(({scheme,accent})=>
  document.documentElement.dataset.scheme===scheme && document.documentElement.dataset.accent===accent,{scheme,accent});
let app=await launch();
try {
  let page=await app.firstWindow();
  await nav(page,'zh').getByRole('button',{name:'设置',exact:true}).click();
  await page.getByRole('button',{name:'显示与隐私',exact:true}).click();
  await themed(page,'dark','orange');
  const network=page.getByRole('checkbox',{name:'允许查询公开价格与汇率'});
  assert.ok(await network.isChecked());
  await network.click();
  await page.waitForFunction(async()=>!(await window.usage.invoke('config')).preferences.allowNetwork);
  await page.waitForFunction(()=>!document.querySelector('main input[type=checkbox]').checked);
  assert.equal(await network.isChecked(),false);
  for (const command of ['officialPriceCheck','exchangeRefresh']) {
    const denied=await page.evaluate(async command=>{
      try{await window.usage.invoke(command,{force:true});return false;}
      catch(error){return String(error.message).includes('network_disabled');}
    },command);
    assert.ok(denied,command+' must be blocked by the main process');
  }
  result.offlineEnforced=true;
  await page.getByRole('radio',{name:'紫色',exact:true}).click();
  await themed(page,'dark','violet');
  await page.getByRole('radio',{name:'浅色',exact:true}).click();
  await themed(page,'light','violet');
  await page.getByRole('radio',{name:'蓝色',exact:true}).click();
  await themed(page,'light','blue');
  await page.getByRole('radio',{name:'琥珀色',exact:true}).click();
  await themed(page,'light','amber');
  await page.getByRole('radio',{name:'青绿色',exact:true}).click();
  await themed(page,'light','teal');
  result.accents=['orange','violet','blue','amber','teal'];
  for (let round=0;round<3;round++) {
    await page.emulateMedia({colorScheme:'light'});
    await page.getByRole('radio',{name:'跟随系统',exact:true}).click();
    await page.emulateMedia({colorScheme:'dark'});
    await page.waitForFunction(()=>document.querySelector('input[name="appearance"][value="system"]').checked &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
    await themed(page,'dark','teal');
    await page.emulateMedia({colorScheme:'light'});
    await themed(page,'light','teal');
    await page.getByRole('radio',{name:'浅色',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('input[name="appearance"][value="light"]').checked);
  }
  result.systemAppearance=true;
  await page.emulateMedia({colorScheme:'dark'});
  await themed(page,'light','teal');
  await page.getByLabel('界面语言').selectOption('en-US');
  await page.getByLabel('Interface language').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
  assert.equal(await page.getByLabel('Interface language').inputValue(),'en-US');
  await page.getByRole('heading',{name:'Theme',exact:true}).waitFor();
  assert.equal(await page.getByRole('radio',{name:'Light',exact:true}).isChecked(),true);
  await themed(page,'light','teal');
  result.switchToEnglish=true;
  const pages=[
    ['Overview','Usage over time'],['Usage','Token usage over time'],['Models','Model usage ranking'],
    ['Cache','Cache reads and writes over time'],['Performance','Codex turn performance'],
    ['Projects and sessions','Sessions'],['Request log','Request and usage records'],
    ['Costs','Subscription payments'],['Model pricing','Model rates'],['Settings','Local data sources'],
  ];
  for (const [name,title] of pages) {
    await nav(page,'en').getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'),'en-US');
    if(name==='Costs') {
      await page.getByRole('button',{name:'Add payment',exact:true}).click();
      const form=page.getByRole('form',{name:'Add subscription payment'});
      await form.getByRole('combobox',{name:'Payment currency'}).fill('Japanese yen');
      await form.getByRole('option',{name:/JPY.*Japanese Yen/i}).waitFor();
      await form.getByRole('button',{name:'Cancel',exact:true}).click();
    }
    if(name==='Performance') await page.screenshot({path:join(output,'performance-en.png')});
    if(name==='Overview'){
      const canvas=page.locator('.chart canvas').first();
      await canvas.waitFor();
      const rendered=await canvas.evaluate(node=>{
        const style=getComputedStyle(document.documentElement);
        const accent=style.getPropertyValue('--accent-chart').trim();
        const color=accent.slice(1).match(/../g).map(s=>parseInt(s,16));
        const data=node.getContext('2d').getImageData(0,0,node.width,node.height).data;
        let hits=0;
        for(let i=0;i<data.length;i+=4) if(data[i+3]>160 && color.every((channel,n)=>Math.abs(data[i+n]-channel)<12))hits++;
        return {scheme:style.colorScheme,background:style.getPropertyValue('--bg').trim(),accent,hits};
      });
      assert.deepEqual([rendered.scheme,rendered.background,rendered.accent],['light','#f7f8fa','#108e7f']);
      assert.ok(rendered.hits>10);
      result.chartThemed=true;
      await page.screenshot({path:join(output,'light-teal-overview.png')});
    }
    result.englishPages.push(name);
  }
  const state=await page.evaluate(()=>window.usage.invoke('config'));
  assert.equal(state.version,version);
  assert.equal(state.preferences.language,'en-US');
  assert.ok(state.stats.records>0);
  await app.close();
  app=await launch();
  page=await app.firstWindow();
  await nav(page,'en').getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Display and privacy',exact:true}).click();
  assert.equal(await page.getByLabel('Interface language').inputValue(),'en-US');
  result.rememberedAfterRestart=true;
  await themed(page,'light','teal');
  assert.equal(await page.getByRole('radio',{name:'Teal',exact:true}).isChecked(),true);
  result.themeRememberedAfterRestart=true;
  await page.getByLabel('Interface language').selectOption('zh-CN');
  await page.getByLabel('界面语言').waitFor();
  assert.equal(await page.getByLabel('界面语言').inputValue(),'zh-CN');
  assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN');
  const final=await page.evaluate(()=>window.usage.invoke('config'));
  assert.equal(final.stats.records,state.stats.records);
  assert.equal(final.preferences.allowNetwork,false);
  result.switchToChinese=true;
} finally {
  await app.close();
  writeFileSync(join(output,'language-results.json'),JSON.stringify(result,null,2));
}
console.log(JSON.stringify(result,null,2));
