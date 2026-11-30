import { decimal, decimalText } from './model.mjs';

const openAIModels = ['gpt-6.2-astra','gpt-6.2-sol','gpt-6-astra','gpt-6.1-sol','gpt-6.1-terra','gpt-6-luna'];
const deepSeekModels = ['deepseek-flash','deepseek-v4-pro'];
const openAI = 'https://developers.openai.com/api/docs/models/';
const deepSeek = 'https://api-docs.deepseek.com/quick_start/pricing/';
const openAIPage = model => openAI+model+'.md';
export const officialPriceURLs = Object.freeze([...openAIModels.map(openAIPage),deepSeek]);
const priceText = /^\$([0-9]+(?:\.[0-9]+)?)$/;
const parsePrice = text => priceText.test(text ?? '') ? decimalText(decimal(text.slice(1))) : null;
const identity = (provider,model,tier) => ({provider,model,tier,currency:'USD',unit:1000000,
  cacheCondition:null,writeMode:'unrecorded',contextMin:null,contextMax:null,cacheWrite:null});

function parseOpenAI(doc, model) {
  const title=doc.match(/^# (.+)$/m)?.[1].trim().toLowerCase().replace(/\s+/g,'-');
  const section=doc.split(/^## Pricing\s*$/m)[1]?.split(/^## /m)[0];
  const body=section?.split(/^### Text tokens\s*$/m)[1]?.split(/^### /m)[0];
  if (title!==model || !body) return [];
  const rows=[...body.matchAll(/^\| (Input|Cached input|Cache writes|Output) \| (\$[0-9.]+) \| 1M tokens \|\s*$/gm)];
  const amounts=new Map(rows.map(([,label,amount])=>[label,parsePrice(amount)]));
  const input=amounts.get('Input'), output=amounts.get('Output'), cacheRead=amounts.get('Cached input');
  const context=body.split('\n').filter(line=>/>\s*272K|more than 272K input tokens/i.test(line));
  const knownContext=context.length===1 && /more than 272K input tokens/i.test(context[0]) &&
    /(?:input and cache rates double|2x input and cache rates)/i.test(context[0]) &&
    /1\.5(?:x| times).*?(?:output|short-context rate)/i.test(context[0]) && /full request/i.test(context[0]);
  if (!input || !output || !cacheRead || rows.length!==amounts.size || !knownContext) return [];
  const scale = (value,n,d=1n) => {
    const [m,places]=decimal(value);
    return d===2n ? decimalText([m*n*5n,places+1]) : decimalText([m*n,places]);
  };
  const base={...identity('openai',model,'standard'),source:openAI+model};
  const short={input,output,cacheRead,contextMax:'272001'}, long={input:scale(input,2n),output:scale(output,3n,2n),
    cacheRead:scale(cacheRead,2n),contextMin:'272001'};
  const prices=[{...base,...short},{...base,...long}];
  const cacheWrite=amounts.get('Cache writes');
  if (cacheWrite && /cache(?:-| )write prices?(?: shown)? (?:is for|use) 30[- ]minute/i.test(body)) {
    const cash={...base,writeMode:'exclusive',cacheCondition:'30m'};
    prices.push({...cash,...short,cacheWrite},{...cash,...long,cacheWrite:scale(cacheWrite,2n)});
  }
  const twelve=body.match(/12-hour cache write costs (\$[0-9.]+) per million tokens for short-context requests at Standard pricing/i)?.[1];
  if (parsePrice(twelve)) prices.push({...base,...short,writeMode:'exclusive',cacheCondition:'12h',cacheWrite:parsePrice(twelve)});
  return prices;
}

function parseDeepSeek(doc) {
  const cellText = cell => cell.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi,'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
  const tables=[...doc.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(match=>
    [...match[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row=>
      [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell=>cellText(cell[1]))));
  const table=tables.find(rows=>rows[0]?.[0]==='MODEL' && deepSeekModels.every(model=>rows[0].filter(cell=>cell===model).length===1));
  if (!table) return [];
  const start=table.findIndex(row=>row[0]==='PRICING');
  if (start<0) return [];
  const expected=['1M INPUT TOKENS (CACHE HIT)','1M INPUT TOKENS (CACHE MISS)','1M OUTPUT TOKENS'];
  const keys=['cacheRead','input','output'];
  const values=new Map();
  for (let n=0;n<6;n++) {
    const row=table[start+n]?.slice(n===0?1:0);
    const category=expected[Math.floor(n/2)], tier=n%2?'peak':'off-peak';
    if (!row || (n%2===0 && row.shift()!==category) || row.shift()!==tier.toUpperCase() || row.length!==table[0].length-1) return [];
    for (const model of deepSeekModels) {
      const amount=parsePrice(row[table[0].indexOf(model)-1]);
      if (amount==null) return [];
      const key=model+'_'+tier;
      const value=values.get(key)??{...identity('deepseek-official',model,tier),source:deepSeek};
      value[keys[Math.floor(n/2)]]=amount;
      values.set(key,value);
    }
  }
  return [...values.values()];
}

// URLs and request options are fixed here. The renderer and ledger supply neither.
export async function checkOfficialPrices(fetchPage = globalThis.fetch) {
  const targets=[
    ...openAIModels.map(model=>({provider:'openai',models:[model],url:openAIPage(model),
      mime:/^(?:text\/markdown|text\/plain)\b/i,parse:body=>parseOpenAI(body,model)})),
    {provider:'deepseek-official',models:deepSeekModels,url:deepSeek,mime:/^text\/html\b/i,parse:parseDeepSeek},
  ];
  return Promise.all(targets.map(async ({provider,models,url,mime,parse})=>{
    const source={provider,models,url};
    try {
      const response=await fetchPage(url,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)});
      if (!response.ok || !mime.test(response.headers.get('content-type')??'')) {
        await response.body?.cancel();
        return {...source,state:response.ok?'unrecognized':'unavailable',rates:[]};
      }
      let size=0;
      const chunks=[];
      if (!response.body) return {...source,state:'unrecognized',rates:[]};
      for await (const chunk of response.body) {
        size+=chunk.length;
        if (size>512*1024) return {...source,state:'unrecognized',rates:[]};
        chunks.push(chunk);
      }
      const rates=parse(Buffer.concat(chunks).toString('utf8'));
      return {...source,state:rates.length?'matched':'unrecognized',rates};
    } catch { return {...source,state:'unavailable',rates:[]}; }
  }));
}
