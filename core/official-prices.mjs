import { decimal, decimalText } from './model.mjs';

// One catalog drives both the offline snapshots and the fixed online allowlist.
// Each triple is [input, cached input, output] in USD per million text tokens.
const openAICatalog = [
  ['gpt-6.3-astra','2026-12-13',['8','0.4','40'],['16','0.8','60']],
  ['gpt-6.2-astra','2026-11-29',['8','0.4','40'],['16','0.8','60']],
  ['gpt-6.2-sol','2026-11-29',['2','0.1','10'],['4','0.2','15']],
  ['gpt-6-astra','2026-11-29',['10','1','50'],['20','2','75']],
  ['gpt-6.1-sol','2026-11-29',['2','0.1','10'],['4','0.2','15']],
  ['gpt-6.1-terra','2026-11-29',['1','0.05','5'],['2','0.1','7.5']],
  ['gpt-6-luna','2026-11-29',['0.1','0.01','0.5'],['0.2','0.02','0.75']],
];
const openAIModels = openAICatalog.map(([model])=>model);
const deepSeekModels = ['deepseek-flash','deepseek-v4-pro'];
const openAI = 'https://developers.openai.com/api/docs/models/';
const deepSeek = 'https://api-docs.deepseek.com/quick_start/pricing/';
const openAIPage = model => openAI+model+'.md';
const google = 'https://aistudio.google.com/docs/pricing';
export const officialPriceURLs = Object.freeze([...openAIModels.map(openAIPage),deepSeek,google]);
const priceText = /^\$([0-9]+(?:\.[0-9]+)?)$/;
const parsePrice = text => {
  const value=priceText.test(text ?? '') && decimal(text.slice(1));
  return value ? decimalText(value) : null;
};
const identity = (provider,model,tier) => ({provider,model,tier,currency:'USD',unit:1000000,
  cacheCondition:null,writeMode:'unrecorded',contextMin:null,contextMax:null,cacheWrite:null});

function textRates(model,short,long) {
  const base={...identity('openai',model,'standard'),source:openAI+model};
  const amounts=([input,cacheRead,output])=>({input,cacheRead,output});
  return [
    {...base,...amounts(short),contextMax:'272001'},
    {...base,...amounts(long),contextMin:'272001'},
  ];
}

export const bundledOpenAIRates = openAICatalog.flatMap(([model,verified,short,long])=>
  textRates(model,short,long).map(rule=>({...rule,verified})));

// Standard paid Gemini Developer API token prices.
export const bundledGeminiRates = [
  ['gemini-4-carbon','4','0.2','20'],
  ['gemini-4-neon','3','0.15','15'],
  ['gemini-4-hydrogen','1.5','0.075','7.5'],
  ['gemini-helium','1.5','0.075','7.5'],
].map(([model,input,cacheRead,output])=>({
  ...identity('google',model,'standard'),input,cacheRead,output,
  verified:'2026-12-21',source:google+'#'+model,
}));

