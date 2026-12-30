const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, session } = require('electron');
const { Worker } = require('node:worker_threads');
const { join, resolve, isAbsolute } = require('node:path');
const { pathToFileURL } = require('node:url');
const { openSync,closeSync,readSync,lstatSync,renameSync,existsSync,unlinkSync,mkdirSync, statSync, readFileSync, writeFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
app.setAppUserModelId('local.aiusagemonitor.desktop');

const arg = name => process.argv.find(value => value.startsWith(name+'='))?.slice(name.length+1);
const test = process.argv.includes('--test-data');
const explicitRoot = arg('--data-root');
if (test && !isAbsolute(explicitRoot ?? '')) throw new Error('test_database_required');
const dataRoot = resolve(explicitRoot ?? join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'AI Usage Monitor'));
mkdirSync(dataRoot,{recursive:true});
app.setPath('userData',dataRoot);
app.setPath('sessionData',join(dataRoot,'runtime'));
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('no-pings');

let window, reader, collector, runningScan, timer, busyMaintenance;
let officialPreview, priceNetwork, checkingPrices = false;
let exchangeNetwork, exchangePending, lastExchangeAttempt;
let language = 'zh-CN', allowNetwork = false;
const workerPath = join(__dirname,'../core/worker.mjs');
const dbPath = join(dataRoot,'usage.sqlite');
const pages = {
  'zh-CN':join(__dirname,'../dist/index.html'),
  'en-US':join(__dirname,'../dist/en/index.html'),
};
const pageURL=url=>process.platform==='win32'?url.replace(/^file:\/\/\/[a-z]:/,drive=>drive.slice(0,-2)+drive.slice(-2).toUpperCase()):url;
const pageURLs = new Set(Object.values(pages).map(file=>pageURL(pathToFileURL(file).href)));
let closing=false,closed=false;
const restarts=[];
function restart(client) {
  if(closing || client!==reader && client!==collector) return;
  const now=Date.now();
  while(restarts.length && restarts[0]<now-60000) restarts.shift();
  if(restarts.length<2) {
    restarts.push(now);
    if(client===reader) reader=createClient(); else collector=createClient();
  }
  send('usage:event',{type:'error',command:'worker',code:'worker_unavailable'});
}
const readCommands = new Set(['config','dashboard','records','record','sessionList','turnPage','diagnostic','recentScans','issues','rates','pricePreview',
  'calculate','historyPreview','readView','currencies']);
const writeCommands = new Set(['source','toggleSource','preferences','priceSave','payment','paymentEdit','paymentDelete','historyDelete','rename','lastView']);

function send(channel,data) {
  if (window && !window.isDestroyed()) window.webContents.send(channel,data);
}
function createClient() {
  const worker = new Worker(pathToFileURL(workerPath),{workerData:{path:dbPath,test}});
  const requests = new Map();
  let next = 0, failed = false;
  worker.on('message', message => {
    const entry = requests.get(message.id);
    if (!entry) return;
    if (message.progress) { send('usage:event',{type:'progress',command:message.command,...message.progress}); return; }
    requests.delete(message.id);
    if (message.error) entry.reject(new Error(message.error));
    else entry.resolve(message.result);
  });
  function fail() {
    if(failed)return;
    failed = true;
    for (const request of requests.values()) request.reject(new Error('worker_unavailable'));
    requests.clear();
    restart(client);
  }
  worker.on('error',fail);
  worker.on('exit',fail);
  const client={
    call(command,input,cancel) {
      if (failed||closing) return Promise.reject(new Error('worker_unavailable'));
      return new Promise((resolve,reject) => {
        const id = ++next;
        requests.set(id,{resolve,reject});
        worker.postMessage({id,command,input,cancel});
      });
    },
    close() {
      if(failed) return Promise.resolve();
      return new Promise(resolve=>{
        worker.once('exit',resolve);
        worker.postMessage({shutdown:true});
      });
    },
  };
  return client;
}

function planRefresh(prefs) {
  clearInterval(timer);
  if (prefs.refresh) timer = setInterval(() => {
    if (!busyMaintenance && !runningScan) void scanNow().catch(()=>{});
  },prefs.refresh*1000);
}

const windowBackground=prefs=>prefs.appearance==='light'||prefs.appearance==='system'&&!nativeTheme.shouldUseDarkColors?'#f7f8fa':'#151619';

function applyPreferences(prefs) {
  allowNetwork=prefs.allowNetwork===true;
  planRefresh(prefs);
  window?.setBackgroundColor(windowBackground(prefs));
  if (prefs.language===language) return;
  language=prefs.language;
  setImmediate(()=>void window?.loadFile(pages[language],{query:{view:'settings',tab:'display'}})
    .catch(()=>send('usage:event',{type:'error',command:'preferences',code:'language_load_failed'})));
}

