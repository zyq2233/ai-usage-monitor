import { useEffect, useRef, useState, type ReactNode } from 'react'
import { init, use, type EChartsCoreOption as EChartsOption, type EChartsType } from 'echarts/core'
import { BarChart, LineChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { ChartNoAxesColumn, ChevronRight } from 'lucide-react'
import { exact, percent, token, type Filter, type Group, type Metric, type Trend } from './types'

import { uiLocale } from './locale'

use([BarChart,LineChart,GridComponent,LegendComponent,TooltipComponent,DataZoomComponent,CanvasRenderer])
const blank = (text = '当前筛选范围内没有可绘制的记录') => <div className="plot-blank"><ChartNoAxesColumn size={24}/><span>{text}</span></div>
const compactAxis=new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1})
const pretty=(value:number)=>compactAxis.format(value)
const graphFont='"Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", sans-serif'
function chartTheme() {
  const root=getComputedStyle(document.documentElement)
  const color=(name:string)=>root.getPropertyValue('--'+name).trim()
  const palette=['accent-chart','second','third','fourth','fifth','sixth','seventh','muted'].map(color)
  return {palette,text:color('text'),surface:color('raised'),border:color('stroke'),muted:color('muted'),grid:color('grid')}
}

export function Panel({title,actions,children,className=''}:{title:string;actions?:ReactNode;children:ReactNode;className?:string}) {
  return <section className={'panel '+className}><div className="panel-head">
    <h2>{title}</h2>{actions&&<div className="panel-actions">{actions}</div>}</div>{children}</section>
}
type Card = {label:string; value:ReactNode; note?:ReactNode; onClick?:()=>void; fullValue?:string;active?:boolean}
export function Cards({cards}: {cards:Card[]}) {
  return <div className={'stats-grid count-'+cards.length}>{cards.map(({label,value,note,onClick,fullValue,active})=>{
    const title=fullValue??(typeof value==='string'?value:undefined)
    const content = <><span className="stat-label">{label}</span>
      <span className={'stat-value'+(typeof value==='string'&&value.length>12?' long':'')} title={title}>{value}</span>
      {note!=null&&<span className="stat-note">{note}</span>}</>
    return onClick ? <button type="button" key={label} className="stat" aria-pressed={active} onClick={onClick}>{content}</button>
      : <div className="stat" key={label}>{content}</div>
  })}</div>
}
export function tokenCards(data:Metric,compact:boolean,follow:()=>void) {
  return [
    {label:'总 Token',value:token(data.total,compact),note:data.known.total?`${exact(data.known.total)} 条有总量`:'总量未记录',onClick:follow},
    {label:'输入 Token',value:token(data.input,compact),note:'含已归属的缓存输入',onClick:follow},
    {label:'输出 Token',value:token(data.output,compact),note:'含已归属的推理输出',onClick:follow},
    {label:'缓存读取',value:token(data.cache_read,compact),note:`${exact(data.cacheSamples)} 条命中率样本`},
    {label:'缓存写入',value:token(data.cache_write,compact),note:`${exact(data.known.cache_write??0)} 条有字段`},
    {label:'加权命中率',value:percent(data.cacheRate),note:'按样本总输入加权'},
  ]
}

export type Column<Row> = {key:string; label:string; numeric?:boolean; cell:(row:Row,index:number)=>ReactNode}
export function DataTable<Row>({rows,columns,onPick,sort,onSort,empty='当前范围没有记录',selected,rowKey=(_row,index)=>String(index)}:
  {rows:Row[];columns:Column<Row>[];onPick?:(row:Row)=>void;sort?:{key:string;direction:string};
    onSort?:(key:string)=>void;empty?:string;selected?:string;rowKey?:(row:Row,index:number)=>string}) {
  return <div className="table-scroll"><table>
    <thead><tr>{columns.map(column=><th className={column.numeric?'number':''} key={column.key}
      aria-sort={sort?.key===column.key ? sort.direction==='asc'?'ascending':'descending':undefined}>
      {onSort?<button className="table-sort" onClick={()=>onSort(column.key)}>{column.label}{sort?.key===column.key?(sort.direction==='asc'?' ↑':' ↓'):''}</button>:column.label}
    </th>)}</tr></thead>
    <tbody>{rows.map((row,index)=>{
      const key=rowKey(row,index)
      return <tr key={key} className={key===selected?'selected':''} onClick={onPick?()=>onPick(row):undefined} tabIndex={onPick?0:undefined}
        onKeyDown={onPick?event=>{if(event.target===event.currentTarget&&(event.key==='Enter'||event.key===' ')){event.preventDefault();onPick(row)}}:undefined}>
        {columns.map(column=><td key={column.key} className={column.numeric?'number':''}>{column.cell(row,index)}</td>)}
      </tr>
    })}</tbody>
  </table>{!rows.length&&<div className="table-blank">{empty}</div>}</div>
}

