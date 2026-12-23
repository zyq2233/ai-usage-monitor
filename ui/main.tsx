import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { englishUI } from './locale'
import { CheckCircle2, CircleAlert, Copy, Database, Download, Info, X } from 'lucide-react'
import { Sidebar, QuickFind, Header, Filters } from './navigation'
import { CachePage, ModelsPage, RecordsPage, SessionsPage, UsagePage } from './analytics'
import { Overview } from './overview'
import { CostPage } from './cost'
import { PerformancePage } from './performance'
import { RatesPage, SettingsPage } from './manage'
import { exact, errorText, invoke, moneyLabel, seconds, timeLabel, zh, type Config, type Dashboard, type Filter,
  type Navigate, type Progress, type Usage, type View } from './types'
import '@fontsource-variable/noto-sans-sc'
import '@fontsource-variable/jetbrains-mono'
import './style.css'

const systemDark=window.matchMedia('(prefers-color-scheme: dark)')
function applyTheme(prefs:Config['preferences']) {
  const {appearance,accent}=prefs
  document.documentElement.dataset.scheme=appearance==='system'?(systemDark.matches?'dark':'light'):appearance
  document.documentElement.dataset.accent=accent
}

const analyticsPages = {
  overview:Overview, usage:UsagePage, models:ModelsPage, cache:CachePage,
  performance:PerformancePage, sessions:SessionsPage, records:RecordsPage, cost:CostPage,
}
const defaultFilter = ():Filter => ({preset:'today',granularity:'hour',zone:'UTC',weekStart:1,unit:'minute',bucketSize:15})

const detailsLabels:Record<string,string> = {
  streamed_message:'助手流式输出',step_start:'步骤开始时间',step_end:'步骤完成时间',
  response_usage_record:'来源响应级用量记录',reported_turn_usage:'来源轮次用量',cumulative_advance:'累计快照差值',
  initial_baseline_unallocated:'未分配的首次累计基线',message_usage:'会话消息用量',cumulative_interval:'累计观测区间',
  settlement_usage:'结算用量',stream_usage_on_settlement:'结算中最后一条流式用量',source_timestamp:'来源时间戳',
  unallocated_interval:'会话历史区间',gen_metadata:'生成元数据',steps:'步骤元数据',
}
function Drawer({record,zone,filter,close,action,go}:{record:Usage;zone:string;filter:Filter;close:()=>void;go:Navigate;
  action:<T,>(name:string,input?:unknown)=>Promise<T|undefined>}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{dialog.current?.showModal()},[])
  return <dialog ref={dialog} className="drawer" aria-label="记录详情" onCancel={close}
    onClick={event=>{if(event.target===dialog.current)close()}}><div>
    <div className="drawer-head"><h2>记录详情</h2><button aria-label="关闭详情" onClick={close} autoFocus><X size={17}/></button></div>
    <div className="drawer-amount"><small>总 Token</small><strong>{exact(record.total)}</strong>
      <span className={'record-status '+record.status}><i/>{zh(record.status)}</span></div>
    <dl className="detail-grid">
      <div><dt>记录 ID</dt><dd title={record.id}>{record.id.slice(0,20)}…</dd></div>
      <div><dt>状态与粒度</dt><dd>{zh(record.status)} · {zh(record.grain)}</dd></div>
      <div><dt>发生时间</dt><dd>{timeLabel(record.at,zone,true)}</dd></div>
      <div><dt>时间依据</dt><dd>{detailsLabels[record.time_basis]??zh(record.time_basis)}</dd></div>
      <div><dt>Harness</dt><dd>{zh(record.harness)}</dd></div>
      <div><dt>完整模型 ID</dt><dd>{record.model??'未知模型'}</dd></div>
      <div><dt>服务商</dt><dd>{record.provider==='provider-code:24'&&(record.model?.startsWith('gemini-')||record.model==='model-code:1532')
        ?'Google · provider-code:24':record.provider==='custom'?'自定义接入 · custom':record.provider??'未知'}</dd></div>
      <div><dt>服务档位 / 推理强度</dt><dd>{zh(record.tier)} / {zh(record.effort)}</dd></div>
      <div><dt>TTFT</dt><dd>{seconds(record.ttft)}</dd></div>
      {record.generation_ms!=null&&<div><dt>生成时长</dt><dd>{seconds(record.generation_ms)}</dd></div>}
      <div><dt>{zh(record.grain)}耗时</dt><dd>{seconds(record.duration)}</dd></div>
    </dl>
    <div className="drawer-section">
      <h3>Token 与字段状态</h3>
      {record.partial&&<p className="muted">分项不完整 · 非缓存输入 {exact(record.partial.fresh)} · 可见输出 {exact(record.partial.visible)}</p>}
      <dl className="setting-list">
        {Object.entries({total:record.total,input:record.input,cacheRead:record.cache_read,cacheWrite:record.cache_write,
          output:record.output,reasoning:record.reasoning,sourceTotal:record.source_total}).map(([key,value])=><div key={key}>
          <dt>{zh(key)}</dt><dd>{exact(value)} <small>{zh(record.fields[key])}</small></dd></div>)}
      </dl>
    </div>
    <div className="drawer-section">
      <h3>计费依据</h3>
      {record.referenceReason&&<p className="muted">{({
        identity:'缺少模型或接入渠道',baseline:'首次累计不能按请求估价',no_rate:'参考日期没有有效费率',
        calendar:'DeepSeek 峰谷日历未覆盖该年份',counters:'缺少计价分项',context:'累计用量缺少单次上下文长度',
        check_disabled:'请核对停用规则与适用范围',scope:'请核对上下文、档位与缓存写入规则'
      } as Record<string,string>)[record.referenceReason]}</p>}
      <dl className="setting-list">
        <div><dt>来源报告费用</dt><dd>{record.reported&&record.currency?`${record.currency} ${record.reported}`:'未记录'}</dd></div>
        {(['historical','reference'] as const).map(kind=><div key={kind}><dt>{zh(kind)}</dt>
          <dd>{record[kind].length?record[kind].map(v=><span key={v.rateId} title={'费率 '+v.rateId}>{moneyLabel(v)} · {v.rateId.slice(0,8)} </span>):'未定价'}</dd></div>)}
      </dl>
      {[...record.historical,...record.reference].map(estimate=><dl className="setting-list breakdown" key={estimate.rateId}>
        {Object.entries(estimate.breakdown).map(([bucket,amount])=><div key={bucket}><dt>{bucket==='input'?'未缓存输入':zh(bucket)}</dt><dd>{estimate.currency} {amount}</dd></div>)}
      </dl>)}
    </div>
    <div className="drawer-section"><h3>来源</h3>
      <dl className="setting-list"><div><dt>格式</dt><dd>{record.schema}</dd></div><div><dt>Harness 版本</dt><dd>{zh(record.version)}</dd></div>
        <div><dt>记账依据</dt><dd>{detailsLabels[record.basis]??record.basis}</dd></div><div><dt>脱敏定位</dt><dd>{record.file.slice(0,10)} · {record.loc??'—'}</dd></div></dl>
    </div>
    <div className="drawer-actions"><button onClick={()=>void action('copyId',{id:record.id})}><Copy size={15}/>复制记录 ID</button>
      <button onClick={()=>void action('export',{format:'json',filter:{preset:'all',zone,referenceAt:filter.referenceAt,id:record.id}})}><Download size={15}/>导出此记录</button>
      <button onClick={()=>{close();go('sessions',{session:record.session})}}>查看会话</button></div>
  </div></dialog>
}