function scanNow(options) {
  if (busyMaintenance) return Promise.reject(new Error('maintenance_in_progress'));
  if (runningScan) return runningScan.promise;
  const cancel = new SharedArrayBuffer(4);
  send('usage:event',{type:'start',command:'scan'});
  const promise = collector.call('scan',options,cancel).then(result => {
    send('usage:event',{type:'complete',command:'scan',result});
    return result;
  }).catch(error=>{
    send('usage:event',{type:'error',command:'scan',code:error.message});
    throw error;
  }).finally(()=>{runningScan = null;});
  runningScan = {cancel,promise};
  return promise;
}

async function managed(command, input) {
  if (busyMaintenance) throw new Error('maintenance_in_progress');
  if (runningScan && ['restore','reparse','timingBackfill'].includes(command)) throw new Error('scan_in_progress');
  busyMaintenance = true;
  send('usage:event',{type:'start',command});
  try {
    const client = command==='timingBackfill' ? collector : reader;
    const result = await client.call(command,input);
    if (command==='restore') applyPreferences((await reader.call('config')).preferences);
    send('usage:event',{type:'complete',command,result});
    return result;
  } catch (error) {
    send('usage:event',{type:'error',command,code:error.message});
    throw error;
  } finally { busyMaintenance = false; }
}

function publicNetwork(partition,urls) {
  const network=session.fromPartition(partition,{cache:false});
  const permitted=new Set(urls);
  network.webRequest.onBeforeRequest({urls:['<all_urls>']},(request,reply)=>
    reply({cancel:request.method!=='GET' || !permitted.has(request.url)}));
  return network;
}

function refreshExchange(force) {
  if (exchangePending) return exchangePending;
  if (!force && lastExchangeAttempt && Date.now()-lastExchangeAttempt<30*60*1000) return {status:'cached',updated:0};
  lastExchangeAttempt=Date.now();
  exchangePending=(async()=>{
    try {
      const {exchangeRateURL,fetchExchangeRates}=await import('../core/exchange-rates.mjs');
      exchangeNetwork??=publicNetwork('exchange-rates',[exchangeRateURL]);
      const rows=await fetchExchangeRates((url,options)=>exchangeNetwork.fetch(url,options));
      const result=await reader.call('exchangeSave',{rows});
      return {...result,status:'updated'};
    } catch { return {status:'unavailable',updated:0}; }
    finally { exchangePending=null; }
  })();
  return exchangePending;
}

async function officialPriceCheck() {
  if (checkingPrices) throw new Error('price_check_in_progress');
  checkingPrices=true;
  officialPreview=null;
  try {
    const {checkOfficialPrices,officialPriceURLs}=await import('../core/official-prices.mjs');
    priceNetwork??=publicNetwork('official-prices',officialPriceURLs);
    const results=await checkOfficialPrices((url,options)=>priceNetwork.fetch(url,options));
    const at=Date.now();
    const preview=await reader.call('officialPricePreview',{results,at});
    const token=randomUUID();
    officialPreview={token,results,at,fingerprint:preview.fingerprint};
    return {...preview,token};
  } finally { checkingPrices=false; }
}

async function officialPriceConfirm(input) {
  if (busyMaintenance) throw new Error('maintenance_in_progress');
  const preview=officialPreview;
  if (!preview || input?.token!==preview.token || Date.now()-preview.at>15*60*1000) throw new Error('price_preview_changed');
  officialPreview=null;
  return reader.call('officialPriceSave',preview);
}

function filters(format) {
  return [{name:format === 'sqlite' ? 'SQLite' : format.toUpperCase(), extensions:[format]}];
}
async function pick(command, input = {}) {
  if (command === 'pickSource') {
    const file = input.harness==='opencode' && input.file===true;
    const props = file ? ['openFile'] : ['openDirectory'];
    const choice = await dialog.showOpenDialog(window,{ properties:props,
      title:language==='en-US'?'Choose a local data source':'选择本地数据源',
      ...(file ? {filters:[{name:'SQLite',extensions:['db','sqlite','sqlite3']}]} : {}) });
    return choice.canceled ? null : choice.filePaths[0];
  }
  if (command === 'restore' || command === 'priceImport') {
    const format = command === 'restore' ? 'sqlite' : 'json';
    const choice = await dialog.showOpenDialog(window,{properties:['openFile'],filters:filters(format)});
    if (choice.canceled) return null;
    if (command === 'restore') return managed('restore',{path:choice.filePaths[0]});
    if (statSync(choice.filePaths[0]).size > 8*1024*1024) throw new Error('invalid_rate_import');
    const raw = readFileSync(choice.filePaths[0],{encoding:'utf8'});
    let doc;
    try { doc = JSON.parse(raw); } catch { throw new Error('invalid_rate_import'); }
    const rules = Array.isArray(doc) ? doc : doc?.rules;
    return {rules,preview:await reader.call('pricePreview',{rules})};
  }
  const format = command==='backup' ? 'sqlite' : command==='priceExport' ? 'json' : input.format;
  if (!['csv','json','sqlite'].includes(format)) throw new Error('invalid_export_format');
  const choice = await dialog.showSaveDialog(window,{defaultPath:`AI-Usage-${command}-${Date.now()}.${format}`,filters:filters(format)});
  if (choice.canceled || !choice.filePath) return null;
  const target=choice.filePath;
  const replace=existsSync(target);
  const signature=()=>{
    const s=lstatSync(target);
    if(!s.isFile() || !target.toLowerCase().endsWith('.'+format) || command==='backup') throw new Error('destination_exists');
    // Never overwrite a ledger, a source log or an unrelated user document.
    const fd=openSync(target,'r');
    const head=Buffer.alloc(200);
    try { readSync(fd,head); } finally { closeSync(fd); }
    const prefix=command==='priceExport'?'{\n  "schema": "ai-usage-monitor-rates-v2"':
      format==='csv'?'\uFEFFmetadata,id,harness,source,file,session,':'{"metadata":{"schema":"ai-usage-monitor-export-v2"';
    if(!head.toString().startsWith(prefix)) throw new Error('destination_exists');
    return [s.dev,s.ino,s.size,s.mtimeMs].join('/');
  };
  const original=replace?signature():null;
  const output=replace?target+'.'+randomUUID()+'.tmp':target;
  try {
    let result;
    if (command === 'priceExport') {
      const rates = await reader.call('exportRates');
      writeFileSync(output,JSON.stringify(rates,null,2),{flag:'wx'});
      result={saved:true};
    } else result=await managed(command,{...input,path:output});
    if(replace) {
      if(signature()!==original) throw new Error('destination_exists');
      renameSync(output,target);
    }
    return result;
  } finally {
    if(replace && existsSync(output)) unlinkSync(output);
  }
}

