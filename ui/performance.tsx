import { useEffect, useState } from 'react'
import { Cards, DataTable, Panel, Plot, TimePlot, openButton, type Column } from './components'
import { exact, seconds, timeLabel, zh, invoke, errorText, type Performance, type Sample, type TimingBackfill, type Dashboard } from './types'
import { MiniRecords, type PageProps } from './dataViews'

function TurnTable({data,filter,go,revision}:PageProps) {
  const [sort,setSort]=useState('at')
  const [page,setPage]=useState(0)
  const [rows,setRows]=useState<Dashboard['codexTurns']>()
  const [error,setError]=useState('')
  const {n,missing}=data.performance.codexDuration
  const total=n+missing
  const pageCount=Math.max(1,Math.ceil(total/20))
  const index=Math.min(page,pageCount-1)
  const key=JSON.stringify(filter)
  const first=!index&&sort==='at'
  useEffect(()=>{setPage(0)},[key])
  useEffect(()=>{
    if (first) return
    let live=true
    setRows(undefined)
    setError('')
    void invoke<Dashboard['codexTurns']>('turnPage',{...JSON.parse(key),page:index,sort}).then(
      result=>{if(live)setRows(result)},error=>{if(live)setError(errorText(error))})
    return ()=>{live=false}
  },[key,first,index,sort,revision])
  return <Panel title="Codex 历史轮次" actions={<select aria-label="轮次排序" value={sort}
    onChange={e=>{setSort(e.target.value);setPage(0)}}>
    <option value="at">最近开始</option><option value="duration">耗时最长</option>
    <option value="turn_ttft">首 Token 最慢</option><option value="output_tps">输出最快</option></select>}>
    {!first&&error&&<div className="inline-error">{error}</div>}
    <DataTable rows={first?data.codexTurns:rows??[]} rowKey={r=>r.id} columns={[
      {key:'at',label:'开始时间',cell:r=>timeLabel(r.at,filter.zone)}, {key:'model',label:'模型',cell:r=>r.model??'未知'},
      {key:'duration',label:'轮次耗时',numeric:true,cell:r=>seconds(r.duration)},
      {key:'first',label:'轮次首 Token',numeric:true,cell:r=>seconds(r.turn_ttft)},
      {key:'tps',label:'轮次输出 TPS',numeric:true,cell:r=>perfValue('turnTPS',r.output_tps)},
      {key:'reason',label:'TPS 缺失原因',cell:r=>r.output_tps==null?(backfillReasons[r.tps_reason??'turn_history_unchecked']??'缺少输出证据'):'—'},
      {key:'status',label:'结果',cell:r=>zh(r.status)},
    ]} onPick={row=>go('records',{session:row.session,grain:undefined,bucketAt:undefined})}/>
    <div className="pager"><span>{exact(total)} 条 · 第 {index+1} / {pageCount} 页</span>
      <button disabled={index===0} onClick={()=>setPage(index-1)}>上一页</button>
      <button disabled={index+1>=pageCount} onClick={()=>setPage(index+1)}>下一页</button></div>
  </Panel>
}

const perfLabel:Record<keyof Performance,string>={request:'请求端到端耗时',turn:'轮次耗时',ttft:'请求 TTFT',
  throughput:'请求输出 TPS',codexDuration:'Codex 轮次耗时',turnTTFT:'Codex 轮次首 Token',turnTPS:'Codex 轮次输出 TPS'}