export function GroupLabel({text}:{text:string}) {
  const [name,...source]=text.split(' · ')
  return <span className="group-label" title={text}><span>{name}</span>{source.length>0&&<small>{source.join(' · ')}</small>}</span>
}

export const groupsColumns:Column<Group>[] = [
  {key:'rank',label:'#',cell:(_row,index)=><span className="rank">{index+1}</span>},
  {key:'name',label:'名称',cell:r=><GroupLabel text={r.label}/>},
  {key:'total',label:'总 Token',numeric:true,cell:r=>exact(r.total)},
  {key:'input',label:'输入',numeric:true,cell:r=>exact(r.input)},
  {key:'output',label:'输出',numeric:true,cell:r=>exact(r.output)},
  {key:'cache',label:'命中率',numeric:true,cell:r=>percent(r.cacheRate)},
]
export const openButton = (label:string,click:()=>void) => <button className="text-button" onClick={click}>{label}<ChevronRight size={14}/></button>

export function Chart({option,height=188,onPick}:{option:EChartsOption;height?:number;onPick?:(index:number)=>void}) {
  const ref = useRef<HTMLDivElement>(null)
  const chart = useRef<EChartsType|null>(null)
  useEffect(()=>{
    if(!ref.current)return
    const instance=init(ref.current,undefined,{renderer:'canvas',devicePixelRatio:Math.max(2,Math.min(window.devicePixelRatio,3))})
    chart.current=instance
    const resize=new ResizeObserver(()=>instance.resize())
    resize.observe(ref.current)
    return ()=>{resize.disconnect();instance.dispose();chart.current=null}
  },[])
  useEffect(()=>{
    const instance=chart.current
    if(!instance)return
    instance.setOption(option,{replaceMerge:['series','legend','dataZoom']})
    if(!onPick)return
    // Pick the column under the pointer, even when the line has no visible markers.
    const pick=({offsetX,offsetY}:{offsetX:number;offsetY:number})=>{
      if(!instance.containPixel({gridIndex:0},[offsetX,offsetY]))return
      const index=instance.convertFromPixel({xAxisIndex:0},offsetX)
      if(typeof index==='number'&&Number.isInteger(index)&&index>=0)onPick(index)
    }
    const canvas=instance.getZr()
    canvas.on('click',pick)
    return ()=>{canvas.off('click',pick)}
  },[option,onPick])
  return <div className="chart" style={{height}} ref={ref} aria-label="交互图表"/>
}

