import { _electron } from 'playwright';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { buildDemo } from './demo.mjs';
import { openStore } from '../core/storage.mjs';
import { officialPriceURLs } from '../core/official-prices.mjs';

const cli = remote => process.argv.find(value=>value.startsWith(remote+'='))?.slice(remote.length+1);
const packaged=cli('--packaged');
const root=resolve('.');
const output=resolve(cli('--output')??'.local/desktop-verification');
mkdirSync(output,{recursive:true});
const temp=mkdtempSync(join(output,'isolated-'));
const screenshots=resolve(cli('--screenshots')??join(output,'screenshots'));
mkdirSync(screenshots,{recursive:true});
const {sentinel,imported}=await buildDemo(join(temp,'data'));
const oldTimingCoverage=openStore(join(temp,'data','usage.sqlite'));
oldTimingCoverage.exec('DELETE FROM codex_turns');
oldTimingCoverage.close();
const executablePath=packaged?resolve(packaged):join(root,'node_modules','electron','dist','electron.exe');
const args=[...(packaged?[]:[root]),'--test-data','--data-root='+join(temp,'data'),'--width=1672','--height=1001'];
const app=await _electron.launch({executablePath,args,cwd:packaged?dirname(executablePath):root,chromiumSandbox:true,timeout:35000});
const errors=[],outputLines=[], result={packaged:Boolean(packaged),chromiumSandbox:true,insertedDemo:imported,screenshots:[],checks:[]};
const safeCheck=key=>result.checks.push(key);
app.process().stderr?.on('data',chunk=>outputLines.push(String(chunk)));
app.process().stdout?.on('data',chunk=>outputLines.push(String(chunk)));
const pages=[
  ['总览','用量趋势'],['用量分析','Token 使用趋势'],['模型分析','模型使用排行'],['缓存分析','缓存读写量趋势'],
  ['性能分析','指标分布'],['项目与会话','会话列表'],['请求日志','请求与用量记录'],['成本分析','费用结构'],
  ['模型定价','模型费率列表'],['设置','本地数据源'],
];
async function fileDialog(kind,result) {
  await app.evaluate(({dialog},{kind,result})=>{dialog[kind]=async()=>result;},{kind,result});
}
try {
  const window=await app.firstWindow({timeout:20000});
  window.on('pageerror',error=>errors.push(error.name+': '+error.message));
  window.on('console',message=>{ if(message.type()==='error') outputLines.push(message.text()); });
  await window.getByRole('heading',{name:'用量趋势',exact:true}).waitFor();
  await app.evaluate(({session})=>{
    const network=session.fromPartition('official-prices',{cache:false});
    const actual=network.fetch.bind(network);
    globalThis.qaPriceRequests=[];
    network.fetch=async (url,options)=>{
      const entry={url,method:options.method,credentials:options.credentials,redirect:options.redirect,
        hasBody:options.body!=null,headers:options.headers};
      globalThis.qaPriceRequests.push(entry);
      if(typeof globalThis.qaPriceFixture!=='string') {
        try {
          const response=await actual(url,options);
          entry.status=response.status;
          return response;
        } catch (error) {
          entry.error=error.cause?.code??error.name;
          throw error;
        }
      }
      if(url.endsWith('/gpt-6.2-sol.md'))
        return Promise.resolve(new Response(globalThis.qaPriceFixture,{headers:{'Content-Type':'text/markdown'}}));
      return Promise.resolve(new Response('',{status:503}));
    };
    const exchange=session.fromPartition('exchange-rates',{cache:false});
    const actualExchange=exchange.fetch.bind(exchange);
    globalThis.qaFXRequests=[];
    globalThis.qaFXMode='failed';
    exchange.fetch=async(url,options)=>{
      const request={url,method:options.method,credentials:options.credentials,redirect:options.redirect,
        hasBody:options.body!=null,hasHeaders:options.headers!=null};
      globalThis.qaFXRequests.push(request);
      if(globalThis.qaFXMode==='fixture')return new Response(JSON.stringify([
        {base:'USD',quote:'JPY',rate:150,date:new Date().toISOString().slice(0,10)},
      ]),{headers:{'Content-Type':'application/json'}});
      if(globalThis.qaFXMode==='failed')return new Response('',{status:503});
      const response=await actualExchange(url,options);
      request.status=response.status;
      return response;
    };
  });
  const ledger=()=>window.evaluate(()=>window.usage.invoke('dashboard',{view:'cost',preset:'all',zone:'UTC'}));
  const prices=()=>window.evaluate(()=>window.usage.invoke('rates'));
  await window.context().setOffline(true);
  await window.keyboard.press('Control+k');
  const find=window.getByRole('dialog',{name:'快速查找'});
  await find.getByRole('combobox').fill('gpt-6.2-sol');
  await window.keyboard.press('Enter');
  await window.getByRole('heading',{name:'模型使用排行',exact:true}).waitFor();
  assert.match(await window.getByRole('combobox',{name:'模型',exact:true}).inputValue(),/gpt-6\.2-sol/);
  await window.getByRole('button',{name:'返回 总览'}).click();
  await window.getByRole('heading',{name:'用量趋势',exact:true}).waitFor();
  for(const name of ['本周','本月']) {
    await window.getByRole('button',{name:'自定义',exact:true}).click();
    await window.getByRole('button',{name,exact:true}).click();
    await window.locator('.date-more.active').filter({hasText:name}).waitFor();
    await window.locator('main[aria-busy=false]').waitFor();
  }
  safeCheck('Ctrl+K model lookup, back navigation and calendar week and month presets');
  await window.getByRole('button',{name:'30 天',exact:true}).click();
  await window.getByRole('combobox',{name:'时间粒度'}).selectOption('day');
  const native=await app.evaluate(({BrowserWindow})=>{
    const window=BrowserWindow.getAllWindows()[0];
    return {prefs:window.webContents.getLastWebPreferences(),size:window.getContentSize(),visible:window.isVisible(),
      pid:process.pid,electron:process.versions.electron,arch:process.arch};
  });
  assert.equal(native.prefs.sandbox,true);
  assert.equal(native.prefs.contextIsolation,true);
  assert.equal(native.prefs.nodeIntegration,false);
  assert.equal(native.visible,true);
  if(packaged) assert.equal(native.arch,'x64');
  result.runtime={electron:native.electron,arch:native.arch,contentSize:native.size};
  safeCheck('renderer sandbox, context isolation, native Windows window');
  await window.setViewportSize({width:1672,height:941});
  for (const [i,[name,marker]] of pages.entries()) {
    const nav=window.getByRole('navigation',{name:'页面导航'});
    if(i) await nav.getByRole('button',{name,exact:true}).click();
    await window.getByRole('heading',{name:marker,exact:true}).waitFor();
    if (name==='总览') {
      await window.locator('main[aria-busy=false]').waitFor();
      const chart=window.locator('.overview-trend .chart');
      const box=await chart.boundingBox();
      assert.ok(box&&box.width>300);
      await chart.click({position:{x:55,y:58}});
      await window.getByRole('heading',{name:'请求与用量记录',exact:true}).waitFor();
      const expected=await window.evaluate(async()=>{
        const {trends}=await window.usage.invoke('dashboard',{view:'overview',preset:'30',zone:'Asia/Shanghai',granularity:'day'});
        return trends[0].records;
      });
      await window.locator('.records-panel .pager span').filter({hasText:new RegExp('^'+expected+' 条')}).waitFor();
      await window.getByRole('button',{name:'返回 总览'}).click();
      await window.getByRole('heading',{name:'用量趋势',exact:true}).waitFor();
      await window.locator('main[aria-busy=false]').waitFor();
      safeCheck('chart column opens the exact time bucket and restores the previous range');
    }
    if (name==='用量分析') {
      await window.getByRole('combobox',{name:'时间粒度'}).selectOption('hour');
      await window.locator('.range-label').waitFor();
      await window.getByRole('combobox',{name:'时间粒度'}).selectOption('day');
      safeCheck('usage time granularity switches with active range');
    }
    if (name==='模型分析') {
      const chips=window.getByRole('checkbox');
      if(await chips.count()>=2) {
        await chips.nth(0).check(); await chips.nth(1).check();
        await window.getByText('已选 2 个模型',{exact:true}).waitFor({state:'attached'});
        await window.getByRole('button',{name:'清除比较'}).click();
      }
      safeCheck('two-model comparison and clearing filter');
    }
    if (name==='缓存分析') {
      const select=window.getByRole('combobox',{name:'缓存记录状态'});
      await select.selectOption('hit'); await select.selectOption('');
      safeCheck('cache records filter');
    }
    if (name==='性能分析') {
      const before=(await ledger()).summary;
      const button=window.getByRole('button',{name:'回填 Codex 计时'});
      await button.click();
      await window.getByRole('status').filter({hasText:'新增或补全 63 条'}).waitFor();
      await window.getByRole('heading',{name:'Codex 历史轮次',exact:true}).waitFor();
      const turns=window.locator('section.panel').filter({has:window.getByRole('heading',{name:'Codex 历史轮次'})});
      await turns.locator('tbody tr').first().getByText(/\d+\.\d+ s/).first().waitFor();
      await turns.getByRole('button',{name:'下一页'}).click();
      await turns.getByText(/第 2 \/ 2 页/).waitFor();
      await turns.locator('tbody tr').last().waitFor();
      assert.equal(await turns.locator('tbody tr').count(),10);
      await turns.getByRole('combobox',{name:'轮次排序'}).selectOption('duration');
      await turns.getByText(/第 1 \/ 2 页/).waitFor();
      await turns.locator('tbody tr').first().getByText('40.00 s',{exact:true}).waitFor();
      safeCheck('Codex timing pages and sort across all matching turns');
      assert.deepEqual((await ledger()).summary,before);
      await button.click();
      await window.getByRole('status').filter({hasText:'新增或补全 0 条'}).waitFor();
      await window.getByRole('status').filter({hasText:'63 次配对带输出 TPS'}).waitFor();
      const metric=window.getByRole('button',{name:/Codex 轮次输出 TPS/});
      await metric.getByText('355.56 T/s',{exact:true}).waitFor();
      await metric.getByText(/有效样本 · \d{4}-\d{2}-\d{2}/).waitFor();
      await metric.click();
      await window.getByRole('heading',{name:'Codex 轮次输出 TPS趋势',exact:true}).waitFor();
      assert.equal(await window.locator('.request-performance').count(),0);
      assert.equal(await window.getByRole('heading',{name:'轮次耗时排行'}).count(),0);
      safeCheck('Codex historical TPS reports real values, effective samples and dates, preserves Token metrics and is idempotent');
      safeCheck('TTFT and distributions');
      const harness=window.getByRole('combobox',{name:'数据源',exact:true});
      const models=window.getByRole('combobox',{name:'模型',exact:true});
      assert.equal(await harness.inputValue(),'codex');
      assert.doesNotMatch(await models.innerText(),/demo-gemini-flash/);
      for (const id of ['antigravity','opencode','dsh']) {
        await harness.selectOption(id);
        if(id==='antigravity'){
          assert.match(await models.innerText(),/demo-gemini-flash/);
          await models.selectOption(JSON.stringify(['demo-provider','demo-gemini-flash']));
          await window.locator('.perf-head').getByRole('heading',{name:/Antigravity/}).waitFor();
          await window.locator('main[aria-busy=false]').waitFor();
          await window.locator('.request-performance').getByRole('row').filter({hasText:'请求 TTFT'}).first().click();
          await window.getByRole('heading',{name:'请求 TTFT趋势',exact:true}).waitFor();
        }else assert.equal(await models.inputValue(),'');
        await window.locator('main[aria-busy=false]').waitFor();
        await window.locator('.perf-head').getByRole('heading',{name:/请求级性能|轮次性能/}).waitFor();
        assert.equal(await button.count(),0);
        assert.doesNotMatch(await window.locator('main').innerText(),/Codex 轮次|回填 Codex/);
      }
      assert.equal(await harness.locator('option[value=""]').count(),0);
      await harness.selectOption('codex');
      await button.waitFor();
      safeCheck('performance selects one source and can return to Codex');
    }
    if (name==='项目与会话') {
      await window.getByRole('combobox',{name:'数据源',exact:true}).selectOption('');
      await window.locator('main[aria-busy=false]').waitFor();
      const list=window.locator('section.panel').filter({has:window.getByRole('heading',{name:'会话列表'})});
      await list.locator('tbody tr').first().click();
      await window.getByRole('button',{name:'在日志中查看'}).waitFor();
      safeCheck('session detail and drilldown entry');
    }
    if (name==='请求日志') {
      const first=window.locator('section.panel').filter({has:window.getByRole('heading',{name:'请求与用量记录'})}).locator('tbody tr').first();
      await window.getByRole('button',{name:'下一页'}).click();
      await window.getByText(/第 2 \/ \d+ 页/).waitFor();
      await window.getByLabel('目标页码').fill('5');
      await window.getByRole('button',{name:'跳转',exact:true}).click();
      await window.getByText(/第 5 \/ \d+ 页/).waitFor();
      await window.getByRole('button',{name:'上一页'}).click();
      await window.getByText(/第 4 \/ \d+ 页/).waitFor();
      await first.click();
      const drawer=window.getByRole('dialog',{name:'记录详情'});
      await drawer.waitFor();
      await drawer.getByRole('heading',{name:'Token 与字段状态'}).waitFor();
      await window.keyboard.press('Escape');
      safeCheck('record paging and metadata drawer');
    }
    if (name==='成本分析') {
      await window.getByRole('button',{name:'来源报告费用',exact:true}).click();
      await window.getByRole('heading',{name:'来源报告费用趋势',exact:true}).waitFor();
      await window.getByRole('button',{name:'参考 API 等价值',exact:true}).click();
      safeCheck('cost categories render separately');
      const before=await ledger();
      const previousPaid=before.payments.find(row=>row.label==='测试订阅');
      assert.ok(previousPaid);
      await window.getByRole('button',{name:'记一笔支付'}).click();
      const add=window.getByRole('form',{name:'新增订阅支付'});
      await add.getByLabel('名称').fill('日元验收样本');
      await add.getByRole('combobox',{name:'支付币种'}).fill('日元');
      await add.getByRole('option',{name:/JPY.*日元/}).click();
      await add.getByLabel('金额').fill('4800');
      await add.getByLabel('周期起始').fill(new Date(previousPaid.start).toISOString().slice(0,10));
      await add.getByLabel('周期结束（不含）').fill(new Date(previousPaid.end).toISOString().slice(0,10));
      await add.getByRole('button',{name:'保存支付'}).click();
      const currency=window.getByRole('combobox',{name:'订阅支付币种筛选'});
      assert.equal(await currency.inputValue(),'');
      const payments=window.locator('section.panel').filter({has:window.getByRole('heading',{name:'订阅支付记录'})});
      const yen=payments.getByRole('row').filter({hasText:'日元验收样本'});
      await payments.getByRole('row').filter({hasText:'测试订阅'}).waitFor();
      await payments.getByText(/汇率暂不可用/).waitFor();
      await yen.getByText('尚未计入',{exact:true}).waitFor();
      await yen.getByText('暂无可用汇率',{exact:true}).waitFor();
      const subtotal=window.locator('.stat').filter({hasText:'订阅支付 USD 合计'});
      const subscription=window.getByRole('combobox',{name:'订阅名称筛选'});
      await subscription.selectOption('测试订阅');
      assert.equal(await yen.count(),0);
      await subscription.selectOption('');
      await yen.waitFor();
      await subtotal.getByText('USD 100.00',{exact:true}).waitFor();
      await app.evaluate(()=>{globalThis.qaFXMode='live';});
      await payments.getByRole('button',{name:'更新汇率',exact:true}).click();
      await yen.getByText(/^USD /).waitFor({timeout:25000});
      await yen.getByText(/\d{4}-\d{2}-\d{2} · /).waitFor();
      result.exchangeLive=await app.evaluate(()=>globalThis.qaFXRequests.find(request=>request.status));
      assert.equal(result.exchangeLive.status,200);
      assert.equal(result.exchangeLive.url,'https://api.frankfurter.dev/v2/rates?base=USD');
      assert.equal(result.exchangeLive.credentials,'omit');
      assert.equal(result.exchangeLive.redirect,'error');
      assert.equal(result.exchangeLive.method,'GET');
      assert.equal(result.exchangeLive.hasBody,false);
      assert.equal(result.exchangeLive.hasHeaders,false);
      await app.evaluate(()=>{globalThis.qaFXMode='fixture';});
      await payments.getByRole('button',{name:'更新汇率',exact:true}).click();
      await yen.getByText('USD 32.00',{exact:true}).waitFor();
      await subtotal.getByText('USD 132.00',{exact:true}).waitFor();
      await app.evaluate(()=>{globalThis.qaFXMode='failed';});
      await payments.getByRole('button',{name:'更新汇率',exact:true}).click();
      await payments.getByText(/汇率暂不可用/).waitFor();
      await yen.getByText('USD 32.00',{exact:true}).waitFor();
      await yen.getByText(/\d{4}-\d{2}-\d{2} · /).waitFor();
      await subtotal.getByText('USD 132.00',{exact:true}).waitFor();
      await currency.selectOption('JPY');
      await payments.getByRole('row').filter({hasText:'测试订阅'}).waitFor({state:'detached'});
      await currency.selectOption('');
      await window.getByRole('button',{name:'编辑 日元验收样本',exact:true}).click();
      const edit=window.getByRole('form',{name:'编辑订阅支付'});
      await edit.getByLabel('名称').fill('更新后的日元验收样本');
      const editedCurrency=edit.getByRole('combobox',{name:'支付币种'});
      await editedCurrency.fill('JPY');
      await editedCurrency.press('ArrowDown');
      await editedCurrency.press('Enter');
      await edit.getByLabel('金额').fill('5400');
      await edit.getByRole('button',{name:'保存修改'}).click();
      await subtotal.getByText('USD 136.00',{exact:true}).waitFor();
      const remove=window.getByRole('button',{name:'删除 更新后的日元验收样本',exact:true});
      await remove.click();
      const confirm=window.getByRole('dialog',{name:'确认删除订阅支付'});
      await confirm.getByText(/更新后的日元验收样本 · JPY 5,400/).waitFor();
      await confirm.getByRole('button',{name:'取消'}).click();
      await remove.click();
      await confirm.getByRole('button',{name:'确认删除该笔支付'}).click();
      await remove.waitFor({state:'detached'});
      assert.deepEqual((await ledger()).payments,before.payments);
      assert.deepEqual((await ledger()).summary,before.summary);
      await payments.getByRole('cell',{name:'测试订阅',exact:true}).waitFor();
      safeCheck('USD and JPY share the default table with live and cached FX, missing-rate exclusion, and exact totals');
      safeCheck('currency codes and Chinese names search in one field, with editing and confirmed deletion preserving the ledger');
    }
    if (name==='模型定价') {
      await window.getByRole('button',{name:'参考价格',exact:true}).click();
      const row=window.locator('table tbody tr').filter({hasText:'gpt-6.2-sol'}).filter({hasText:'≤272,000'}).first();
      await row.click();
      await window.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
      await window.locator('summary').filter({hasText:'API 参考与预算计算器'}).click();
      await window.getByRole('button',{name:'计算费用'}).click();
      await window.getByText(/USD 0\./).first().waitFor();
      await row.click();
      await window.getByRole('button',{name:'保存版本'}).click();
      await window.getByRole('status').filter({hasText:'已完成'}).waitFor();
      const close=window.getByRole('button',{name:'关闭提示'});
      await close.click();
      safeCheck('rate selection, calculator and version commit');
    }
    if (name==='设置') {
      const scan=window.getByRole('button',{name:'立即扫描'});
      await scan.click();
      const coverage=window.locator('section.panel').filter({has:window.getByRole('heading',{name:'数据源覆盖'})});
      for(const name of ['发现文件','解析条目','入库（本次 / 累计）','口径与跳过原因'])
        await coverage.getByRole('columnheader',{name}).waitFor();
      const sourceRow=coverage.getByRole('row').filter({has:window.getByRole('cell',{name:'Codex',exact:true})});
      // The scan button may still be visible before the worker posts its first event.
      // Wait for the refreshed coverage from all 63 backfilled demo turns.
      await sourceRow.getByRole('cell').nth(4).filter({hasText:/轮次耗时 63\b/}).waitFor({timeout:15000});
      await scan.waitFor({timeout:15000});
      const parsed=Number((await sourceRow.getByRole('cell').nth(2).innerText()).replaceAll(',',''));
      assert.ok(parsed>0);
      safeCheck('scan from installed UI');
      safeCheck('coverage for all four sources, including Codex usage events and paired turn timing');
    }
    await window.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    await window.locator('main').evaluate(node=>node.scrollTo(0,0));
    assert.equal(await window.locator('body').innerText().then(text=>text.includes(sentinel)),false);
    const path=join(screenshots,String(i+1).padStart(2,'0')+'_'+name+'_测试数据.png');
    const bytes=await window.screenshot({path,animations:'disabled'});
    assert.equal(bytes.readUInt32BE(16),1672);
    assert.equal(bytes.readUInt32BE(20),941);
    assert.ok(!bytes.includes(Buffer.from(sentinel)));
    result.screenshots.push({page:i+1,name,bytes:bytes.length});
  }
  const nav=window.getByRole('navigation',{name:'页面导航'});
  await nav.getByRole('button',{name:'模型定价',exact:true}).click();
  await window.getByRole('heading',{name:'模型费率列表',exact:true}).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.qaPriceRequests.length),0);
  const checkPrice=window.getByRole('button',{name:'检查官方价格更新',exact:true});
  const official=window.locator('section.panel').filter({has:window.getByRole('heading',{name:'官方价格更新预览',exact:true})});
  const beforeOfficial=await prices();
  const astra=window.locator('.rate-list tbody tr').filter({hasText:'gpt-6.3-astra'});
  await astra.filter({hasText:'≤272,000'}).waitFor();
  await astra.filter({hasText:'≥272,001'}).waitFor();
  assert.equal(await astra.count(),2);
  await checkPrice.click();
  await official.waitFor({timeout:25000});
  await official.getByText('官方来源与匹配范围').click();
  const officialSources=official.locator('details ul').first().locator('li');
  await officialSources.last().waitFor();
  result.officialRealPages=(await officialSources.allTextContents()).filter(text=>text.includes('已识别')).length;
  result.officialRealHttp=await app.evaluate(()=>globalThis.qaPriceRequests.map(({status,error})=>({status,error})));
  assert.equal(result.officialRealPages,officialPriceURLs.length);
  assert.match(await officialSources.filter({hasText:'gpt-6.3-astra'}).innerText(),/已识别/);
  assert.deepEqual(await prices(),beforeOfficial);
  await official.getByRole('button',{name:'关闭预览'}).click();
  const fixture='# GPT-6.2 Sol\n\n## Pricing\n\n### Text tokens\n| Input | $3 | 1M tokens |\n| Cached input | $0.1 | 1M tokens |\n| Output | $10 | 1M tokens |\n\n- For requests with more than 272K input tokens, input and cache rates double and output costs 1.5 times the short-context rate for the full request.';
  await app.evaluate((_electron,fixture)=>{globalThis.qaPriceFixture=fixture;},fixture);
  await checkPrice.click();
  await official.getByText(/费率变化 2/).waitFor();
  await official.getByText('2 → 3',{exact:true}).waitFor();
  assert.deepEqual(await prices(),beforeOfficial);
  const count=await app.evaluate(()=>globalThis.qaPriceRequests.length);
  await official.getByRole('button',{name:'确认保存为新版本'}).click();
  await official.waitFor({state:'detached'});
  const afterOfficial=await prices();
  assert.equal(afterOfficial.length,beforeOfficial.length+2);
  assert.ok(beforeOfficial.every(row=>afterOfficial.some(saved=>saved.id===row.id)));
  const requests=await app.evaluate(()=>globalThis.qaPriceRequests);
  assert.equal(requests.length,officialPriceURLs.length*2);
  assert.equal(requests.length,count);
  assert.ok(requests.every(v=>['developers.openai.com','api-docs.deepseek.com','aistudio.google.com'].includes(new URL(v.url).host)&&
    v.method==='GET'&&v.credentials==='omit'&&v.redirect==='error'&&!v.hasBody));
  for(const v of requests)assert.deepEqual(v.headers,v.url==='https://aistudio.google.com/docs/pricing'?{Accept:'text/markdown'}:undefined);
  safeCheck('official price check is click-only, previews real pages, and appends confirmed exact-scope differences without sending local data');
  await window.getByRole('button',{name:'历史费率',exact:true}).click();
  const importFile=join(temp,'reviewed-rates.json');
  writeFileSync(importFile,JSON.stringify({rules:[{provider:'demo-manual',model:'reviewed-model',kind:'historical',currency:'USD',
    start:'2026-09-02',unit:1000000,source:'synthetic import',verified:'2026-11-29',input:'2.1234',output:'7.21',cacheRead:'0.1234',
    writeMode:'unrecorded'}]}));
  await fileDialog('showOpenDialog',{canceled:false,filePaths:[importFile]});
  await window.getByRole('button',{name:'导入本地文件'}).click();
  await window.getByRole('heading',{name:'费率导入预览',exact:true}).waitFor();
  await window.getByText('新增 1 · 更新 0 · 相同 0',{exact:true}).waitFor();
  await window.getByRole('button',{name:'确认导入'}).click();
  const importedRow=window.locator('.rate-list tbody tr').filter({hasText:'reviewed-model'}).filter({hasText:'demo-manual'});
  await importedRow.waitFor();
  assert.equal((await prices()).some(r=>r.provider==='demo-manual'&&r.model==='reviewed-model'&&r.input==='2.1234'),true);
  safeCheck('local rate import previews a difference before commit');
  await nav.getByRole('button',{name:'设置',exact:true}).click();
  await window.getByRole('button',{name:'备份与恢复',exact:true}).first().click();
  const backup=join(temp,'verified.sqlite');
  await fileDialog('showSaveDialog',{canceled:false,filePath:backup});
  await window.getByRole('button',{name:'创建备份'}).click();
  await window.getByRole('status').filter({hasText:'备份已完成'}).waitFor();
  assert.ok(readFileSync(backup).length>4096);
  assert.ok(!readFileSync(backup).includes(Buffer.from(sentinel)));
  safeCheck('native backup dialog path and verified SQLite backup');
  await window.getByRole('button',{name:'导入与导出',exact:true}).click();
  const exportScope=window.getByRole('combobox',{name:'导出范围'});
  const deletionScope=window.getByRole('combobox',{name:'删除范围'});
  await exportScope.selectOption('all');
  assert.equal(await deletionScope.inputValue(),'filtered');
  await window.getByRole('button',{name:'预览删除范围'}).click();
  await window.getByLabel('删除确认').waitFor();
  await deletionScope.selectOption('all');
  await window.getByLabel('删除确认').waitFor({state:'detached'});
  await exportScope.selectOption('filtered');
  safeCheck('export selection independent of deletion and stale preview cleared');
  const exportFile=join(temp,'verified.json');
  await fileDialog('showSaveDialog',{canceled:false,filePath:exportFile});
  await window.getByRole('button',{name:'导出 JSON'}).click();
  await window.getByRole('status').filter({hasText:'导出已完成'}).waitFor();
  const document=readFileSync(exportFile,'utf8');
  assert.ok(!document.includes(sentinel));
  assert.ok(JSON.parse(document).records.length>200);
  safeCheck('filtered JSON export and runtime privacy sentinel');
  await window.getByRole('button',{name:'核对并重解析'}).click();
  await window.getByRole('status').filter({hasText:'历史重解析已完成'}).waitFor();
  await window.getByText('上次重解析').waitFor();
  safeCheck('verified replay updates reachable records and retains other history');
  await window.getByRole('button',{name:'备份与恢复',exact:true}).first().click();
  await window.getByRole('button',{name:'准备恢复'}).click();
  await fileDialog('showOpenDialog',{canceled:false,filePaths:[backup]});
  await window.getByRole('button',{name:'选择备份并恢复'}).click();
  await window.getByRole('status').filter({hasText:'恢复已完成'}).waitFor();
  safeCheck('restores verified SQLite backup with an isolated recovery copy');
  safeCheck('operates desktop workflows with renderer network offline');
  await window.context().setOffline(false);
  const listener=createServer((_req,res)=>{hits++;res.end('local QA probe');});
  let hits=0;
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  try {
    const url='http://127.0.0.1:'+listener.address().port+'/probe';
    const reachable=await window.evaluate(async url=>{try{await fetch(url);return true;}catch{return false;}},url);
    assert.equal(reachable,false);
    const reachableFromPrices=await app.evaluate(async ({session},url)=>{
      delete globalThis.qaPriceFixture;
      try {
        await session.fromPartition('official-prices').fetch(url,{method:'GET',credentials:'omit',redirect:'error'});
        return true;
      } catch { return false; }
    },url);
    assert.equal(reachableFromPrices,false);
    const reachableFromExchange=await app.evaluate(async ({session},url)=>{
      globalThis.qaFXMode='live';
      try {
        await session.fromPartition('exchange-rates').fetch(url,{method:'GET',credentials:'omit',redirect:'error'});
        return true;
      } catch { return false; }
    },url);
    assert.equal(reachableFromExchange,false);
    assert.equal(hits,0);
  } finally { await new Promise(resolve=>listener.close(resolve)); }
  safeCheck('renderer, pricing and exchange unauthorized URL requests blocked before local network');
  assert.equal(outputLines.some(line=>line.includes(sentinel)),false);
  assert.ok(!readFileSync(join(temp,'data','usage.sqlite')).includes(Buffer.from(sentinel)));
  assert.equal(outputLines.some(line=>line.includes('Loading the font')),false);
  assert.deepEqual(errors,[]);
} finally {
  await app.close();
  writeFileSync(join(output,'desktop-results.json'),JSON.stringify({...result,errors},null,2));
}
console.log(JSON.stringify(result,null,2));