export const codexMetrics=['codexDuration','turnTTFT','turnTPS'] as const
export const requestMetrics=['request','ttft','throughput'] as const
const isTPS=(key:keyof Performance)=>key==='throughput'||key==='turnTPS'
export const perfValue=(key:keyof Performance,value:number|null)=>value==null?'未记录':isTPS(key)?exact(value)+' T/s':seconds(value)
const coverageDate=(sample:Sample,zone:string)=>{
  if(sample.first==null||sample.last==null)return '暂无覆盖日期'
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
  const first=format.format(sample.first), last=format.format(sample.last)
  return first===last?first:first+' 至 '+last
}
const perfEvidence={
  request:'缺少可归属同一模型请求的开始与结束时间，或来源没有记录请求耗时。',
  turn:'轮次包含 Codex 事件配对和 OpenCode 助手消息创建到完成的区间。',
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
  const allowCodex=(!filter.harness||filter.harness==='codex')&&(!filter.grain||filter.grain==='turn')
  const showCodex=allowCodex&&(filter.harness==='codex'||p.codexDuration.n>0||data.groups.harness.some(row=>row.key==='codex'))
  const mainMetrics=showCodex?codexMetrics:p.turn.n&&!p.request.n?['turn'] as const:requestMetrics
  const metrics=(Object.keys(perfLabel) as (keyof Performance)[]).filter(key=>
    !(codexMetrics as readonly string[]).includes(key)||showCodex)
  const [selection,setSelection]=useState<{key:keyof Performance;scope:string}>()
  const scope=JSON.stringify([filter.harness,filter.grain,filter.models])
  const focus=selection?.scope===scope&&metrics.includes(selection.key)?selection.key:
    mainMetrics.find(key=>p[key].n)??metrics.find(key=>p[key].n)??mainMetrics[0]
  const setFocus=(key:keyof Performance)=>setSelection({key,scope})
  const hasTiming=metrics.some(key=>p[key].n)
  const source=filter.harness?info.harnesses[filter.harness]:''
  const recordsFilter={...filter,grain:filter.grain??(showCodex||mainMetrics[0]==='turn'?'turn':'request')}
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
    {key:'missing',label:'缺失',numeric:true,cell:r=>exact(r.sample.missing)},
    {key:'dates',label:'覆盖日期',cell:r=>coverageDate(r.sample,filter.zone)},
  ]
  return <>
    <Panel className="perf-head" title={showCodex?'Codex 轮次性能':[source,mainMetrics[0]==='turn'?'轮次性能':'请求级性能'].filter(Boolean).join(' · ')} actions={<>
      {filter.preset!=='all'&&<button onClick={()=>change({preset:'all',bucketAt:undefined,granularity:'day'})}>查看全部历史</button>}
      {showCodex&&<button className="primary" disabled={busy||timingBusy} onClick={fill}>{busy||timingBusy?'正在读取历史…':'回填 Codex 计时'}</button>}
    </>}>
      <div className="panel-body">
        <Cards cards={mainMetrics.map(key=>({
          label:perfLabel[key]+(showCodex?'':' · P50'),value:perfValue(key,showCodex?p[key].mean:p[key].p50),
          note:exact(p[key].n)+' 个有效样本 · '+coverageDate(p[key],filter.zone),active:focus===key,onClick:()=>setFocus(key)
        }))}/>
        {showCodex&&backfill&&<p role="status">最近回填读取 {backfill.checked} / {backfill.files} 份文件，{backfill.turnTPS} 次配对带输出 TPS，新增或补全 {backfill.written} 条。</p>}
        {showCodex&&!p.codexDuration.n&&!p.turnTTFT.n&&!p.turnTPS.n&&<p className="muted">当前范围没有已配对的 Codex 轮次。可查看全部历史，或从仍可读的本地日志回填。</p>}
      </div>
    </Panel>
    {!showCodex&&!hasTiming&&<div className="coverage-note">{data.summary.records?'当前记录有用量，但缺少可配对的计时事件。扫描仍保留的原始日志可补全计时。':'当前筛选范围没有计时记录。'}</div>}
    {(showCodex||hasTiming)&&<><div className="grid wide-left">
      <Panel title={perfLabel[focus]+'趋势'} actions={<><select aria-label="性能指标" value={focus} onChange={e=>setFocus(e.target.value as keyof Performance)}>
        {metrics.map(id=><option key={id} value={id}>{perfLabel[id]}</option>)}</select>
        <select aria-label="性能粒度" value={filter.grain??''} onChange={e=>change({grain:e.target.value||undefined})}>
        <option value="">所有记录粒度</option><option value="request">请求级</option><option value="turn">轮次级</option></select></>}>
        <TimePlot unit={isTPS(focus)?' T/s':' s'} rows={data.perfTrend} filter={filter} series={series} height={205} zoom empty="所选范围未记录匹配的计时字段"/>
      </Panel>
      <Panel title="指标分布">
        <Plot labels={bands.map(b=>(b.end==null?'≥ ':'')+(isTPS(focus)?Number(b.start.toFixed(2))+' T/s':Number((b.start/1000).toFixed(3))+'s'))}
          series={[{name:'样本数',values:bands.map(b=>b.n),kind:'bar'}]} height={205} empty="该指标尚无样本"/>
      </Panel>
    </div>
    <Panel title="计时证据" className="evidence">
      <div className="panel-body">
        <p>{perfEvidence[focus]}</p>
        {focus==='turnTPS'&&Object.keys(data.turnTPSReasons).length>0&&<p className="muted">{reasonText(data.turnTPSReasons)}</p>}
        {(!filter.harness||filter.harness==='antigravity')&&<p className="muted">Antigravity 以步骤起止计时。输出速率按首 Token 至结束的非推理输出计算，工具调用集中返回时可能偏高。</p>}
        {(!filter.harness||filter.harness==='opencode')&&<p className="muted">OpenCode 从助手消息创建计至流式输出完成，排除之后的工具耗时。</p>}
        {showCodex&&backfill&&Object.keys(backfill.reasons).length>0&&<details><summary>历史回填诊断</summary>{reasonText(backfill.reasons)}</details>}
      </div>
    </Panel>
    </>}
    {(!showCodex||requestMetrics.some(k=>p[k].n>0))&&<Panel title="请求计时覆盖" className="request-performance">
      <DataTable rows={requestMetrics.map(key=>({key,label:perfLabel[key],sample:p[key],metric:key}))} columns={[
        ...columns,{key:'reason',label:'缺失证据',cell:r=>r.sample.missing||!r.sample.n?perfEvidence[r.metric]:'—'},
      ]} onPick={row=>setFocus(row.metric)}/>
    </Panel>}
    {showCodex&&<TurnTable {...props}/>}
    <div className={showCodex?undefined:"grid"}>
      <Panel title="模型性能比较"><DataTable rows={data.perfModels.filter(row=>row[focus].n)
        .sort((a,b)=>b[focus].n-a[focus].n).slice(0,8).map(row=>({...row,sample:row[focus],metric:focus}))}
        columns={columns} onPick={row=>go('records',{models:[row.key]})}/></Panel>
      {!showCodex&&<Panel title={recordsFilter.grain==='turn'?'轮次耗时排行':'请求耗时排行'} actions={openButton('查看日志',()=>go('records',recordsFilter))}>
        <MiniRecords {...props} filter={recordsFilter} slow count={10}/>
      </Panel>}
    </div>
  </>
}
