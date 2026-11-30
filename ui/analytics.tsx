import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { uiLocale } from './locale'
import { Activity, BarChart3, ChartLine, Coins, Database, Download, Folder, Layers, List, Search, Zap } from 'lucide-react'
import { Cards, DataTable, Donut, Panel, Plot, Shares, UsageTrend, groupsColumns, openButton, tokenCards, type Column } from './components'
import { exact, moneyLabel, percent, seconds, timeLabel, token, zh, errorText, invoke, type Config, type Dashboard, type Filter, type Navigate,
  type Group, type Money, type Payment, type Performance, type Sample, type Usage, type RecordResult, type SessionResult, type TimingBackfill } from './types'

export type PageProps = {
  info:Config; data:Dashboard; filter:Filter; change:(patch:Partial<Filter>)=>void; go:Navigate
  action:<T,>(name:string,input?:unknown)=>Promise<T|undefined>
  revision:number; detail:(row:Usage)=>void; timingBusy?:boolean
}
const byModel = (go:Navigate,row:Group) => go('records',{models:[row.key]})
const groupDonut = (group:Group[]) => group.map(row=>({name:row.label,value:row.total}))
const recordColumns = (zone:string):Column<Usage>[]=>[
  {key:'status',label:'状态',cell:r=><span className={'record-status '+r.status}><i/>{zh(r.status)}</span>},
  {key:'at',label:'时间',cell:r=>timeLabel(r.at,zone)},
  {key:'harness',label:'Harness',cell:r=><span className={'harness '+r.harness}>{zh(r.harness)}</span>},
  {key:'model',label:'模型',cell:r=>r.model??'未知'},
  {key:'grain',label:'粒度',cell:r=>zh(r.grain)},
  {key:'input',label:'输入 Token',numeric:true,cell:r=>exact(r.input)},
  {key:'cache_read',label:'缓存读取',numeric:true,cell:r=>exact(r.cache_read)},
  {key:'output',label:'输出 Token',numeric:true,cell:r=>exact(r.output)},
  {key:'duration',label:'耗时',numeric:true,cell:r=>seconds(r.duration)},
]

function useRows(filter:Filter,revision:number,params:Record<string,unknown>) {
  const key=JSON.stringify({...filter,...params})
  const [state,setState]=useState<{data?:RecordResult;error?:string;loading?:boolean}>({loading:true})
  useEffect(()=>{
    let active=true
    setState(prior=>({...prior,loading:true,error:undefined}))
    invoke<RecordResult>('records',JSON.parse(key)).then(data=>{if(active)setState({data})},
      error=>{if(active)setState({error:errorText(error)})})
    return ()=>{active=false}
  },[key,revision])
  return state
}

function MiniRecords({filter,revision,detail,slow=false,count=5}:Pick<PageProps,'filter'|'revision'|'detail'> & {slow?:boolean;count?:number}) {
  const rows = useRows(filter,revision,{size:count,sort:slow?'duration':'at'})
  if (rows.error) return <div className="inline-error">{rows.error}</div>
  if (!rows.data && rows.loading) return <div className="table-blank">正在读取记录…</div>
  const data=(rows.data?.rows??[]).filter(row=>!slow||row.duration!=null)
  const columns = recordColumns(filter.zone).filter(c=>!['cache_read','status'].includes(c.key))
  return <DataTable rows={data} columns={columns} onPick={detail} rowKey={row=>row.id} empty={slow?'所选范围未记录可用耗时':'当前范围没有记录'}/>
}

function composition(data:Dashboard) {
  const {summary:s}=data
  if (s.total==null || s.known.input!==s.known.total || s.known.output!==s.known.total) return []
  const input = s.cacheSamples===s.known.total && s.cache_read!=null ?
    [{name:'输入（其余）',value:String(BigInt(s.input??0)-BigInt(s.cache_read))},{name:'缓存读取',value:s.cache_read}] :
    [{name:'输入（含缓存）',value:s.input}]
  const output = s.known.reasoning===s.known.total && s.reasoning!=null ?
    [{name:'输出（非推理）',value:String(BigInt(s.output??0)-BigInt(s.reasoning))},{name:'推理输出',value:s.reasoning}] :
    [{name:'输出（含推理）',value:s.output}]
  return [...input,...output]
}
const shortMoney=(value:Money|undefined)=>value?value.currency+' '+value.amount.replace(/(\.\d{2})\d+$/,'$1'):'未记录'
function UsageGroupPanel({rows,title,go,by='model',short=false}:{rows:Group[];title:string;go:Navigate;by?:'model'|'session'|'project'|'harness';short?:boolean}) {
  const columns = short ? groupsColumns.filter(col=>['rank','name','total'].includes(col.key)) : groupsColumns
  return <Panel title={title} icon={List}><DataTable rows={rows.slice(0,short?6:10)} columns={columns}
    rowKey={r=>r.key} onPick={row=>by==='model'?byModel(go,row):go(by==='project'?'sessions':'records',{[by]:row.key})}/></Panel>
}

