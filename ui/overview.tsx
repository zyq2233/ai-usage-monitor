import { useState } from 'react'
import { DataTable, Donut, Panel, TimePlot, UsageTrend, openButton, type Series } from './components'
import { exact, moneyLabel, percent, shortMoney, token, zh } from './types'
import { byModel, composition, groupDonut, MiniRecords, type PageProps } from './dataViews'
import { codexMetrics, requestMetrics, perfValue } from './performance'

function Sparkline({values}:{values:(number|string|null)[]}) {
  const step=Math.max(1,Math.ceil(values.length/60))
  const nums=values.filter((_,i)=>!(i%step)||i===values.length-1).map(v=>v==null?null:Number(v))
  const valid=nums.filter((v):v is number=>v!=null)
  if(valid.length<3)return null
  const low=Math.min(...valid),diff=Math.max(...valid)-low
  if(!diff)return null
  const points=nums.map((v,i)=>v==null?'':((i===0||nums[i-1]==null)?'M':'L')+(1+i*86/(nums.length-1)).toFixed(1)+','+(29-26*(v-low)/diff).toFixed(1)).join(' ')
  return <svg className="spark" viewBox="0 0 88 32" aria-hidden="true">
    <path d={points} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6"/>
  </svg>
}

function OverviewKpis({data,info,go}:PageProps) {
  const {summary:s,trends}=data
  const money=data.money.find(m=>m.kind==='reference'&&m.currency==='USD')
  const compact=info.preferences.tokenUnit==='compact'
  const items=[
    {label:'输入 Token',value:token(s.input,compact),exact:exact(s.input),values:trends.map(r=>r.input),go:()=>go('usage')},
    {label:'输出 Token',value:token(s.output,compact),exact:exact(s.output),values:trends.map(r=>r.output),go:()=>go('usage')},
    {label:'缓存命中率',value:percent(s.cacheRate),exact:`${exact(s.cacheSamples)} 条命中率样本`,values:trends.map(r=>r.cacheRate),go:()=>go('cache')},
    {label:'参考 API 等价值',value:shortMoney(money),exact:moneyLabel(money)+' · '+exact(money?.records??0)+' / '+exact(s.records),
      values:data.moneyTrend.map(r=>r.values.find(v=>v.kind==='reference'&&v.currency==='USD')?.amount??null),go:()=>go('cost')},
  ]
  return <div className="kpis">{items.map(item=><button key={item.label} onClick={item.go} title={item.exact}>
    <div><span>{item.label}</span><strong className={item.value.length>13?'long':''}>{item.value}</strong></div><Sparkline values={item.values}/>
  </button>)}</div>
}

const modes=[['total','总量'],['input','输入'],['output','输出']] as const
function OverviewTrend({data,filter,info,go}:PageProps) {
  const [field,setField]=useState<'total'|'input'|'output'>('total')
  const rows=data.trends, total=data.summary[field]
  const last=data.previous?.summary[field]
  const diff=last&&BigInt(last)>0n&&total?Number((BigInt(total)-BigInt(last))*1000n/BigInt(last))/10:null
  const value=token(total,info.preferences.tokenUnit==='compact')
  const series:Series[]=[{name:zh(field),values:rows.map(row=>row[field]),area:true,kind:rows.length<5?'bar':'line'}]
  return <Panel title="用量趋势" className="overview-trend" actions={
    <div className="segmented trend-switch">{modes.map(([key,label])=>
      <button key={key} className={field===key?'active':''} aria-pressed={field===key} onClick={()=>setField(key)}>{label}</button>)}</div>}>
    <div className="lead-amount">
      <button title={exact(total)} onClick={()=>go('usage')} className={value.length>14?'smaller':''}>{value}</button><span>Token</span>
      {diff!=null&&<span className="delta" title={'前期 '+exact(last)+' Token'}><b>{diff>0?'↗ ':diff<0?'↘ ':''}{Math.abs(diff).toFixed(1)}%</b> {filter.preset==='today'?'较昨日同时段':'较前期'}</span>}
    </div>
    <TimePlot hero zoom={rows.length>60} rows={rows} filter={filter} series={series} height={225}
      onPick={index=>go('records',{bucketAt:rows[index].at})}/>
    <div className="lead-foot"><span>{exact(data.summary.records)} 条用量记录</span>
      <span>{exact(data.sessionCount)} 个会话</span>
      {data.summary.unallocated>0&&<span title="无时间记录计入总量，不分配到趋势图">{exact(data.summary.unallocated)} 条无时间</span>}
      <span className="spacer"/>{openButton('用量分析',()=>go('usage'))}
    </div>
  </Panel>
}

function Sources({data,info,go}:PageProps) {
  const rows=data.groups.harness, labels=Object.entries(info.harnesses)
  const sources=[...rows.map(r=>r.key),...labels.map(([id])=>id).filter(id=>!rows.some(row=>row.key===id))]
  return <Panel title="数据源分布" className="source-panel" actions={openButton('管理来源',()=>go('settings'))}>
    {!!rows.length&&<Donut entries={groupDonut(rows)} colorKeys={rows.map(r=>r.key)} height={166} center={token(data.summary.total,true)} onPick={i=>go('usage',{harness:rows[i].key})}/>}
    <div className="source-list">{sources.map(key=>{
      const item=rows.find(r=>r.key===key)
      const matches=info.sources.filter(s=>s.harness===key)
      const status=matches.find(s=>s.enabled&&s.status!=='available')?.status??matches.find(s=>s.enabled)?.status??(matches.length?'disabled':'')
      const state=status?zh(status):'未配置'
      const share=item?.total!=null&&data.summary.total&&BigInt(data.summary.total)>0n?
        (Number(BigInt(item.total)*1000n/BigInt(data.summary.total))/10).toFixed(1)+'%':'—'
      return <button key={key} className={'source-row '+(!item?'inactive':'')} onClick={()=>go(item?'usage':'settings',item?{harness:key}:undefined)}
        title={(info.harnesses[key]??key)+' · '+state}>
        <span className={'source-dot '+key}/><span>{info.harnesses[key]??key}</span>
        <span className={'health '+status} aria-label={state}><i/></span>
        <b>{item?exact(item.total):state}</b><small>{share}</small>
      </button>
    })}</div>
  </Panel>
}