function setupIpc() {
  ipcMain.handle('usage:invoke',async (event,command,input) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        !pageURLs.has(pageURL(event.senderFrame.url.split(/[?#]/)[0]))) throw new Error('invalid_ipc_sender');
    if (readCommands.has(command)) return reader.call(command,input);
    if (writeCommands.has(command)) {
      if (busyMaintenance) throw new Error('maintenance_in_progress');
      const result = await reader.call(command,input);
      if (command === 'preferences') applyPreferences(result);
      return result;
    }
    if (command === 'scan') return scanNow(input);
    if (command === 'cancelScan') {
      if (runningScan) {
        Atomics.store(new Int32Array(runningScan.cancel),0,1);
        send('usage:event',{type:'cancel',command:'scan'});
      }
      return Boolean(runningScan);
    }
    if (['pickSource','restore','priceImport','priceExport','backup','export'].includes(command)) return pick(command,input);
    if (['reparse','revalue','timingBackfill'].includes(command)) return managed(command,input);
    if (!allowNetwork && (command==='officialPriceCheck'||command==='exchangeRefresh')) throw new Error('network_disabled');
    if (command === 'officialPriceCheck') return officialPriceCheck();
    if (command === 'officialPriceConfirm') return officialPriceConfirm(input);
    if (command === 'exchangeRefresh') return refreshExchange(input?.force===true);
    if (command === 'copyId' && /^[a-f0-9]{64}$/.test(input?.id)) { clipboard.writeText(input.id); return true; }
    throw new Error('unknown_command');
  });
}

async function open() {
  const offline = session.defaultSession;
  offline.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
  offline.setPermissionCheckHandler(()=>false);
  offline.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*','ftp://*/*']},
    (_request,reply)=>reply({cancel:true}));
  reader = createClient();
  const boot = await reader.call('config');
  language = boot.preferences.language;
  allowNetwork=boot.preferences.allowNetwork===true;
  collector = createClient();
  window = new BrowserWindow({
    width:Number(arg('--width')) || 1672, height:Number(arg('--height')) || 941, minWidth:880, minHeight:590,
    title:'AI Usage Monitor', backgroundColor:windowBackground(boot.preferences), autoHideMenuBar:true,
    icon:join(__dirname,'icons/app.ico'),
    webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,spellcheck:false,
      devTools:test, safeDialogs:true},
  });
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  setupIpc();
  await window.loadFile(pages[language]);
  planRefresh(boot.preferences);
  if (boot.preferences.startup) void scanNow().then(async()=>{
    if (!test && !boot.lastTimingBackfill && (await reader.call('config')).sources.some(s=>s.harness==='codex' && s.enabled))
      return managed('timingBackfill',{});
  }).catch(()=>{});
}

const primary=app.requestSingleInstanceLock();
if(!primary) app.exit(0);
app.on('second-instance',()=>{if(window&&!window.isDestroyed()){window.restore();window.show();window.focus();}});
if(primary) app.whenReady().then(open).catch(error=>{
  const code = /^[a-z][a-z_]{1,60}$/.test(error?.message ?? '') ? error.message : 'startup_failed';
  process.stderr.write(code+'\n');
  app.exit(1);
});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=> {
  if(closed)return;
  event.preventDefault();
  if(closing)return;
  closing=true;
  clearInterval(timer);
  if (runningScan) Atomics.store(new Int32Array(runningScan.cancel),0,1);
  void Promise.allSettled([reader?.close(),collector?.close()]).then(()=>{closed=true;app.quit();});
});