export function Overview(props:PageProps) {
  const {data,info,filter,go}=props
  const stats=data.summary, perf=data.performance
  const money=data.money.find(m=>m.kind==='reference')
  const compact=info.preferences.tokenUnit==='compact'
  return <>
    <Cards cards={[...tokenCards(stats,compact,()=>go('usage')),
      {label:'请求平均输出吞吐',value:perf.throughput.mean==null?'未记录':exact(perf.throughput.mean)+' T/s',note:`${perf.throughput.n} 条样本`,icon:Activity,tone:1,onClick:()=>go('performance')},
      {label:'平均 TTFT',value:seconds(perf.ttft.mean),note:`${perf.ttft.n} 条样本`,icon:Activity,tone:1,onClick:()=>go('performance')},
      {label:'参考 API 等价值',value:shortMoney(money),fullValue:moneyLabel(money),note:`${data.coverage.reference} 条覆盖`,icon:Coins,tone:4,onClick:()=>go('cost')}]}/>
    <div className="grid wide-left">
      <Panel title="用量趋势" icon={ChartLine} actions={openButton('用量分析',()=>go('usage'))}><UsageTrend rows={data.trends} zone={filter.zone}
        onPick={bucketAt=>go('records',{bucketAt})} zoom height={165}/></Panel>
      <Panel title="Harness 用量分布" icon={Layers}><Donut entries={groupDonut(data.groups.harness)} onPick={i=>go('usage',{harness:data.groups.harness[i].key})}
        center={token(data.summary.total,true)} height={165}/></Panel>
    </div>
    <div className="grid three">
      <Panel title="Token 构成" icon={Layers}><Donut entries={composition(data)} height={150}/></Panel>
      <Panel title="缓存命中率趋势" icon={Database} actions={openButton('查看缓存',()=>go('cache'))}>
        <UsageTrend rows={data.trends} zone={filter.zone} kind="rate" height={150}/></Panel>
      <Panel title="性能摘要" icon={Activity} actions={openButton('查看性能',()=>go('performance'))}>
        <div className="mini-stats"><span>请求耗时 P50<strong>{seconds(perf.request.p50)}</strong></span><span>请求耗时 P95<strong>{seconds(perf.request.p95)}</strong></span>
          <span>轮次耗时 P50<strong>{seconds(perf.turn.p50)}</strong></span><span>已定位用量时间<strong>{exact(stats.timed)} 条</strong></span></div>
      </Panel>
    </div>
    <div className="grid three">
      <UsageGroupPanel rows={data.groups.model} title="模型排行" go={go} short/>
      <UsageGroupPanel rows={data.groups.project} title="项目排行" go={go} by="project" short/>
      <Panel title="来源健康" icon={Database} actions={openButton('管理来源',()=>go('settings'))}>
        <div className="source-health">{Object.entries(info.harnesses).map(([key,label])=>{
          const src=info.sources.filter(source=>source.harness===key)
          const status=src.length?src.find(s=>s.enabled)?.status??'disabled':''
          return <div key={key}><span>{label}</span><span className={'health '+status}><i/>{status?zh(status):'未配置'}</span></div>
        })}</div>
      </Panel>
    </div>
    <div className="grid">
      <UsageGroupPanel rows={data.groups.session} title="会话用量排行" by="session" go={go} short/>
      <Panel title="最近用量记录" icon={List} actions={openButton('查看日志',()=>go('records'))}><MiniRecords {...props}/></Panel>
    </div>
  </>
}

export function UsagePage(props:PageProps) {
  const {data,filter,go,action,info}=props
  const [group,setGroup]=useState<'time'|'harness'|'model'|'project'>('time')
  const [sort,setSort]=useState({key:'time',direction:'desc'})
  const [metric,setMetric]=useState<'tokens'|'cache'|'rate'|'requests'>('tokens')
  const trend=data.trends
  const compared=data.previous
  const comparison=useMemo(()=>{
    if (!compared || data.period.start==null) return []
    const elapsed=(p:number,base:number|null)=>p-(base??0)
    const points=new Set([...trend.map(r=>elapsed(r.at,data.period.start)),...compared.trends.map(r=>elapsed(r.at,compared.period.start))])
    const prior=new Map(compared.trends.map(r=>[elapsed(r.at,compared.period.start),r.total]))
    const current=new Map(trend.map(r=>[elapsed(r.at,data.period.start),r.total]))
    return [...points].sort((a,b)=>a-b).map(p=>({at:(data.period.start??0)+p,prior:prior.get(p)??null,total:current.get(p)??null}))
  },[compared,data.period.start,trend])
  let rows: Group[]=group==='time'?data.trends.map(row=>({...row,key:String(row.at),label:timeLabel(row.at,filter.zone)})):data.groups[group]
  rows=[...rows].sort((a,b)=>{
    if(sort.key==='time')return (sort.direction==='asc'?1:-1)*(Number(a.key)-Number(b.key))
    if(sort.key==='name')return (sort.direction==='asc'?1:-1)*a.label.localeCompare(b.label)
    if(sort.key==='cache')return (sort.direction==='asc'?1:-1)*((a.cacheRate??-1)-(b.cacheRate??-1))
    if(!['input','output','total'].includes(sort.key))return 0
    const field=sort.key as 'input'|'output'|'total'
    const one=BigInt(a[field]??-1),two=BigInt(b[field]??-1)
    return one===two?0:(sort.direction==='asc'?1:-1)*(one<two?-1:1)
  })
  const trendChange=group==='time'?groupsColumns.slice(1).map(c=>c.key==='name'?{...c,key:'time',label:'时间分桶'}:c):groupsColumns.slice(1)
  return <>
    <Cards cards={[...tokenCards(data.summary,info.preferences.tokenUnit==='compact',()=>go('records')),
      {label:'推理输出',value:exact(data.summary.reasoning),note:'已包含于总输出',tone:2},
      {label:'请求级记录',value:exact(data.summary.requests),note:`另有 ${data.summary.turns} 条轮次`,tone:3}]}/>
    <div className="grid wide-left">
      <Panel title="Token 使用趋势" icon={ChartLine} actions={<select aria-label="统计指标" value={metric} onChange={e=>setMetric(e.target.value as typeof metric)}>
        <option value="tokens">Token 用量</option><option value="cache">缓存读写</option><option value="rate">缓存命中率</option><option value="requests">请求级记录</option></select>}>
        <UsageTrend rows={trend} zone={filter.zone} kind={metric} height={205} zoom onPick={bucketAt=>go('records',{bucketAt})}/>
      </Panel>
      <Panel title="同期比较" icon={Activity} actions={<span className="muted">{compared?'相同时间长度':'选择有限日期范围'}</span>}>
        <Plot labels={comparison.map(r=>timeLabel(r.at,filter.zone))} series={[
          {name:'本期',values:comparison.map(r=>r.total),area:true},{name:'前期',values:comparison.map(r=>r.prior),dashed:true}]} height={205}/>
      </Panel>
    </div>
    <div className="grid three">
      <Panel title="Token 构成" icon={Layers}><Donut entries={composition(data)}/></Panel>
      <Panel title="时段用量分布" icon={BarChart3}><Plot labels={data.groups.hour.map(r=>r.key).sort()} series={[
        {name:'当地小时 Token',kind:'bar',values:[...data.groups.hour].sort((a,b)=>a.key.localeCompare(b.key)).map(r=>r.total)}]}/></Panel>
      <Panel title="Harness 对比" icon={Layers}><Shares rows={data.groups.harness} onPick={r=>props.change({harness:r.key})}/></Panel>
    </div>
    <Panel title="用量明细分析" icon={List} actions={<><select aria-label="明细分组" value={group} onChange={e=>setGroup(e.target.value as typeof group)}>
      <option value="time">按时间粒度</option><option value="harness">按 Harness</option><option value="model">按模型</option><option value="project">按项目</option></select>
      <button onClick={()=>void action('export',{format:'csv',filter})}><Download size={15}/>导出 CSV</button></>}>
      <DataTable rows={rows} columns={trendChange} sort={sort} onSort={key=>setSort({key,direction:sort.key===key&&sort.direction==='desc'?'asc':'desc'})}
        rowKey={r=>r.key} onPick={r=>group==='model'?byModel(go,r):group==='time'?go('records',{bucketAt:Number(r.key)}):go('records',{[group]:r.key})}/>
    </Panel>
  </>
}