function Rankings({data,go}:PageProps) {
  const [dimension,setDimension]=useState<'model'|'project'|'session'>('model')
  const options=[['model','模型'],['project','项目'],['session','会话']] as const
  const total=BigInt(data.summary.total??0)
  return <Panel title="用量排行" className="rankings" actions={<div className="segmented">{options.map(([key,title])=>
    <button className={key===dimension?'active':''} aria-pressed={key===dimension} key={key} onClick={()=>setDimension(key)}>{title}</button>)}</div>}>
    <div className="ranking-list">
      {!data.groups[dimension].length&&<div className="table-blank">当前范围没有记录</div>}
      {data.groups[dimension].slice(0,6).map((row,i)=>{
        const percent=total&&row.total!=null?Number(BigInt(row.total)*1000n/total)/10:null
        const [label,provider]=dimension==='model'?row.label.split(' · '):[row.label]
        return <button key={row.key} title={row.label} onClick={()=>dimension==='model'?byModel(go,row):
          go(dimension==='project'?'sessions':'records',{[dimension]:row.key})}>
          <small>{String(i+1).padStart(2,'0')}</small><span className="rank-name">{label} {provider&&<small>{provider}</small>}</span>
          <span className="rank-bar"><i style={{width:(percent??0)+'%'}}/></span>
          <b>{exact(row.total)}</b><small>{percent==null?'—':percent.toFixed(1)+'%'}</small>
        </button>
      })}
    </div>
  </Panel>
}

function PerformanceSummary({data,go,filter,info}:PageProps) {
  const [picked,pick]=useState('')
  const tools=Object.keys(data.byTool).filter(id=>Object.values(data.byTool[id]).some(sample=>sample.n)).sort()
  const tool=tools.includes(picked)?picked:tools[0]
  const perf=data.byTool[tool]??data.performance
  const options=([
    {id:'codex',label:'Codex 轮次',metrics:codexMetrics},
    {id:'request',label:'请求级',metrics:requestMetrics},
    {id:'turn',label:'轮次耗时',metrics:['turn'] as const},
  ] as const).filter(option=>option.metrics.some(key=>perf[key].n)&&(option.id!=='turn'||perf.turn.n>perf.codexDuration.n))
  const [choice,setLevel]=useState('')
  const current=options.find(item=>item.id===choice)??options[0]
  if(!current)return <Panel title="性能摘要" actions={openButton('查看性能',()=>go('performance',{preset:filter.preset}))}>
    <div className="table-blank">当前用量记录没有可用的计时字段</div></Panel>
  const {id:level,metrics:keys}=current
  return <Panel title="性能摘要" className="perf-summary" actions={<>
      {tool&&<select aria-label="性能摘要来源" value={tool} onChange={e=>pick(e.target.value)}>{tools.map(id=><option key={id} value={id}>{info.harnesses[id]}</option>)}</select>}
      {openButton('查看性能',()=>go('performance',{preset:filter.preset,harness:tool??filter.harness}))}</>}>
    <div className="sub-tabs">{options.map(({id,label})=><button key={id} className={level===id?'active':''}
      onClick={()=>setLevel(id)}>{label}</button>)}</div>
    <DataTable rows={keys.map((key,i)=>({key,sample:perf[key],label:['耗时','首 Token','输出 TPS'][i]}))}
      columns={[
        {key:'label',label:'指标',cell:r=>r.label},
        {key:'mean',label:'均值',numeric:true,cell:r=>perfValue(r.key,r.sample.mean)},
        {key:'p50',label:'P50',numeric:true,cell:r=>perfValue(r.key,r.sample.p50)},
        {key:'n',label:'样本',numeric:true,cell:r=>exact(r.sample.n)},
      ]} rowKey={r=>r.key}/>
    <div className="panel-body muted">{level!=='request'?'轮次耗时含工具执行，输出速度只计有效生成时间。':'请求计时只使用同一请求的时间记录。'}</div>
  </Panel>
}

export function Overview(props:PageProps) {
  const {data,filter,go}=props
  if(!data.summary.records)return <div className="empty-overview"><Sources {...props}/></div>
  return <>
    <div className="grid lead-grid"><OverviewTrend {...props}/><Sources {...props}/></div>
    <OverviewKpis {...props}/>
    <div className="grid overview-bottom"><Rankings {...props}/><PerformanceSummary {...props}/></div>
    <div className="grid overview-bottom">
      <Panel title="缓存命中率趋势" actions={openButton('查看缓存',()=>go('cache'))}>
        <UsageTrend rows={data.trends} filter={filter} kind="rate" height={188}/></Panel>
      <Panel title="Token 构成"><Donut entries={composition(data)} height={188}/></Panel>
    </div>
    <Panel title="最近用量记录" actions={openButton('查看日志',()=>go('records'))}><MiniRecords {...props}/></Panel>
  </>
}