export type Series = {name:string;values:(number|string|null)[];kind?:'line'|'bar';dashed?:boolean;area?:boolean}
type PlotProps={
  series:Series[];height?:number;zoom?:boolean;onPick?:(index:number)=>void;empty?:string;hero?:boolean;unit?:string
}
export function Plot({labels,series,height,zoom=false,onPick,empty,hero=false,unit=''}:PlotProps&{labels:string[]}) {
  if (!labels.length || !series.some(s=>s.values.some(v=>v!=null))) return blank(empty)
  const theme=chartTheme()
  const legend=series.length>1
  const slider=zoom&&labels.length>10
  const bars=series.some(s=>s.kind==='bar')
  const axis={fontFamily:graphFont,fontSize:12,color:theme.muted,hideOverlap:true,margin:12}
  const data = series.map((s,index)=>{
    const ink=theme.palette[index%theme.palette.length]
    const type=s.kind??'line'
    return {
      name:s.name,type,data:s.values.map(value=>value==null?null:Number(value)),
      emphasis:{focus:'series',scale:1.6},
      ...(type==='bar'?{barMaxWidth:hero?44:28,barWidth:series.length===1?'56%':undefined,itemStyle:{color:ink,borderRadius:[3,3,0,0]}}:{
        lineStyle:{width:hero?2.8:2,type:s.dashed?'dashed':'solid',cap:'round'},
        symbol:'circle',showSymbol:true,symbolSize:(_:number,p:{dataIndex:number})=>
          s.values.length<6||(s.values[p.dataIndex-1]==null&&s.values[p.dataIndex+1]==null)?(hero?7:5):0,smooth:0.22,smoothMonotone:'x',
        itemStyle:{color:ink,borderColor:theme.surface,borderWidth:1.5},
        areaStyle:s.area?{color:{type:'linear',x:0,y:0,x2:0,y2:1,colorStops:[
          {offset:0,color:ink+(hero?'50':'2c')},{offset:1,color:ink+'03'}]}}:undefined,
      }),
    }
  })
  const option = {
    animation:false,color:theme.palette,backgroundColor:'transparent',textStyle:{fontFamily:graphFont},
    grid:{left:54,right:24,top:legend?48:18,bottom:slider?55:38},
    legend:legend?{data:series.map(s=>s.name),textStyle:{color:theme.muted,fontSize:12,fontFamily:graphFont},
      left:14,top:5,itemWidth:10,itemHeight:8,itemGap:20,icon:'roundRect',type:'scroll',pageTextStyle:{color:theme.text}}:undefined,
    tooltip:{trigger:'axis',renderMode:'richText',confine:true,transitionDuration:0,backgroundColor:theme.surface,
      padding:[10,14],borderColor:theme.border,borderWidth:1,textStyle:{color:theme.text,fontSize:12,lineHeight:22,fontFamily:graphFont},
      axisPointer:{type:bars?'shadow':'line',shadowStyle:{color:theme.palette[0]+'0e'},lineStyle:{color:theme.muted,type:'dashed'}},
      formatter:(raw:unknown)=>{
        const entries=raw as {name:string;seriesIndex:number;dataIndex:number;seriesName:string}[]
        return [entries[0]?.name,...entries.map(e=>`${e.seriesName}    ${exact(series[e.seriesIndex]?.values[e.dataIndex])}${unit}`)].filter(Boolean).join('\n')
      }},
    xAxis:{type:'category',data:labels,boundaryGap:bars,axisTick:{show:false},axisLine:{show:false},axisLabel:axis},
    yAxis:{type:'value',splitNumber:4,axisLine:{show:false},axisTick:{show:false},axisLabel:{...axis,formatter:(value:number)=>pretty(value)+unit},
      splitLine:{lineStyle:{color:theme.grid,type:'dashed',width:1}}},
    dataZoom:slider?[{type:'inside',zoomOnMouseWheel:'ctrl',moveOnMouseWheel:false},
      {type:'slider',height:12,bottom:5,showDetail:false,borderColor:'transparent',showDataShadow:false,
        backgroundColor:theme.grid,fillerColor:theme.palette[0]+'26',handleSize:12,brushSelect:false}]:undefined,
    series:data,
  } as EChartsOption
  return <Chart key={labels[0]+'|'+series.map(s=>s.name).join('|')} option={option} height={height} onPick={onPick}/>
}

// A break represents a run of missing buckets. Never draw a continuous line
// or synthesize zero usage for a period the source did not report.
export function TimePlot({rows,filter,series,onPick,...props}:PlotProps&{rows:{at:number}[];filter:Filter}) {
  if(!rows.length)return blank(props.empty)
  const custom=filter.granularity==='custom'
  const unit=custom?filter.unit:filter.granularity
  const minutes:Record<string,number>={minute:1,hour:60,day:1440,week:10080,month:44640,year:527040}
  const width=minutes[unit]*60000*(custom?filter.bucketSize:1)
  const span=rows.at(-1)!.at-rows[0].at
  const format=new Intl.DateTimeFormat(uiLocale,{timeZone:filter.zone,hourCycle:'h23',
    ...(unit==='hour'||unit==='minute'?
      {hour:'2-digit',minute:'2-digit',...(span>=86400000?{month:'2-digit',day:'2-digit'}:{})} as const:
      unit==='year'?{year:'numeric'}:unit==='month'?{year:'numeric',month:'short'}:
      {month:'short',day:'numeric',...(span>31536000000?{year:'2-digit' as const}:{})})})
  const source:number[]=[]
  for(let i=0;i<rows.length;i++){
    if(i>0&&rows[i].at-rows[i-1].at>width*1.5)source.push(-1)
    source.push(i)
  }
  const labels=source.map(i=>i<0?'…':format.format(rows[i].at))
  const values=source.length===rows.length?series:series.map(s=>({...s,values:source.map(i=>i<0?null:s.values[i])}))
  return <Plot {...props} labels={labels} series={values} onPick={onPick?i=>{if(source[i]>=0)onPick(source[i])}:undefined}/>
}