export function ModelsPage({data,info,filter,change,go}:PageProps) {
  const [dimension,setDimension]=useState<'model'|'provider'|'family'>('model')
  const modelSet=filter.models??[]
  const timestamps=[...new Set(data.modelTrend.flatMap(row=>row.trends.map(b=>b.at)))].sort((a,b)=>a-b)
  const comparisons=data.modelTrend.map(row=>{
    const value=new Map(row.trends.map(r=>[r.at,r.total]))
    return {name:row.label,values:timestamps.map(t=>value.get(t)??null),area:true}
  })
  return <>
    <Cards cards={[{label:'已记录模型',value:exact(data.modelCount),note:'按服务商与完整 ID',icon:Layers},
      ...tokenCards(data.summary,info.preferences.tokenUnit==='compact',()=>go('usage')),
      {label:'输出量占比',value:percent(data.summary.outputRate),note:'有输入和输出的样本',tone:3}]}/>
    <div className="grid">
      <Panel title="模型使用排行" icon={List} actions={<select aria-label="模型排行维度" value={dimension} onChange={e=>setDimension(e.target.value as typeof dimension)}>
        <option value="model">完整模型 ID</option><option value="provider">服务商</option><option value="family">模型家族</option></select>}>
        <DataTable rows={data.groups[dimension].slice(0,8)} columns={[...groupsColumns,{key:'ratio',label:'输出占比',numeric:true,cell:r=>percent(r.outputRate)}]}
          rowKey={r=>r.key} onPick={dimension==='model'?r=>byModel(go,r):undefined}/>
      </Panel>
      <Panel title="模型用量趋势" icon={ChartLine}><Plot labels={timestamps.map(t=>timeLabel(t,filter.zone))} series={comparisons} height={220} zoom/></Panel>
    </div>
    <div className="grid three">
      <Panel title="服务商分布" icon={Layers}><Donut entries={groupDonut(data.groups.provider)}/></Panel>
      <Panel title="推理强度分布" icon={Zap}><Donut entries={groupDonut(data.groups.effort.map(r=>({...r,label:zh(r.label)})))}/></Panel>
      <Panel title="服务档位分布" icon={Activity}><Donut entries={groupDonut(data.groups.tier.map(r=>({...r,label:zh(r.label)})))}/></Panel>
    </div>
    <Panel title="多模型比较" icon={Activity} actions={<button onClick={()=>change({models:undefined})} disabled={!modelSet.length}>清除比较</button>}>
      <div className="chips">{info.catalogs.models.slice(0,30).map(item=><label key={item.key} className={modelSet.includes(item.key)?'chosen':''}>
        <input type="checkbox" checked={modelSet.includes(item.key)} onChange={e=>change({models:e.target.checked?[...modelSet,item.key]:modelSet.filter(key=>key!==item.key)})}/>{item.label}
      </label>)}</div>
      <DataTable rows={data.groups.model.slice(0,8)} columns={groupsColumns} rowKey={r=>r.key} onPick={r=>byModel(go,r)}/>
    </Panel>
  </>
}

export function CachePage(props:PageProps) {
  const {data,filter,change,go}=props
  const m=data.summary
  const savings=data.money.filter(row=>row.kind==='referenceSavings')
  return <>
    <Cards cards={[
      {label:'加权缓存命中率',value:percent(m.cacheRate),note:`${m.cacheSamples} / ${m.records} 条有效记录`,icon:Database,tone:3},
      {label:'缓存读取 Token',value:exact(m.cache_read),note:`${m.known.cache_read??0} 条有字段`,icon:Layers,tone:1},
      {label:'缓存写入 Token',value:exact(m.cache_write),note:`${m.known.cache_write??0} 条有字段`,icon:Layers,tone:2},
      {label:'参考缓存费用差额',value:savings.length?savings.map(moneyLabel).join(' / '):'未记录',note:'基准为相同输入全部未缓存',icon:Coins,tone:4},
      {label:'读取字段覆盖',value:m.records?percent(100*m.cacheSamples/m.records):'—',note:'加权率仅用可比较的字段',icon:Activity,tone:3},
    ]}/>
    <div className="grid wide-left">
      <Panel title="缓存命中率趋势" icon={ChartLine}><UsageTrend rows={data.trends} zone={filter.zone} kind="rate" height={200} zoom/></Panel>
      <Panel title="缓存读写量趋势" icon={BarChart3}><UsageTrend rows={data.trends} zone={filter.zone} kind="cache" height={200}/></Panel>
    </div>
    <div className="grid three">
      <Panel title="各模型缓存效率" icon={Database}><DataTable rows={data.groups.model.slice(0,7)} columns={[
        {key:'name',label:'模型',cell:r=>r.label},{key:'reads',label:'读取',numeric:true,cell:r=>exact(r.cache_read)},
        {key:'rate',label:'命中率',numeric:true,cell:r=>percent(r.cacheRate)}]} onPick={r=>byModel(go,r)} rowKey={r=>r.key}/></Panel>
      <Panel title="各来源缓存效率" icon={Layers}><DataTable rows={data.groups.harness} columns={[
        {key:'name',label:'Harness',cell:r=>r.label},{key:'samples',label:'样本',numeric:true,cell:r=>exact(r.cacheSamples)},
        {key:'rate',label:'命中率',numeric:true,cell:r=>percent(r.cacheRate)}]} onPick={r=>change({harness:r.key})} rowKey={r=>r.key}/></Panel>
      <Panel title="缓存效率分布 · 请求级" icon={Zap}><Donut entries={data.cacheBands}/></Panel>
    </div>
    <Panel title="最近缓存记录" icon={List} actions={<><select aria-label="缓存记录状态" value={filter.cache??''} onChange={e=>change({cache:e.target.value||undefined})}>
      <option value="">所有缓存状态</option><option value="hit">有缓存读取</option><option value="miss">确认零读取</option><option value="write">有缓存写入</option></select>
      {openButton('查看完整日志',()=>go('records'))}</>}>
      <MiniRecords {...props} count={8}/>
    </Panel>
  </>
}

