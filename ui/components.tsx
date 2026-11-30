import { useEffect, useRef, type ReactNode } from 'react'
import { init, use, type EChartsCoreOption as EChartsOption, type EChartsType } from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { Activity, ArrowDownToLine, ArrowUpFromLine, Boxes, ChevronRight, CircleDot, Coins, Database, Layers, Zap, type LucideIcon } from 'lucide-react'
import { exact, percent, timeLabel, token, type Group, type Metric, type Trend } from './types'

use([BarChart,LineChart,PieChart,GridComponent,LegendComponent,TitleComponent,TooltipComponent,DataZoomComponent,CanvasRenderer])
const blank = (text = '当前筛选范围内没有可绘制的记录') => <div className="plot-blank"><span>{text}</span></div>
function chartTheme() {
  const root=getComputedStyle(document.documentElement)
  const color=(name:string)=>root.getPropertyValue('--'+name).trim()
  const text=color('text'), surface=color('surface'), border=color('strong-stroke'), accent=color('accent-chart')
  const selected=document.documentElement.dataset.accent
  const supporting=['teal','blue','green','amber','orchid','indigo','lime','slate'].filter(name=>name!==selected).slice(0,7)
  const palette=[accent,...supporting.map(name=>color('chart-'+name))]
  return {palette,text,surface,border,muted:color('text-soft'),zoomFill:accent+'33',
    axis:{axisLine:{lineStyle:{color:border}},axisLabel:{color:color('muted'),fontSize:10},splitLine:{lineStyle:{color:color('stroke')}}}}
}
const pretty = (value:number|string) => exact(typeof value==='number'&&Number.isFinite(value) ? Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:2}).format(value) : value)

export function Panel({title,icon:Icon,actions,children,className=''}:{title:string;icon?:LucideIcon;actions?:ReactNode;children:ReactNode;className?:string}) {
  return <section className={'panel '+className}><div className="panel-head"><h2>{Icon&&<Icon size={16}/>} {title}</h2>{actions&&<div className="panel-actions">{actions}</div>}</div>{children}</section>
}
type Card = {label:string; value:ReactNode; note?:ReactNode; icon?:LucideIcon; tone?:number; onClick?:()=>void; fullValue?:string}
export function Cards({cards}: {cards:Card[]}) {
  return <div className="stats-grid">{cards.map(({label,value,note,icon:Icon=Layers,tone=0,onClick,fullValue})=>{
    const content = <><span className={'stat-icon tone'+tone}><Icon size={19}/></span><div className="stat-body"><div className="stat-label">{label}</div><div className="stat-value" title={fullValue??(typeof value==='string'?value:undefined)}>{value}</div>{note!=null&&<div className="stat-note">{note}</div>}</div></>
    return onClick ? <button type="button" className="stat actionable" key={label} onClick={onClick}>{content}</button> : <div className="stat" key={label}>{content}</div>
  })}</div>
}
export function tokenCards(data:Metric,compact:boolean,follow:()=>void) {
  return [
    {label:'总 Token',value:token(data.total,compact),note:data.known.total?`${exact(data.known.total)} 条有总量`:'总量未记录',icon:Layers,onClick:follow},
    {label:'输入 Token',value:token(data.input,compact),note:'含已归属的缓存输入',icon:ArrowDownToLine,tone:1,onClick:follow},
    {label:'输出 Token',value:token(data.output,compact),note:'含已归属的推理输出',icon:ArrowUpFromLine,tone:2,onClick:follow},
    {label:'缓存读取',value:token(data.cache_read,compact),note:`${exact(data.cacheSamples)} 条命中率样本`,icon:Database,tone:3},
    {label:'加权命中率',value:percent(data.cacheRate),note:'按样本总输入加权',icon:Zap,tone:4},
  ]
}

export type Column<Row> = {key:string; label:string; numeric?:boolean; cell:(row:Row,index:number)=>ReactNode}
export function DataTable<Row>({rows,columns,onPick,sort,onSort,empty='当前范围没有记录',selected,rowKey=(row,index)=>String(index)}:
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
        onKeyDown={onPick?event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onPick(row)}}:undefined}>
        {columns.map(column=><td key={column.key} className={column.numeric?'number':''}>{column.cell(row,index)}</td>)}
      </tr>
    })}</tbody>
  </table>{!rows.length&&<div className="table-blank">{empty}</div>}</div>
}

export const groupsColumns:Column<Group>[] = [
  {key:'rank',label:'#',cell:(_row,index)=><span className="rank">{index+1}</span>},
  {key:'name',label:'名称',cell:r=>r.label},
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
    const instance=init(ref.current,undefined,{renderer:'canvas',devicePixelRatio:Math.min(window.devicePixelRatio,2)})
    chart.current=instance
    const resize=new ResizeObserver(()=>instance.resize())
    resize.observe(ref.current)
    return ()=>{resize.disconnect();instance.dispose();chart.current=null}
  },[])
  useEffect(()=>{
    const instance=chart.current
    if(!instance)return
    instance.setOption(option,{notMerge:true})
    instance.off('click')
    if(onPick)instance.on('click',event=>onPick(event.dataIndex))
  },[option,onPick])
  return <div className="chart" style={{height}} ref={ref} aria-label="交互图表"/>
}