export function UsageTrend({rows,filter,onPick,kind='tokens',height,zoom=false}:{rows:Trend[];filter:Filter;
  onPick?:(time:number)=>void;kind?:'tokens'|'cache'|'rate'|'requests'|'input'|'output'|'read'|'write';height?:number;zoom?:boolean}) {
  const series:Series[]=kind==='input'||kind==='output'?[{name:kind==='input'?'输入':'输出',values:rows.map(r=>r[kind]),area:true}]:
    kind==='read'||kind==='write'?[{name:kind==='read'?'缓存读取':'缓存写入',values:rows.map(r=>kind==='read'?r.cache_read:r.cache_write),kind:'bar'}]:
    kind==='cache'?[{name:'缓存读取',values:rows.map(r=>r.cache_read),kind:'bar'},
    {name:'缓存写入',values:rows.map(r=>r.cache_write),kind:'bar'}]:kind==='rate'?
    [{name:'加权命中率 %',values:rows.map(r=>r.cacheRate),area:true}]:kind==='requests'?
    [{name:'请求级记录',values:rows.map(r=>r.requests),kind:'bar'}]:
    [{name:'总 Token',values:rows.map(r=>r.total),area:true},{name:'输入',values:rows.map(r=>r.input),kind:'bar'},
      {name:'输出',values:rows.map(r=>r.output),kind:'bar'}]
  return <TimePlot rows={rows} filter={filter} series={series} unit={kind==='rate'?'%':''} height={height} zoom={zoom} onPick={onPick?(i)=>onPick(rows[i].at):undefined}/>
}

type Slice={name:string;value:string|number|null}
export function Donut({entries,onPick,center,colorKeys,height=166}:{entries:Slice[];colorKeys?:string[];onPick?:(i:number)=>void;height?:number;center?:string}) {
  const [hover,setHover]=useState<number|null>(null)
  const positive=entries.map((e,i)=>({...e,original:i,amount:Number(e.value)})).filter(e=>e.amount>0)
  if(!positive.length)return blank()
  const sum=positive.reduce((total,row)=>total+row.amount,0)
  const palette=chartTheme().palette
  let cursor=0
  const parts=positive.map((row,i)=>{
    const share=100*row.amount/sum
    const gap=positive.length>1?Math.min(share*.2,.75):0
    const item={...row,offset:cursor+gap/2,share,gap,ink:colorKeys?'var(--'+colorKeys[row.original]+')':palette[i%palette.length]}
    cursor+=share
    return item
  })
  return <div className="donut" style={{minHeight:height}}>
    <div className="ring" aria-hidden="true">
      <svg viewBox="0 0 120 120">{parts.map((part,i)=>
        <circle key={i} cx="60" cy="60" r="49" fill="none" stroke={part.ink} pathLength={100}
          transform="rotate(-90 60 60)" strokeWidth={hover===i?17:14} opacity={hover==null||hover===i?1:.32}
          strokeDasharray={`${part.share-part.gap} 100`} strokeDashoffset={-part.offset}
          onMouseEnter={()=>setHover(i)} onMouseLeave={()=>setHover(null)}
          onClick={onPick?()=>onPick(part.original):undefined} style={{cursor:onPick?'pointer':'default'}}/>)}</svg>
      {center&&<strong>{hover!=null&&parts[hover]?parts[hover].share.toFixed(1)+'%':center}</strong>}
    </div>
    <div className="slice-list">{parts.map((part,i)=>{
      const content=<><i style={{background:part.ink}}/><span>{part.name}</span><b>{part.share.toFixed(1)}%</b></>
      const props={title:part.name+' · '+exact(part.value),onMouseEnter:()=>setHover(i),onMouseLeave:()=>setHover(null)}
      return onPick?<button key={i} {...props} onClick={()=>onPick(part.original)}>{content}</button>:<div key={i} {...props}>{content}</div>
    })}</div>
  </div>
}
export function Shares({rows,onPick}:{rows:Group[];onPick?:(row:Group)=>void}) {
  const max=rows[0]?.total?BigInt(rows[0].total):0n
  return rows.length ? <div className="shares">{rows.slice(0,8).map(r=><button key={r.key} className="share" onClick={onPick?()=>onPick(r):undefined} disabled={!onPick}>
    <span title={r.label}>{r.label}</span><span className="share-track"><i style={{width: max&&r.total?Number(100n*BigInt(r.total)/max)+'%':'0%'}}/></span><strong>{exact(r.total)}</strong>
  </button>)}</div>:blank()
}