const perfLabel:Record<keyof Performance,string>={request:'请求端到端耗时',turn:'轮次耗时',ttft:'请求 TTFT',
  throughput:'请求输出 TPS',codexDuration:'Codex 轮次耗时',turnTTFT:'Codex 轮次首 Token',turnTPS:'Codex 轮次输出 TPS'}
const codexMetrics=['codexDuration','turnTTFT','turnTPS'] as const
const requestMetrics=['request','ttft','throughput'] as const
const isTPS=(key:keyof Performance)=>key==='throughput'||key==='turnTPS'
const perfValue=(key:keyof Performance,value:number|null)=>value==null?'未记录':isTPS(key)?exact(value)+' T/s':seconds(value)
const coverageDate=(sample:Sample,zone:string)=>{
  if(sample.first==null||sample.last==null)return '暂无覆盖日期'
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
  const first=format.format(sample.first), last=format.format(sample.last)
  return first===last?first:first+' 至 '+last
}
const perfEvidence={
  request:'缺少可归属同一模型请求的开始与结束时间，或来源没有记录请求耗时。',
  turn:'OpenCode 助手消息区间来自创建和完成时间。',
  ttft:'缺少同一请求的发起时间与首 Token 时间，或来源没有记录请求级 TTFT。',
  throughput:'需要同一请求的输出 Token 和独立生成时长。若缺任一项，该请求不计入。',
  codexDuration:'需要同一轮次 ID 的起止事件，以及结束事件报告的 duration_ms。',
  turnTTFT:'需要已配对的 Codex 轮次结束事件提供 time_to_first_token_ms。',
  turnTPS:'同轮次的输出 Token 除以推理与助手输出窗口的并集时长。工具与空等时间不计入。'
}
const backfillReasons:Record<string,string>={duration_missing:'轮次缺少耗时',unmatched_turn_start:'文件有未配对的轮次起点',
  trailing_incomplete_log:'日志尾部尚未写完',invalid_json_line:'候选行无法读取',no_candidates:'未发现可用的 Codex 日志',
  turn_incomplete:'轮次未成功完成',output_window_missing:'没有推理或助手输出窗口',
  output_window_incomplete:'输出项起止时间缺失或冲突',response_usage_missing:'缺少同轮次的响应级用量',
  response_attribution_ambiguous:'多个响应或用量冲突，无法可靠归属',output_tokens_missing:'缺少正数输出 Token',
  turn_history_unchecked:'已有轮次计时，待回填输出证据'}
const reasonText=(codes:Record<string,number>)=>Object.entries(codes).map(([code,n])=>
  (backfillReasons[code]??zh(code))+' ×'+exact(n)).join(' · ')

export function PerformancePage(props:PageProps) {
  const {data,filter,change,go,action,info,timingBusy}=props
  const p=data.performance
  const [focus,setFocus]=useState<keyof Performance>('codexDuration')
  const [busy,setBusy]=useState(false)
  const [result,setBackfill]=useState<TimingBackfill|null>(null)
  const backfill=result??info.lastTimingBackfill
  const fill=()=>{
    setBusy(true)
    void action<TimingBackfill>('timingBackfill').then(value=>{if(value)setBackfill(value)}).finally(()=>setBusy(false))
  }
  const divider=isTPS(focus)?1:1000
  const series=(['mean','p50','p95'] as const).map((key,i)=>({name:['均值','P50','P95'][i],
    values:data.perfTrend.map(row=>row[focus][key]==null?null:(row[focus][key]??0)/divider),area:i===0,dashed:i===2}))
  const bands=p[focus].bands
  const columns:Column<{key:string;label:string;sample:Sample;metric:keyof Performance}>[]=[
    {key:'label',label:'指标',cell:r=>r.label},
    ...(['mean','p50','p95'] as const).map((key,i)=>({key,label:['均值','P50','P95'][i],numeric:true,
      cell:(r:{sample:Sample;metric:keyof Performance})=>perfValue(r.metric,r.sample[key])})),
    {key:'count',label:'有效样本',numeric:true,cell:r=>exact(r.sample.n)},
    {key:'dates',label:'覆盖日期',cell:r=>coverageDate(r.sample,filter.zone)},
  ]
  return <>
    <Panel title="Codex 轮次性能" icon={Activity} actions={<>
      {filter.preset!=='all'&&<button onClick={()=>change({preset:'all',granularity:'day'})}>查看全部历史</button>}
      <button className="primary" disabled={busy||timingBusy} onClick={fill}>{busy||timingBusy?'正在读取历史…':'回填 Codex 计时'}</button>
    </>}>
      <div className="panel-body">
        <Cards cards={codexMetrics.map((key,i)=>({
          label:perfLabel[key],value:perfValue(key,p[key].mean),
          note:exact(p[key].n)+' 个有效样本 · '+coverageDate(p[key],filter.zone),icon:Activity,tone:i,onClick:()=>setFocus(key)
        }))}/>
        {backfill&&<p role="status">最近回填读取 {backfill.checked} / {backfill.files} 份文件，{backfill.turnTPS} 次配对带输出 TPS，新增或补全 {backfill.written} 条。</p>}
        {!p.codexDuration.n&&!p.turnTTFT.n&&!p.turnTPS.n&&<p className="muted">当前范围没有已配对的 Codex 轮次。可查看全部历史，或从仍可读的本地日志回填。</p>}
      </div>
    </Panel>
    <div className="grid wide-left">
      <Panel title={perfLabel[focus]+'趋势'} icon={ChartLine} actions={<select aria-label="性能粒度" value={filter.grain??''} onChange={e=>change({grain:e.target.value||undefined})}>
        <option value="">所有记录粒度</option><option value="request">请求级</option><option value="turn">轮次级</option></select>}>
        <Plot labels={data.perfTrend.map(r=>timeLabel(r.at,filter.zone))} series={series} height={205} zoom empty="所选范围未记录匹配的计时字段"/>
      </Panel>
      <Panel title="指标分布" icon={BarChart3}>
        <Plot labels={bands.map(b=>isTPS(focus)?exact(b.start):(b.start/1000).toFixed(1)+'s')}
          series={[{name:'样本数',values:bands.map(b=>b.n),kind:'bar'}]} height={205} empty="该指标尚无样本"/>
      </Panel>
    </div>
    <Panel title="计时证据" icon={Activity}>
      <div className="panel-body">
        <p>{perfEvidence[focus]}</p>
        {focus==='turnTPS'&&Object.keys(data.turnTPSReasons).length>0&&<p className="muted">{reasonText(data.turnTPSReasons)}</p>}
        {backfill&&Object.keys(backfill.reasons).length>0&&<details><summary>历史回填诊断</summary>{reasonText(backfill.reasons)}</details>}
      </div>
    </Panel>
    <Panel title="请求级性能" icon={Activity} className="request-performance">
      <DataTable rows={requestMetrics.map(key=>({key,label:perfLabel[key],sample:p[key],metric:key}))} columns={[
        ...columns,{key:'reason',label:'缺失证据',cell:r=>r.sample.missing||!r.sample.n?perfEvidence[r.metric]:'—'},
      ]} onPick={row=>setFocus(row.metric)}/>
    </Panel>
    <Panel title="Codex 历史轮次" icon={List}>
      <DataTable rows={data.codexTurns} columns={[
        {key:'at',label:'开始时间',cell:r=>timeLabel(r.at,filter.zone)}, {key:'model',label:'模型',cell:r=>r.model??'未知'},
        {key:'duration',label:'轮次耗时',numeric:true,cell:r=>seconds(r.duration)},
        {key:'first',label:'轮次首 Token',numeric:true,cell:r=>seconds(r.turn_ttft)},
        {key:'tps',label:'轮次输出 TPS',numeric:true,cell:r=>perfValue('turnTPS',r.output_tps)},
        {key:'reason',label:'TPS 缺失原因',cell:r=>r.output_tps==null?(backfillReasons[r.tps_reason??'turn_history_unchecked']??'缺少输出证据'):'—'},
        {key:'status',label:'结果',cell:r=>zh(r.status)},
      ]} onPick={row=>go('records',{session:row.session,grain:undefined})}/>
    </Panel>
    <div className="grid">
      <Panel title="模型性能比较" icon={Layers}><DataTable rows={data.perfModels.filter(row=>row[focus].n)
        .sort((a,b)=>b[focus].n-a[focus].n).slice(0,8).map(row=>({...row,sample:row[focus],metric:focus}))}
        columns={columns} onPick={row=>go('records',{models:[row.key]})}/></Panel>
      <Panel title="其他来源轮次记录" icon={List} actions={openButton('查看日志',()=>go('records'))}>
        <MiniRecords {...props} filter={{...filter,grain:filter.grain??'turn'}} slow count={10}/>
      </Panel>
    </div>
  </>
}