function parseGemini(doc) {
  const sections=doc.split(/^## /m);
  return bundledGeminiRates.flatMap(({model,source})=>{
    const section=sections.find(s=>s.split('\n',1)[0].trim().endsWith('{#'+model+'}'));
    const table=section?.match(/^Standard\s*<table>([\s\S]*?)<\/table>/m)?.[1];
    if (!table) return [];
    const rows=[...table.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(row=>
      [...row[1].matchAll(/<t[hd]>([\s\S]*?)<\/t[hd]>/g)].map(cell=>cell[1].trim()));
    if (rows[0]?.[2]!=='Paid Tier, per 1M tokens in USD') return [];
    const amount=label=>{
      const matches=rows.filter(r=>r[0]===label);
      if (matches.length!==1 || matches[0].length!==3) return null;
      const [price,...notes]=matches[0][2].split('\n');
      if (notes.some(line=>line.trim() && !line.startsWith('Implicit caching only'))) return null;
      return parsePrice(price.trim());
    };
    const input=amount('Input price'),output=amount('Output price (including thinking tokens)'),cacheRead=amount('Context caching price');
    return input && output && cacheRead ? [{...identity('google',model,'standard'),source,input,output,cacheRead}] : [];
  });
}

function parseOpenAI(doc, model) {
  const title=doc.match(/^# (.+)$/m)?.[1].trim().toLowerCase().replace(/\s+/g,'-');
  const section=doc.split(/^## Pricing\s*$/m)[1]?.split(/^## /m)[0];
  const table=section?.split(/^### Text tokens\s*$/m)[1]?.split(/^### /m)[0];
  if (title!==model || !table) return [];
  // Older pages keep thresholds with the table. Newer pages give them
  // their own heading. Never read price rows from other modalities.
  const notes=section.split(/^### Pricing notes\s*$/m);
  if (notes.length>2) return [];
  const body=table+'\n'+(notes[1]?.split(/^### /m)[0]??'');
  const rows=[...table.matchAll(/^\| (Input|Cached input|Cache writes|Output) \| (\$[0-9.]+) \| 1M tokens \|\s*$/gm)];
  const amounts=new Map(rows.map(([,label,amount])=>[label,parsePrice(amount)]));
  const input=amounts.get('Input'), output=amounts.get('Output'), cacheRead=amounts.get('Cached input');
  if (!input || !output || !cacheRead || rows.length!==amounts.size) return [];
  const context=body.split('\n').filter(line=>/>\s*272K|more than 272K input tokens|above [\d,]+ input tokens/i.test(line));
  if (context.length!==1) return [];
  const note=context[0];
  const scaled=/more than 272K input tokens/i.test(note) &&
    /(?:input and cache rates double|2x input and cache rates)/i.test(note) &&
    /1\.5(?:x| times).*?(?:output|short-context rate)/i.test(note) && /full request/i.test(note);
  // Newer pages list the actual long-context amounts. They need not be
  // multiples of the short prices, and an unknown threshold is not a match.
  const listed=note.match(/above 272,?000 input tokens, long-context rates apply to the entire request\.\s+standard input costs (\$[\d.]+), cached input costs (\$[\d.]+), and output costs (\$[\d.]+) per million tokens\b/i);
  if (!scaled && !listed) return [];
  const scale = (value,n,d=1n) => {
    const [m,places]=decimal(value);
    return d===2n ? decimalText([m*n*5n,places+1]) : decimalText([m*n,places]);
  };
  const long=listed ? listed.slice(1).map(parsePrice) : [scale(input,2n),scale(cacheRead,2n),scale(output,3n,2n)];
  if (long.some(value=>value==null)) return [];
  const prices=textRates(model,[input,cacheRead,output],long);
  const cacheWrite=amounts.get('Cache writes');
  const addWrite=(base,cacheCondition,amount)=>{
    if(amount) prices.push({...base,writeMode:'exclusive',cacheCondition,cacheWrite:amount});
  };
  if (cacheWrite && /cache(?:-| )write prices?(?: shown)? (?:is for|use|covers) 30[- ]minute/i.test(body)) {
    addWrite(prices[0],'30m',cacheWrite);
    if (scaled) addWrite(prices[1],'30m',scale(cacheWrite,2n));
  }
  const twelve=body.match(/12-hour cache write costs (\$[0-9.]+) per million tokens for short-context requests at Standard pricing/i)?.[1];
  addWrite(prices[0],'12h',parsePrice(twelve));
  const longWrites=listed && note.match(/cache writes cost (\$[\d.]+) for 30 minutes or (\$[\d.]+) for 12 hours per million tokens\b/i);
  if (longWrites) {
    addWrite(prices[1],'30m',parsePrice(longWrites[1]));
    addWrite(prices[1],'12h',parsePrice(longWrites[2]));
  }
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
    {provider:'google',models:bundledGeminiRates.map(r=>r.model),url:google,mime:/^text\/markdown\b/i,parse:parseGemini},
  ];
  return Promise.all(targets.map(async ({provider,models,url,mime,parse})=>{
    const source={provider,models,url};
    try {
      const response=await fetchPage(url,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000),
        ...(url===google?{headers:{Accept:'text/markdown'}}:{})});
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
