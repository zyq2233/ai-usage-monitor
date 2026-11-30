import { currencyMinorUnits } from './currencies.mjs';
import { decimal, isoTime, parse } from './model.mjs';
import { getSetting, putSetting, transaction } from './storage.mjs';

export const exchangeRateURL='https://api.frankfurter.dev/v2/rates?base=USD';
const setting='usdExchangeRates';
const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(isoTime(value+'T00:00:00Z')??0).toISOString().slice(0,10)===value;

export async function fetchExchangeRates(fetchPage) {
  const response=await fetchPage(exchangeRateURL,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)});
  if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type')??'') || !response.body) {
    await response.body?.cancel();
    throw new Error('exchange_unavailable');
  }
  const chunks=[];
  let size=0;
  for await(const chunk of response.body) {
    size+=chunk.length;
    if (size>256*1024) throw new Error('exchange_unavailable');
    chunks.push(chunk);
  }
  const rows=parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(rows)) throw new Error('exchange_unavailable');
  return rows;
}

export function saveExchangeRates(db, rows, fetched=Date.now()) {
  const latest={};
  for (const row of rows) {
    if (row?.base!=='USD' || row.quote==='USD' || !Object.hasOwn(currencyMinorUnits,row.quote) ||
        !validDate(row.date) || Date.parse(row.date)>fetched) continue;
    const rate=decimal(row.rate);
    if (!rate || rate[0]<=0n) continue;
    if (!latest[row.quote] || latest[row.quote].date<=row.date) {
      latest[row.quote]={rate:String(row.rate),date:row.date,fetched};
    }
  }
  if (!Object.keys(latest).length) throw new Error('exchange_unavailable');
  return transaction(db,()=>{
    const cache=getSetting(db,setting,{});
    let updated=0;
    for (const [quote,rate] of Object.entries(latest)) {
      const old=cache[quote];
      if (!old || old.date<rate.date || old.date===rate.date && old.fetched<=rate.fetched) {
        cache[quote]=rate; updated++;
      }
    }
    if (updated) putSetting(db,setting,cache);
    return {updated};
  });
}

export function paymentExchange(db, payments) {
  const cache=getSetting(db,setting,{});
  const rows=payments.map(payment=>{
    const quote=cache[payment.currency]??null;
    const amount=decimal(payment.amount);
    const rate=payment.currency==='USD'?[1n,0]:decimal(quote?.rate);
    let usd=null;
    if (amount && rate && rate[0]>0n) {
      const numerator=amount[0]*10n**BigInt(rate[1]+2);
      const denominator=rate[0]*10n**BigInt(amount[1]);
      usd=((numerator*2n+denominator)/(denominator*2n)).toString();
    }
    return {...payment,usdCents:usd,exchangeDate:quote?.date??null,exchangeFetched:quote?.fetched??null};
  });
  return rows;
}