export function SessionsPage(props:PageProps) {
  const {data,filter,change,go,action}=props
  const [search,setSearch]=useState('')
  const [selected,setSelected]=useState<string|null>(filter.session??null)
  const [alias,setAlias]=useState('')
  const [projectAlias,setProjectAlias]=useState('')
  const [sessionData,setSessionData]=useState<Dashboard|null>(null)
  const [list,setList]=useState<SessionResult|null>(null)
  const [listError,setListError]=useState('')
  const [page,setPage]=useState(0)
  const [order,setOrder]=useState('recent')
  const settings=JSON.stringify({...filter,sessionSearch:search,sessionOrder:order,sessionPage:page})
  const rows=list?.rows??[]
  const active=rows.find(r=>r.key===selected)??data.groups.session.find(r=>r.key===selected)
  const scoped={...filter,session:active?.key}
  const scope=JSON.stringify(scoped)
  useEffect(()=>{
    let active=true
    if (selected) invoke<Dashboard>('dashboard',{...JSON.parse(scope),view:'sessions'}).then(value=>{if(active)setSessionData(value)},()=>{if(active)setSessionData(null)})
    return ()=>{active=false}
  },[selected,scope,props.revision])
  useEffect(()=>{
    let active=true
    invoke<SessionResult>('sessionList',JSON.parse(settings)).then(value=>{if(active){setList(value);setListError('')}},
      error=>{if(active)setListError(errorText(error))})
    return ()=>{active=false}
  },[settings,props.revision])
  const save=(e:FormEvent)=>{
    e.preventDefault()
    if(active) void action('rename',{kind:'session',id:active.key,label:alias}).then(value=>{if(value)setAlias('')})
  }
  return <>
    <Cards cards={[
      {label:'项目组',value:exact(data.groups.project.length),note:'含无项目归属组',icon:Folder},
      {label:'会话',value:exact(data.sessionCount),note:'会话级汇总',icon:List,tone:1},
      {label:'轮次记录',value:exact(data.summary.turns),icon:Activity,tone:3},
      {label:'总 Token',value:exact(data.summary.total),note:'已知总量合计',icon:Layers,tone:2},
      {label:'已成功请求',value:exact(data.summary.complete),note:'仅请求级且状态明确',icon:Zap,tone:4},
    ]}/>
    <div className="grid">
      <Panel title="项目用量排行" icon={Folder}>
        <DataTable rows={data.groups.project.slice(0,6)} columns={groupsColumns} rowKey={r=>r.key} onPick={r=>{setSelected(null);setPage(0);change({project:r.key})}}/>
        {filter.project&&filter.project!=='unknown'&&<form className="panel-body inline-form" onSubmit={event=>{
          event.preventDefault()
          void action('rename',{kind:'project',id:filter.project,label:projectAlias}).then(value=>{if(value)setProjectAlias('')})
        }}><input aria-label="项目别名" placeholder="本地项目别名" value={projectAlias} maxLength={80} onChange={e=>setProjectAlias(e.target.value)}/>
          <button disabled={!projectAlias.trim()}>保存项目别名</button></form>}
      </Panel>
      <Panel title="用量历史" icon={ChartLine}><UsageTrend rows={data.trends} zone={filter.zone} height={168}/></Panel>
    </div>
    <div className="grid">
      <Panel title="会话列表" icon={List} actions={<>
        <label className="search"><Search size={15}/><input placeholder="搜索会话／项目别名" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/></label>
        <select aria-label="会话排序" value={order} onChange={e=>{setOrder(e.target.value);setPage(0)}}><option value="recent">最近用量</option><option value="usage">总 Token</option></select></>}>
        {listError&&<div className="inline-error">{listError}</div>}
        <DataTable rows={rows} columns={[...groupsColumns.filter(col=>!['input','output'].includes(col.key)),
          {key:'recent',label:'最近用量',cell:r=>timeLabel(r.last,filter.zone)}]} rowKey={r=>r.key}
          empty={list?'没有匹配的会话':'正在读取会话…'}
          onPick={row=>{setSelected(row.key);setSessionData(null)}} selected={selected??undefined}/>
        {list&&<div className="pager"><span>{exact(list.total)} 个会话 · 第 {list.page+1} 页</span>
          <button disabled={list.page===0} onClick={()=>setPage(list.page-1)}>上一页</button>
          <button disabled={(list.page+1)*list.size>=list.total} onClick={()=>setPage(list.page+1)}>下一页</button></div>}
      </Panel>
      <Panel title="会话详情" icon={Folder} actions={active&&<>{openButton('在日志中查看',()=>go('records',{session:active.key}))}
        <button onClick={()=>void action('export',{format:'json',filter:scoped})}><Download size={14}/>导出</button></>}>
        {active?<><div className="panel-body session-detail"><h3>{active.label}</h3>
          <div className="mini-stats"><span>总 Token<strong>{exact(active.total)}</strong></span><span>用量记录<strong>{exact(active.records)}</strong></span>
            <span>已记录请求<strong>{exact(active.requests)}</strong></span><span>缓存命中率<strong>{percent(active.cacheRate)}</strong></span></div>
          <form className="inline-form" onSubmit={save}><input aria-label="会话别名" placeholder="本地显示别名" value={alias} onChange={e=>setAlias(e.target.value)} maxLength={80}/><button disabled={!alias.trim()}>保存别名</button></form>
        </div><UsageTrend rows={sessionData?.trends??[]} zone={filter.zone} height={155}/></>:<div className="table-blank">选择一条会话查看用量、别名和父子关系</div>}
      </Panel>
    </div>
    <div className="grid">
      <Panel title="父子与分叉关系" icon={Folder}>
        {active?<div className="panel-body relationship">
          <span>{active.relation==='subagent'?'子代理':active.relation==='fork'?'分叉会话':'会话'}</span>
          {active.parent && <button onClick={()=>go('records',{session:active.parent})}>父会话 {active.parent.slice(0,8)}</button>}
          {(active.children??[]).map(id=><button key={id} onClick={()=>go('records',{session:id})}>子会话 {id.slice(0,8)}</button>)}
          {!active.parent&&!active.children?.length&&<span className="muted">来源未记录可识别的父子关系</span>}
        </div>:<div className="table-blank">选择要查看关系的会话</div>}
      </Panel>
      <Panel title="所选会话最近用量" icon={List}>{active?<MiniRecords {...props} filter={scoped}/>:<div className="table-blank">选择会话后显示最近记录</div>}</Panel>
    </div>
  </>
}

