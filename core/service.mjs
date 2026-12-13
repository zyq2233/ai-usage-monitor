import { dirname, join } from 'node:path';
import manifest from '../package.json' with { type: 'json' };
import { backupStore, dbStats, getSetting, openStore, putSetting, sourceList } from './storage.mjs';
import { catalogSettings, savePreferences } from './settings.mjs';
import { dashboard, records, catalogs, exportUsage, sessionList, turnPage } from './query.mjs';
import { addPayment, editPayment, removePayment, calculate, exportRates, previewOfficialPrices, previewRates, rates,
  saveOfficialPrices, saveRates, seedRates } from './pricing.mjs';
import { currencyCodes } from './currencies.mjs';
import { probe } from './probe.mjs';
import { backfillCodexTurns, configureSource, scan } from './scanner.mjs';
import { deleteHistory, previewDeletion, rename, reparseHistory, restoreStore } from './maintenance.mjs';
import { HARNESS } from './model.mjs';
import { saveExchangeRates } from './exchange-rates.mjs';

export function createService(path, { test = false } = {}) {
  const db = openStore(path);
  seedRates(db);
  const commands = {
    config: () => ({
      preferences:catalogSettings(db), version:manifest.version, test, harnesses:HARNESS, storage:path,
      sources:sourceList(db,true), stats:dbStats(db,path), catalogs:catalogs(db),
      lastReparse:getSetting(db,'lastReparse'), lastTimingBackfill:getSetting(db,'lastTimingBackfill202'),
    }),
    dashboard: input => dashboard(db,input),
    records: input => records(db,input),
    sessionList: input => sessionList(db,input),
    turnPage: input => turnPage(db,input),
    record: input => records(db,{...input,preset:'all',size:1,page:0}).rows[0] ?? null,
    scan: (options,context) => scan(db,{...options,auto:!test && options?.auto!==false,
      cancelled:context.cancelled,progress:context.notify}),
    timingBackfill: async (options,context) => {
      const result=await backfillCodexTurns(db,{auto:!test && options?.auto!==false,
        cancelled:context.cancelled,progress:context.notify});
      if (!result.cancelled && result.checked>0) putSetting(db,'lastTimingBackfill202',result);
      return result;
    },
    source: ({harness,root}) => configureSource(db,harness,root),
    toggleSource: ({id,enabled}) => db.prepare("UPDATE sources SET enabled=?,status=CASE WHEN ? THEN 'pending' ELSE 'disabled' END WHERE id=?").run(Number(Boolean(enabled)),Number(Boolean(enabled)),id).changes,
    diagnostic: () => {
      const sources=sourceList(db,true).filter(source=>source.enabled);
      return probe(Object.fromEntries(Object.keys(HARNESS).map(h=>[h,sources.filter(s=>s.harness===h)
        .map(s=>({path:s.root,direct:!s.automatic}))])));
    },
    recentScans: () => db.prepare('SELECT id,started,finished,state,detail FROM scans ORDER BY id DESC LIMIT 45').all()
      .map(row=>({...row,detail:JSON.parse(row.detail)})),
    issues: () => db.prepare('SELECT code,count(*) AS n,max(at) AS last FROM issues GROUP BY code ORDER BY n DESC').all(),
    preferences: input => savePreferences(db,input),
    rates: () => rates(db),
    exportRates: () => exportRates(db),
    pricePreview: ({rules}) => previewRates(db,rules),
    priceSave: ({rules,reviewed}) => saveRates(db,rules,reviewed),
    officialPricePreview: ({results,at}) => previewOfficialPrices(db,results,at),
    officialPriceSave: ({results,at,fingerprint}) => saveOfficialPrices(db,results,at,fingerprint),
    revalue: ({filter},context) => {
      const {summary,coverage,money} = dashboard(db,{...filter,view:'cost'},context.notify);
      return {records:summary.records,coverage,money};
    },
    calculate: input => calculate(db,input),
    payment: input => addPayment(db,input),
    paymentEdit: input => editPayment(db,input),
    paymentDelete: input => removePayment(db,input),
    exchangeSave: ({rows}) => saveExchangeRates(db,rows),
    currencies: () => currencyCodes,
    backup: ({path},context) => {
      context.notify({stage:'backup'}); backupStore(db,path); return {saved:true};
    },
    restore: ({path:incoming},context) => {
      const result=restoreStore(db,incoming,join(dirname(path),'recovery-'+Date.now()+'.sqlite'),context.notify);
      seedRates(db);
      return result;
    },
    export: ({path,format,filter},context) => exportUsage(db,filter,path,format,context.notify),
    historyPreview: ({filter}) => previewDeletion(db,filter),
    historyDelete: ({filter,fingerprint}) => deleteHistory(db,filter,fingerprint),
    reparse: ({harness} = {},context) => reparseHistory(db,path,harness,context.notify),
    rename: ({kind,id,label}) => rename(db,kind,id,label),
    lastView: ({page}) => { putSetting(db,'lastView',page); },
    readView: () => getSetting(db,'lastView',0),
  };
  return {
    close() { db.close(); },
    async invoke(name,input,context = {}) {
      if (!Object.hasOwn(commands,name)) throw new Error('unknown_command');
      return commands[name](input,{notify:()=>{},cancelled:()=>false,...context});
    },
  };
}
