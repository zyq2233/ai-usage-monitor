import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseSync } from 'vite';

const han=/\p{Script=Han}/u;
const normalized=value=>value.trim().replace(/\s+/g,' ');
const same=new Set(['简体中文']);

export function messages(source, filename) {
  const {program,errors}=parseSync(filename,source);
  if(errors.length)throw new Error('Could not parse '+filename);
  const found=[];
  function visit(value) {
    if (!value || typeof value!=='object') return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (value.type==='TemplateLiteral') {
      const key=normalized(value.quasis.map((part,i)=>part.value.cooked+(i<value.expressions.length?'{'+i+'}':'')).join(''));
      if (han.test(key)) found.push({value,key});
      value.expressions.forEach(visit);
      return;
    }
    if (['Literal','JSXText'].includes(value.type) && typeof value.value==='string') {
      const key=normalized(value.value);
      if (han.test(key) && !same.has(key)) found.push({value,key});
      return;
    }
    Object.values(value).forEach(visit);
  }
  visit(program);
  return found;
}

export function translate(source, filename, dictionary) {
  const entries=messages(source,filename);
  const missing=[...new Set(entries.filter(entry=>!Object.hasOwn(dictionary,entry.key)).map(entry=>entry.key))];
  if(missing.length)throw new Error(basename(filename)+' has untranslated text: '+missing.join(' | '));
  function render(start,end,parent) {
    const nested=entries.filter(({value})=>value.start>=start && value.end<=end &&
      value!==parent && !entries.some(other=>other.value!==parent && other.value!==value &&
        other.value.start>=start && other.value.end<=end && other.value.start<=value.start && other.value.end>=value.end))
      .sort((a,b)=>a.value.start-b.value.start);
    let output='', cursor=start;
    for(const {value,key} of nested) {
      output+=source.slice(cursor,value.start);
      const text=dictionary[key];
      if(value.type==='JSXText') {
        const leading=value.raw.match(/^\s*/)?.[0]??'', trailing=value.raw.match(/\s*$/)?.[0]??'';
        output+='{'+JSON.stringify((leading.includes('\n')?'':leading)+text+(trailing.includes('\n')?'':trailing))+'}';
      } else if(value.type==='TemplateLiteral') {
        const parts=text.split(/\{(\d+)\}/);
        const used=parts.filter((_,i)=>i%2===1).map(Number);
        if(used.length!==value.expressions.length || used.some(i=>i>=value.expressions.length) ||
           new Set(used).size!==value.expressions.length)
          throw new Error('Invalid placeholders for '+key);
        output+='('+parts.map((part,i)=>{
          if(i%2===0)return JSON.stringify(part);
          const expr=value.expressions[Number(part)];
          return 'String('+render(expr.start,expr.end,value)+')';
        }).join('+')+')';
      } else {
        const leading=value.value.match(/^\s*/)?.[0]??'', trailing=value.value.match(/\s*$/)?.[0]??'';
        output+=JSON.stringify(leading+text+trailing);
      }
      cursor=value.end;
    }
    return output+source.slice(cursor,end);
  }
  return render(0,source.length,null);
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  for(const file of process.argv.slice(2)){
    console.log('\n'+file);
    for(const key of new Set(messages(readFileSync(file,'utf8'),file).map(m=>m.key)))console.log(key);
  }
}