export function RecordsPage(props:PageProps) {
  const {data,filter,action,detail,change,revision}=props
  const [sort,setSort]=useState({key:'at',direction:'desc'})
  const [current,setCurrent]=useState({index:0,key:''})
  const [size,setSize]=useState(20)
  const filterKey=JSON.stringify(filter)
  const page=current.key===filterKey?current.index:0
  const state=useRows(filter,revision,{page,size,sort:sort.key,direction:sort.direction})
  const result=state.data
  const pageCount=Math.max(1,Math.ceil((result?.total??0)/size))
  const rowCount=data.summary.records
  const statusValue=(code:string)=>data.groups.status.find(row=>row.key===code)?.records??0
  return <>
    <Cards cards={[
      {label:'用量记录',value:exact(rowCount),note:`${exact(data.summary.requests)} 条请求级`,icon:Layers},
      {label:'成功',value:exact(statusValue('success')),note:'各粒度中明确成功记录',tone:3,onClick:()=>change({status:'success'})},
      {label:'失败',value:exact(statusValue('failed')),note:'含记录了消耗的失败',tone:4,onClick:()=>change({status:'failed'})},
      {label:'中断',value:exact(statusValue('interrupted')),note:'含记录了消耗的中断',tone:2,onClick:()=>change({status:'interrupted'})},
      {label:'总 Token',value:exact(data.summary.total),note:'已知总量合计',icon:Database,tone:1},
    ]}/>
    <Panel title="请求与用量记录" icon={List} className="records-panel" actions={<>
      <label className="search"><Search size={15}/><input aria-label="搜索记录" placeholder="记录 ID、会话或模型" value={filter.search??''} onChange={e=>change({search:e.target.value||undefined})}/></label>
      <button onClick={()=>void action('export',{format:'json',filter})}><Download size={14}/>JSON</button>
      <button onClick={()=>void action('export',{format:'csv',filter})}><Download size={14}/>CSV</button></>}>
      {state.loading&&<div className="thin-progress"/>}{state.error&&<div className="inline-error">{state.error}</div>}
      <DataTable rows={result?.rows??[]} columns={recordColumns(filter.zone)} rowKey={r=>r.id} onPick={detail} sort={sort}
        onSort={key=>{setSort({key,direction:sort.key===key&&sort.direction==='desc'?'asc':'desc'});setCurrent({index:0,key:filterKey})}}/>
      <div className="pager"><span>{exact(result?.total??0)} 条 · 第 {Math.min(page+1,pageCount)} / {pageCount} 页</span>
        <button disabled={page===0} onClick={()=>setCurrent({index:page-1,key:filterKey})}>上一页</button>
        <button disabled={page+1>=pageCount} onClick={()=>setCurrent({index:page+1,key:filterKey})}>下一页</button>
        <select aria-label="每页记录" value={size} onChange={e=>{setSize(Number(e.target.value));setCurrent({index:0,key:filterKey})}}>
          {[10,20,50,100].map(n=><option key={n} value={n}>每页 {n} 条</option>)}
        </select></div>
    </Panel>
    <div className="grid narrow-left">
      <Panel title="记录状态分布" icon={Activity}><Donut entries={data.groups.status.map(r=>({name:zh(r.key),value:r.records}))}/></Panel>
      <Panel title="请求级记录趋势" icon={BarChart3}><UsageTrend rows={data.trends} zone={filter.zone} kind="requests" height={166}/></Panel>
    </div>
  </>
}

const currencyNames=new Intl.DisplayNames([uiLocale],{type:'currency'})
const chineseNames=new Intl.DisplayNames(['zh-CN'],{type:'currency'})
const displayCode=(code:string)=>code+' · '+currencyNames.of(code)
const currencyMatch=(codes:string[],value:string)=>codes.find(code=>
  code===value.trim().toUpperCase()||currencyNames.of(code)?.toLowerCase()===value.trim().toLowerCase()||chineseNames.of(code)===value.trim())
const usdCents=(value:bigint)=>'USD '+Intl.NumberFormat('en-US').format(value/100n)+'.'+String(value%100n).padStart(2,'0')

