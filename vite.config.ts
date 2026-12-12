import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { translate } from './scripts/localize.mjs';

export default defineConfig(({mode})=>{
  const english=mode==='english';
  const file=english?readFileSync(new URL('./ui/en.tsv',import.meta.url),'utf8'):'';
  const dictionary=Object.fromEntries(file.split(/\r?\n/).filter(Boolean).map(line=>line.split('|')));
  return {
    base:'./',
    publicDir:false,
    plugins:english?[{
      name:'english-interface',
      enforce:'pre',
      transformIndexHtml:html=>html.replace('lang="zh-CN"','lang="en-US"'),
      transform:(source,id)=>/[\\/]ui[\\/][^\\/]+\.tsx?$/.test(id)?translate(source,id,dictionary):null,
    }]:[],
    // Emit local font files even for small subsets. The renderer only permits same-origin fonts.
    build:{assetsInlineLimit:0,outDir:english?'dist/en':'dist',sourcemap:false,target:'es2022',chunkSizeWarningLimit:700},
  };
});