const taskLabels:Record<string,string>={scan:'采集',backup:'备份',restore:'恢复',export:'导出',priceSave:'保存费率与刷新估值',
  historyDelete:'历史删除',diagnostic:'来源诊断',payment:'保存订阅',paymentEdit:'更新订阅',paymentDelete:'删除订阅',
  rename:'保存别名',reparse:'历史重解析',revalue:'费率重算',timingBackfill:'Codex 计时回填',officialPriceCheck:'读取官方价格',
  officialPriceConfirm:'保存官方参考费率'}

function App() {
  const [page,setPage]=useState<View>(()=>new URLSearchParams(location.search).get('view')==='settings'?'settings':'overview')
  const [stack,setStack]=useState<{page:View;filter:Filter}[]>([])
  const [info,setInfo]=useState<Config|null>(null)
  const [globalFilter,setFilter]=useState(defaultFilter)
  // An implicit performance source must not narrow other reports.
  const filter=useMemo(()=>{
    if(page!=='performance'||globalFilter.harness||!info)return globalFilter
    const {models,health}=info.catalogs
    const selected=models.filter(m=>globalFilter.models?.includes(m.key))
    const harness=selected[0]?.harnesses[0]??health.find(h=>h.harness==='codex')?.harness??health[0]?.harness??'codex'
    return {...globalFilter,harness,models:globalFilter.models?.filter(key=>selected.some(m=>m.key===key&&m.harnesses.includes(harness)))}
  },[globalFilter,page,info])
  const [query,setQuery]=useState<{page?:View;data?:Dashboard;error?:string;loading?:boolean}>({loading:true})
  const [startupError,setStartupError]=useState('')
  const [operation,setOperation]=useState<Progress|null>(null)
  const [notice,setNotice]=useState<{message:string;error?:boolean}|null>(null)
  const [record,setRecord]=useState<Usage|null>(null)
  const [revision,setRevision]=useState(0)
  const [finder,setFinder]=useState(false)
  const [collapsed,setCollapsed]=useState(false)
  const lastDay=useRef('')
  const preferences=useRef<Config['preferences']|null>(null)
  const refresh=useCallback(async (refreshData=true)=>{
    const next=await invoke<Config>('config')
    preferences.current=next.preferences
    applyTheme(next.preferences)
    setInfo(next)
    setFilter(f=>f.zone===next.preferences.zone&&f.weekStart===next.preferences.weekStart?f:
      {...f,zone:next.preferences.zone,weekStart:next.preferences.weekStart,bucketAt:undefined})
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:next.preferences.zone}).format(Date.now())
    if(refreshData||lastDay.current!==today)setRevision(number=>number+1)
    lastDay.current=today
  },[])
  useEffect(()=>{
    // Subscribe before the first config read. A scheme change can arrive between that read and React's next effect.
    const changeTheme=()=>{
      const prefs=preferences.current
      if(prefs?.appearance!=='system')return
      applyTheme(prefs)
      setInfo(prior=>prior?{...prior}:prior)
    }
    systemDark.addEventListener('change',changeTheme)
    return ()=>systemDark.removeEventListener('change',changeTheme)
  },[])
  const clearRecord=useCallback(()=>setRecord(null),[])
  useEffect(()=>{
    if(!window.usage){setStartupError('请使用 Windows 桌面应用启动。');return}
    void refresh().catch(error=>setStartupError(errorText(error)))
    return window.usage.subscribe(event=>{
      setOperation(event)
      if(event.type==='complete') {
        const scan=event.result
        const unchanged=event.command==='scan'&&scan?.files===scan?.unchanged&&!scan?.inserted&&!scan?.updated
        void refresh(!unchanged&&!['backup','export'].includes(event.command)).catch(error=>setNotice({message:errorText(error),error:true}))
      } else if (event.type==='error') setNotice({message:errorText(event.code),error:true})
    })
  },[refresh])
  useEffect(()=>{
    if (!notice || notice.error || notice.message.endsWith('…')) return
    const timer=window.setTimeout(()=>setNotice(null),4000)
    return ()=>window.clearTimeout(timer)
  },[notice])
  useEffect(()=>{
    const keys=(e:KeyboardEvent)=>{
      if (e.isComposing || record) return
      if ((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault()
        setFinder(open=>!open)
      }
      if (e.key==='Escape') setFinder(false)
    }
    document.addEventListener('keydown',keys)
    return ()=>document.removeEventListener('keydown',keys)
  },[record])
  const queryKey=JSON.stringify({...filter,view:page})
  useEffect(()=>{
    if(!info||page==='settings'||page==='rates')return
    let live=true
    setQuery(previous=>({page,data:previous.page===page?previous.data:undefined,loading:true}))
    invoke<Dashboard>('dashboard',JSON.parse(queryKey)).then(data=>{if(live)setQuery({page,data})},
      error=>{if(live)setQuery({page,error:errorText(error)})})
    return ()=>{live=false}
  },[Boolean(info),queryKey,revision,page])
  const action=useCallback(async <T,>(name:string,input?:unknown):Promise<T|undefined>=>{
    const labels=taskLabels[name]
    if (labels&&name!=='scan') setNotice({message:labels+(englishUI?' · ':'')+'进行中…'})
    try {
      const value=await invoke<T>(name,input)
      if (labels&&name!=='scan') setNotice(value==null?null:{message:labels+(englishUI?' · ':'')+'已完成'})
      if(['source','toggleSource','preferences','priceSave','officialPriceConfirm','payment','paymentEdit','paymentDelete','historyDelete','rename'].includes(name) ||
        name==='exchangeRefresh' && (value as {updated?:number})?.updated)await refresh()
      return value
    } catch(error) {
      setNotice({message:errorText(error),error:true})
      return undefined
    }
  },[refresh])
  const change=useCallback((patch:Partial<Filter>)=>setFilter(f=>({...f,...patch})),[])
  const go=useCallback<Navigate>((next,patch)=>{
    if (next!==page||patch) setStack(rows=>[...rows.slice(-20),{page,filter:globalFilter}])
    if(patch)change(patch)
    setPage(next)
    if(next!==page||patch){clearRecord();document.querySelector('main')?.scrollTo(0,0)}
  },[page,globalFilter,change,clearRecord])
  const back=()=>{
    if(!stack.length)return
    const previous=stack.at(-1)!
    document.querySelector('main')?.scrollTo(0,0)
    setStack(stack.slice(0,-1))
    setPage(previous.page)
    setFilter({...previous.filter,zone:filter.zone,weekStart:filter.weekStart})
    clearRecord()
  }
  const sidebar=(next:View)=>{
    if(next===page)return
    setStack([])
    setPage(next)
    clearRecord()
    document.querySelector('main')?.scrollTo(0,0)
  }
  const active=operation&&['start','progress','cancel'].includes(operation.type)
  const scanning=Boolean(active&&operation?.command==='scan')
  const data=query.page===page?query.data:undefined
  const Analysis=page==='rates'||page==='settings'?null:analyticsPages[page]
  const loading=Boolean(Analysis&&info&&(query.page!==page||query.loading))
  // Keep chart instances and local controls intact while scan progress updates the sidebar.
  const timingBusy=Boolean(active&&operation?.command==='timingBackfill')
  const analysis=useMemo(()=>Analysis&&info&&data?<Analysis data={data} info={info} filter={filter}
    change={change} go={go} action={action} revision={revision} detail={setRecord} timingBusy={timingBusy}/>:null,
    [Analysis,info,data,filter,change,go,action,revision,timingBusy])
  return <div className={'shell'+(collapsed?' collapsed':'')}>
    <Sidebar info={info} navigate={sidebar} page={page} progress={operation} openSearch={()=>setFinder(true)}
      collapsed={collapsed} collapse={()=>setCollapsed(value=>!value)}
      theme={()=>void action('preferences',{appearance:document.documentElement.dataset.scheme==='dark'?'light':'dark'})}/>
    <div className="workspace">
      {info&&<Header info={info} page={page} previous={stack.at(-1)?.page} back={back} filter={filter} period={data?.period}
        change={change} loading={loading} scan={()=>void action(scanning?'cancelScan':'scan')} scanning={scanning}/>}
      {Analysis&&info&&<Filters filter={filter} change={change} info={info} page={page}/>}
      <main className={'page-'+page} aria-busy={loading}>
        {startupError&&<div className="state error"><h2>启动失败</h2><p>{startupError}</p></div>}
        {!info&&!startupError&&<div className="state"><div className="thin-progress"/><h2>正在打开本地账本</h2></div>}
        {Analysis&&info&&query.page===page&&query.error&&<div className="state error"><h2>查询失败</h2><p>{query.error}</p><button onClick={()=>setRevision(n=>n+1)}>重试</button></div>}
        {Analysis&&info&&!data&&loading&&<div className="loading-rows" aria-hidden="true"><div/><div/><div/></div>}
        {Analysis&&info&&data&&<>
          {!data.summary.records&&page!=='performance'&&<div className="empty-summary">
            <Database size={24}/><div><h2>{info.stats.records?'当前范围没有用量记录。':'还没有用量记录'}</h2>
              <p>{scanning?'正在扫描本机记录，完成后将自动更新。':info.stats.records?'试试其他日期或清除筛选条件。':'检查数据源路径，或手动扫描本机记录。'}</p></div>
            <span className="spacer"/>
            {!!info.stats.records&&<button onClick={()=>change({preset:'all',bucketAt:undefined,granularity:'day'})}>查看全部历史</button>}
            {!info.stats.records&&<button onClick={()=>go('settings')}>查看数据源</button>}
          </div>}
          {analysis}
          {data.boundary>0&&<div className="coverage-note"><Info size={14}/>{exact(data.boundary)} 条累计记录跨越日期边界，未计入当前范围</div>}
          {data.outside?.records>0&&<div className="coverage-note"><Info size={14}/>未分配至趋势图 · {exact(data.outside.records)} 条 · {exact(data.outside.total)} Token · 无日期、缺少起点或跨越统计区间</div>}
          {data.hasUnknown>0&&<div className="coverage-note"><Info size={14}/>部分记录缺少时间、模型、服务商或总量 · {exact(data.hasUnknown)} / {exact(data.summary.records)} 条</div>}
        </>}
        {page==='rates'&&info&&<RatesPage info={info} action={action} revision={revision}/>}
        {page==='settings'&&info&&<SettingsPage info={info} action={action} revision={revision} progress={operation} filter={filter}/>}
      </main>
      {active&&operation.command!=='scan'&&<div className="operation">
        {taskLabels[operation.command]??operation.command} · {operation.current!=null?`${operation.current} / ${operation.total??operation.files??'…'}`:'处理中'}
      </div>}
    </div>
    {notice&&<div role={notice.error?'alert':'status'} className={'toast '+(notice.error?'error':'')}>
      {notice.error?<CircleAlert size={17}/>:<CheckCircle2 size={17}/>}<span>{notice.message}</span>
      <button aria-label="关闭提示" onClick={()=>setNotice(null)}><X size={15}/></button></div>}
    {record&&<Drawer record={record} zone={filter.zone} filter={filter} close={clearRecord} action={action} go={go}/>}
    {finder&&info&&<QuickFind info={info} go={go} close={()=>setFinder(false)}/>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