function CurrencyField({codes,input,onInput}:{codes:string[];input:string;onInput:(value:string)=>void}) {
  const [expanded,setExpanded]=useState(false)
  const [index,setIndex]=useState(-1)
  const query=input.trim().toLowerCase()
  const options=codes.filter(code=>!query||displayCode(code).toLowerCase().includes(query)||chineseNames.of(code)?.includes(query))
  const choose=(code:string)=>{onInput(code);setExpanded(false);setIndex(-1)}
  return <div className="currency-field">
    <label>支付币种<input name="currency" value={input} placeholder="输入 JPY 或日元" required autoComplete="off"
      role="combobox" aria-autocomplete="list" aria-controls="payment-currencies" aria-expanded={expanded}
      aria-activedescendant={expanded&&options[index]?'currency-'+options[index]:undefined}
      onFocus={event=>{event.currentTarget.select();setExpanded(true)}} onBlur={()=>setExpanded(false)}
      onChange={event=>{event.currentTarget.setCustomValidity('');onInput(event.target.value);setExpanded(true);setIndex(-1)}}
      onKeyDown={event=>{
        if(event.key==='Escape'){event.stopPropagation();setExpanded(false);return}
        if(event.key==='ArrowDown'||event.key==='ArrowUp'){
          event.preventDefault();setExpanded(true)
          const next=event.key==='ArrowDown'?Math.min(index+1,options.length-1):Math.max(0,index-1)
          setIndex(next)
          if(options[next])document.getElementById('currency-'+options[next])?.scrollIntoView({block:'nearest'})
        }
        if(event.key==='Enter'&&expanded&&options.length){
          event.preventDefault();choose(options[index<0?0:index])
        }
      }}/></label>
    {expanded&&<div role="listbox" id="payment-currencies" aria-label="匹配币种" className="currency-options"
      onMouseDown={event=>event.preventDefault()}>
      {options.map((code,i)=><button type="button" role="option" aria-selected={i===index} key={code}
        id={'currency-'+code} onClick={()=>choose(code)}>{displayCode(code)}</button>)}
      {!options.length&&<span>未找到匹配币种</span>}
    </div>}
  </div>
}