type Series = {name:string;values:(number|string|null)[];kind?:'line'|'bar';dashed?:boolean;area?:boolean}
export function Plot({labels,series,height,zoom=false,onPick,empty}:{labels:string[];series:Series[];height?:number;zoom?:boolean;onPick?:(index:number)=>void;empty?:string}) {
  if (!labels.length || !series.some(s=>s.values.some(v=>v!=null))) return blank(empty)
  const theme=chartTheme()
  const data = series.map(s=>({
    name:s.name,type:s.kind ?? 'line',data:s.values.map(value=>value==null ? null : Number(value)),symbol:s.values.length<45?'circle':'none',
    ...(s.kind==='bar'?{barMaxWidth:22,itemStyle:{borderRadius:[2,2,0,0]}}:{lineStyle:{width:2,type:s.dashed?'dashed':'solid'},symbolSize:5,smooth:false,areaStyle:s.area?{opacity:.15}:undefined}),
  }))
  const option = {
    animation:false,color:theme.palette,backgroundColor:'transparent',
    grid:{left:52,right:16,top:34,bottom:zoom?38:27},
    legend:{data:series.map(s=>s.name),textStyle:{color:theme.muted,fontSize:10},right:11,top:3,itemWidth:10,itemHeight:7,type:'scroll'},
    tooltip:{trigger:'axis',renderMode:'richText',backgroundColor:theme.surface,borderColor:theme.border,textStyle:{color:theme.text},
      formatter:(raw:unknown)=>{
        const entries=raw as {name:string;seriesIndex:number;dataIndex:number;seriesName:string}[]
        return [entries[0]?.name,...entries.map(e=>`${e.seriesName}  ${exact(series[e.seriesIndex]?.values[e.dataIndex])}`)].filter(Boolean).join('\n')
      }},
    xAxis:{type:'category',data:labels,boundaryGap:series.some(s=>s.kind==='bar'),...theme.axis},
    yAxis:{type:'value',...theme.axis,axisLabel:{...theme.axis.axisLabel, formatter:pretty}},
    dataZoom:zoom&&labels.length>5?[{type:'inside'},{type:'slider',showDetail:false,height:10,bottom:5,borderColor:theme.border,fillerColor:theme.zoomFill,handleSize:7}]:undefined,
    series:data,
  } as EChartsOption
  return <Chart option={option} height={height} onPick={onPick}/>
}

export function UsageTrend({rows,zone,onPick,kind='tokens',height,zoom=false}:{rows:Trend[];zone:string;
  onPick?:(time:number)=>void;kind?:'tokens'|'cache'|'rate'|'requests';height?:number;zoom?:boolean}) {
  const labels=rows.map(row=>timeLabel(row.at,zone))
  const series:Series[]=kind==='cache'?[{name:'缓存读取',values:rows.map(r=>r.cache_read),kind:'bar'},
    {name:'缓存写入',values:rows.map(r=>r.cache_write),kind:'bar'}]:kind==='rate'?
    [{name:'加权命中率 %',values:rows.map(r=>r.cacheRate),area:true}]:kind==='requests'?
    [{name:'请求级记录',values:rows.map(r=>r.requests),kind:'bar'}]:
    [{name:'总 Token',values:rows.map(r=>r.total),area:true},{name:'输入',values:rows.map(r=>r.input),kind:'bar'},
      {name:'输出',values:rows.map(r=>r.output),kind:'bar'}]
  return <Plot labels={labels} series={series} height={height} zoom={zoom} onPick={onPick?(i)=>onPick(rows[i].at):undefined}/>
}

export function Donut({entries,onPick,height=166,center}:{entries:{name:string;value:string|number|null}[];onPick?:(i:number)=>void;height?:number;center?:string}) {
  const visible=entries.map((e,i)=>({...e,original:i})).filter(e=>e.value!=null&&Number(e.value)>0).slice(0,8)
  if(!visible.length)return blank()
  const theme=chartTheme()
  const option = {animation:false,color:theme.palette,backgroundColor:'transparent',
    tooltip:{trigger:'item',renderMode:'richText',backgroundColor:theme.surface,borderColor:theme.border,textStyle:{color:theme.text},
      formatter:(p:unknown)=>{const item=p as {dataIndex:number;percent:number};const row=visible[item.dataIndex];return `${row.name}  ${exact(row.value)}  (${item.percent}%)`}},
    title:center?{text:center,left:'22%',top:'middle',textAlign:'center',textStyle:{color:theme.text,fontSize:12}}:undefined,
    legend:{orient:'vertical',right:4,top:'middle',icon:'roundRect',itemWidth:8,itemHeight:8,textStyle:{color:theme.muted,fontSize:10},
      formatter:(name:string)=>{ const value=visible.find(item=>item.name===name)?.value; return name+'   '+pretty(value??'') }},
    series:[{type:'pie',center:['22%','50%'],radius:['48%','75%'],label:{show:false},itemStyle:{borderColor:theme.surface,borderWidth:2},
      data:visible.map(e=>({name:e.name,value:Number(e.value)}))}],
  } as EChartsOption
  return <Chart option={option} height={height} onPick={onPick?(i)=>onPick(visible[i].original):undefined}/>
}
export function Shares({rows,onPick}:{rows:Group[];onPick?:(row:Group)=>void}) {
  const max=rows[0]?.total?BigInt(rows[0].total):0n
  return rows.length ? <div className="shares">{rows.slice(0,8).map(r=><button key={r.key} className="share" onClick={onPick?()=>onPick(r):undefined} disabled={!onPick}>
    <span title={r.label}>{r.label}</span><span className="share-track"><i style={{width: max&&r.total?Number(100n*BigInt(r.total)/max)+'%':'0%'}}/></span><strong>{exact(r.total)}</strong>
  </button>)}</div>:blank()
}
export const icons={Activity,Boxes,CircleDot,Coins,Database,Layers,Zap}