export function CostPage({data,filter,action,go,change}:PageProps) {
  const [kind,setKind]=useState<'reference'|'historical'|'reported'>('reference')
  const currency='USD'
  const [paymentCurrency,setPaymentCurrency]=useState('')
  const [group,setGroup]=useState<'harness'|'model'|'project'>('model')
  const [editing,setEditing]=useState<Payment|true|null>(null)
  const [deleting,setDeleting]=useState<Payment|null>(null)
  const [saving,setSaving]=useState(false)
  const [codes,setCodes]=useState<string[]>([])
  const [currencyInput,setCurrencyInput]=useState('USD')
  const [fx,setFx]=useState<'updated'|'cached'|'unavailable'|'refreshing'|null>(null)
  const tried=useRef(false)
  useEffect(()=>{
    let active=true
    invoke<string[]>('currencies').then(value=>{if(active)setCodes(value)},()=>{})
    return ()=>{active=false}
  },[])
  const refreshRates=useCallback((force=false)=>{
    setFx('refreshing')
    void action<{status:'updated'|'cached'|'unavailable'}>('exchangeRefresh',{force})
      .then(value=>setFx(value?.status??'unavailable'))
  },[action])
  const hasForeign=data.payments.some(row=>row.currency!=='USD')
  useEffect(()=>{
    if(hasForeign&&!tried.current){tried.current=true;refreshRates()}
  },[hasForeign,refreshRates])
  const availableCodes=[...new Set([...codes,'USD',...(editing&&editing!==true?[editing.currency]:[])])]
  const beginEdit=(row:Payment|true)=>{
    setEditing(row);setDeleting(null)
    setCurrencyInput(row===true?paymentCurrency||'USD':row.currency)
  }
  const found=data.money.filter(row=>['reference','historical','reported'].includes(row.kind))
  const paymentCurrencies=[...new Set(data.payments.map(row=>row.currency).concat(paymentCurrency||[]))].sort()
  const visiblePayments=data.payments.filter(p=>!paymentCurrency||p.currency===paymentCurrency)
  const included=visiblePayments.filter(p=>p.usdCents!=null)
  const totalPaid=included.reduce((sum,p)=>sum+BigInt(p.usdCents??0),0n)
  const excluded=visiblePayments.length-included.length
  const total=(bucket:string)=>moneyLabel(found.find(m=>m.kind===bucket&&m.currency===currency))
  const amounts=(values:Money[])=>values.find(m=>m.kind===kind&&m.currency===currency)?.amount??null
  const entries=(data.moneyGroups[group]??[]).flatMap(row=>amounts(row.values)!=null?[{...row,amount:amounts(row.values)}]:[])
  const covered=found.find(row=>row.kind===kind&&row.currency===currency)?.records??0
  const known=(key:string)=>found.find(row=>row.kind===key&&row.currency===currency)?.records??0
  const buckets=data.costBuckets.filter(row=>row.kind.startsWith(kind+'/')&&row.currency===currency)
  const submit=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault()
    const payment=Object.fromEntries(new FormData(event.currentTarget))
    const code=currencyMatch(availableCodes,currencyInput)
    if(!code){
      const input=event.currentTarget.elements.namedItem('currency') as HTMLInputElement
      input.setCustomValidity('请输入或选择有效的支付币种')
      input.reportValidity()
      return
    }
    payment.currency=code
    setSaving(true)
    const saved=await (editing===true?action('payment',payment):action('paymentEdit',{expected:editing,payment}))
    setSaving(false)
    if(saved)setEditing(null)
  }
  const day=(when:number)=>new Date(when).toISOString().slice(0,10)
  return <>
    <div className="sub-tabs">{(['reference','historical','reported'] as const).map(key=><button key={key}
      className={kind===key?'active':''} onClick={()=>setKind(key)}>{zh(key)}</button>)}
      <span className="muted">模型成本按 USD 显示</span>
    </div>
    <Cards cards={[
      {label:'参考 API 等价值',value:total('reference'),note:`${known('reference')} 条记录 · 标准档参考`,icon:Coins,tone:2},
      {label:'历史费率估算',value:total('historical'),note:`${known('historical')} 条覆盖`,icon:Coins,tone:1},
      {label:'来源报告费用',value:total('reported'),note:`${known('reported')} 条覆盖`,icon:Database,tone:3},
      {label:'订阅支付 USD 合计',value:included.length?usdCents(totalPaid):'未记录',
        note:included.length+' 笔已计入 · '+excluded+' 笔缺汇率',icon:Layers,tone:4},
      {label:'当前费用覆盖',value:data.summary.records?percent(100*covered/data.summary.records):'—',note:`${data.summary.records-covered} 条缺少适用费用`,icon:Activity},
    ]}/>
    <div className="grid wide-left">
      <Panel title={zh(kind)+'趋势'} icon={ChartLine} actions={<button onClick={()=>void action('export',{format:'json',filter})}><Download size={14}/>导出估值明细</button>}>
        <Plot labels={data.moneyTrend.map(r=>timeLabel(r.at,filter.zone))} series={[{name:currency,values:data.moneyTrend.map(r=>amounts(r.values)),kind:'bar'}]}
          height={220} zoom empty="所选币种和口径暂无适用费用"/>
      </Panel>
      <Panel title="费用结构" icon={Coins}><Donut entries={buckets.length?buckets.map(r=>({name:r.kind.endsWith('/input')?'非缓存输入':zh(r.kind.split('/')[1]),value:r.amount})):
        entries.map(e=>({name:e.label,value:e.amount}))} height={205}
        onPick={buckets.length?undefined:i=>go('records',{[group==='model'?'models':group]:group==='model'?[entries[i].key]:entries[i].key})}/></Panel>
    </div>
    <Panel title="订阅支付记录" icon={Coins} actions={<>
      <select aria-label="订阅支付币种筛选" value={paymentCurrency} onChange={e=>setPaymentCurrency(e.target.value)}>
        <option value="">全部币种</option>
        {paymentCurrencies.map(code=><option key={code} value={code}>{displayCode(code)}</option>)}</select>
      <button disabled={fx==='refreshing'} onClick={()=>refreshRates(true)}>{fx==='refreshing'?'正在更新汇率…':'更新汇率'}</button>
      <button onClick={()=>beginEdit(true)}>记一笔支付</button></>}>
      {(hasForeign||fx)&&<div className="panel-body muted">
        {fx==='unavailable'?'汇率暂不可用。已有汇率沿用上次成功值。':'USD 等值按最新可用公开汇率折算。'}
        {excluded>0&&' '+excluded+' 笔缺少汇率，尚未计入美元合计。'}
      </div>}
      {editing&&<form key={editing===true?'new':editing.id} aria-label={editing===true?'新增订阅支付':'编辑订阅支付'} className="panel-body form-grid" onSubmit={e=>void submit(e)}>
        <label>名称<input name="label" required maxLength={80} defaultValue={editing===true?'':editing.label}/></label>
        <CurrencyField codes={availableCodes} input={currencyInput} onInput={setCurrencyInput}/>
        <label>金额<input name="amount" inputMode="decimal" required defaultValue={editing===true?'':editing.amount}/></label>
        <label>周期起始<input type="date" name="start" required defaultValue={editing===true?'':day(editing.start)}/></label>
        <label>周期结束（不含）<input type="date" name="end" required defaultValue={editing===true?'':day(editing.end)}/></label>
        <button type="button" onClick={()=>setEditing(null)} disabled={saving}>取消</button>
        <button type="submit" className="primary" disabled={saving}>{editing===true?'保存支付':'保存修改'}</button>
      </form>}
      {deleting&&<div role="dialog" aria-label="确认删除订阅支付" aria-modal="false" className="panel-body danger-zone">
        <p>{deleting.label} · {deleting.currency} {exact(deleting.amount)} · {day(deleting.start)} 至 {day(deleting.end)}（不含）</p>
        <button onClick={()=>setDeleting(null)} disabled={saving}>取消</button>
        <button className="danger" disabled={saving} onClick={async()=>{
          setSaving(true);const removed=await action('paymentDelete',{expected:deleting});setSaving(false)
          if(removed)setDeleting(null)
        }}>确认删除该笔支付</button>
      </div>}
      <DataTable rows={visiblePayments} columns={[
        {key:'label',label:'本地名称',cell:r=>r.label},{key:'start',label:'开始',cell:r=>day(r.start)},
        {key:'end',label:'结束',cell:r=>day(r.end)},
        {key:'amount',label:'原币金额',numeric:true,cell:r=>r.currency+' '+exact(r.amount)},
        {key:'usd',label:'USD 等值',numeric:true,cell:r=>r.usdCents==null?'尚未计入':usdCents(BigInt(r.usdCents))},
        {key:'fx',label:'汇率更新时间',cell:r=>r.currency==='USD'?'原币 USD':r.exchangeDate?
          <span title={timeLabel(r.exchangeFetched,filter.zone,true)}>{r.exchangeDate} · {timeLabel(r.exchangeFetched,filter.zone)}</span>:'暂无可用汇率'},
        {key:'actions',label:'操作',cell:r=><span className="inline-form">
          <button onClick={()=>beginEdit(r)} aria-label={'编辑 '+r.label}>编辑</button>
          <button onClick={()=>{setEditing(null);setDeleting(r)}} aria-label={'删除 '+r.label}>删除</button></span>}]} rowKey={r=>r.id}/>
    </Panel>
    <Panel title="费用明细" icon={List} actions={<select aria-label="费用分组" value={group} onChange={e=>setGroup(e.target.value as typeof group)}>
      <option value="model">按模型</option><option value="harness">按 Harness</option><option value="project">按项目</option></select>}>
      <DataTable rows={entries.slice(0,20)} columns={[{key:'label',label:'分组',cell:r=>r.label},
        {key:'amount',label:currency,numeric:true,cell:r=>r.amount??'—'}]}
        onPick={r=>go('records',{[group==='model'?'models':group]:group==='model'?[r.key]:r.key})} rowKey={r=>r.key}/>
    </Panel>
    <Panel title="估值覆盖" icon={Database} actions={<button onClick={()=>void action('revalue',{filter})}>按本地费率重算</button>}>
      <div className="panel-body inline-form">
        <label>参考价快照日期 <input type="date" aria-label="参考价快照日期" value={filter.referenceAt?new Date(filter.referenceAt).toISOString().slice(0,10):''}
          onChange={e=>change({referenceAt:e.target.value?Date.parse(e.target.value+'T23:59:59Z'):undefined})}/></label>
        <span className="muted">留空采用当前有效的美元参考费率。订阅支付保留原币。</span>
        {openButton('查看用量与费率依据',()=>go('records'))}
        {openButton('查看未覆盖记录',()=>go('records',{unpriced:kind,currency}))}
      </div>
    </Panel>
  </>
}
