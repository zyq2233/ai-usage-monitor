import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import appIcon from '../desktop/icons/app.png'
import { englishUI } from './locale'
import { Activity, BarChart3, Boxes, CalendarDays, Calculator, Coins, Database, Download, Folder, House, List,
  Menu, RefreshCw, Settings, ShieldCheck, X, Copy } from 'lucide-react'
import { CachePage, CostPage, ModelsPage, Overview, PerformancePage, RecordsPage, SessionsPage, UsagePage } from './analytics'
import { RatesPage, SettingsPage } from './manage'
import { exact, errorText, invoke, moneyLabel, seconds, timeLabel, zh, type Config, type Dashboard, type Filter,
  type Navigate, type Progress, type Ranges, type Usage, type View } from './types'
import '@fontsource-variable/noto-sans-sc'
import '@fontsource-variable/jetbrains-mono'
import './style.css'

const systemDark=window.matchMedia('(prefers-color-scheme: dark)')
function applyTheme(prefs:Config['preferences']) {
  const {appearance,accent}=prefs
  document.documentElement.dataset.scheme=appearance==='system'?(systemDark.matches?'dark':'light'):appearance
  document.documentElement.dataset.accent=accent
}

const navigation = [
  ['overview','总览',House,'全局用量与采集状态'],['usage','用量分析',BarChart3,'时间趋势与来源对比'],
  ['models','模型分析',Boxes,'完整模型、服务商与家族'],['cache','缓存分析',Database,'缓存读写与覆盖'],
  ['performance','性能分析',Activity,'延迟、耗时与吞吐'],['sessions','项目与会话',Folder,'按项目追踪会话消耗'],
  ['records','请求日志',List,'用量记录与来源依据'],['cost','成本分析',Coins,'用量估值与订阅支付'],
  ['rates','模型定价',Calculator,'本地费率与预算计算'],['settings','设置',Settings,'数据源与历史管理'],
] as const
const analyticsPages = {
  overview:Overview, usage:UsagePage, models:ModelsPage, cache:CachePage,
  performance:PerformancePage, sessions:SessionsPage, records:RecordsPage, cost:CostPage,
}
const ranges:[Ranges,string][]=[['today','今日'],['yesterday','昨日'],['7','7 天'],['30','30 天'],['90','90 天'],['all','全部'],['custom','自定义']]
const grains=[['minute','分钟'],['hour','小时'],['day','日'],['week','周'],['month','月'],['year','年'],['custom','自定义']]
const viewTitles=Object.fromEntries(navigation.map(entry=>[entry[0],entry[1]]))
const dateInput=(zone:string,at=Date.now())=>new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(at)
const defaultFilter = ():Filter => ({preset:'today',granularity:'hour',zone:'UTC',weekStart:1,unit:'minute',bucketSize:15})

function Filters({filter,change,info,page,period}:{filter:Filter;change:(patch:Partial<Filter>)=>void;info:Config;page:View;period?:Dashboard['period']}) {
  const [custom,setCustom]=useState(false)
  const [from,setFrom]=useState(filter.from??dateInput(filter.zone))
  const [to,setTo]=useState(filter.to??dateInput(filter.zone))
  const submit=(e:FormEvent)=>{
    e.preventDefault()
    change({preset:'custom',from,to})
    setCustom(false)
  }
  const hasFilters=filter.harness||filter.models?.length||filter.project||filter.session||filter.status||filter.grain||filter.cache||filter.search||filter.bucketAt||filter.unpriced
  const multi=(filter.models?.length??0)>1
  const focusSession=filter.session
  return <section className="filter-region" aria-label="全局筛选">
    <div className="toolbar filter-row">
      <label>数据源 <select aria-label="数据源" value={filter.harness??''} onChange={e=>change({harness:e.target.value||undefined})}>
        <option value="">全部 Harness</option>
        {Object.entries(info.harnesses).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
      <label>模型 <select className="model-filter" aria-label="模型" value={multi?'multi':filter.models?.[0]??''} onChange={e=>change({models:e.target.value?[e.target.value]:undefined})}>
        <option value="">全部模型</option>{multi&&<option value="multi" disabled>已选 {filter.models?.length} 个模型</option>}
        {info.catalogs.models.map(model=><option value={model.key} key={model.key}>{model.label}</option>)}</select></label>
      <label className="project-filter">项目 <select aria-label="项目" value={filter.project??''} onChange={e=>change({project:e.target.value||undefined})}>
        <option value="">全部项目</option><option value="unknown">未知归属</option>
        {info.catalogs.projects.map(project=><option value={project.id} key={project.id}>{project.alias}</option>)}</select></label>
      {page==='records'&&<><select aria-label="记录状态" value={filter.status??''} onChange={e=>change({status:e.target.value||undefined})}>
        <option value="">全部状态</option>{['success','failed','interrupted','unknown'].map(s=><option value={s} key={s}>{zh(s)}</option>)}</select>
        <select aria-label="记录粒度" value={filter.grain??''} onChange={e=>change({grain:e.target.value||undefined})}>
          <option value="">全部记录粒度</option>{['request','turn','session_delta','session_total'].map(s=><option value={s} key={s}>{zh(s)}</option>)}</select></>}
      <span className="spacer"/>
      <div className="segmented date-segments" aria-label="日期范围">
        {ranges.map(([value,title])=><button key={value} className={filter.preset===value?'active':''} aria-pressed={filter.preset===value}
          onClick={()=>value==='custom'?setCustom(!custom):(setCustom(false),change({preset:value,bucketAt:undefined}))}>
          {value==='custom'&&<CalendarDays size={14}/>} {title}</button>)}
      </div>
    </div>
    <div className="toolbar context-row">
      <label>统计粒度 <select aria-label="时间粒度" value={filter.granularity} onChange={e=>change({granularity:e.target.value,bucketAt:undefined})}>
        {grains.map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label>
      {filter.granularity==='custom'&&<><input aria-label="自定义粒度数值" className="bucket-number" type="number" min={1} max={10080}
        value={filter.bucketSize} onChange={e=>{if(e.target.valueAsNumber>=1&&e.target.valueAsNumber<=10080)change({bucketSize:e.target.valueAsNumber})}}/>
        <select aria-label="自定义粒度单位" value={filter.unit} onChange={e=>change({unit:e.target.value})}>
          {grains.filter(([v])=>['minute','hour','day'].includes(v)).map(([value,label])=><option value={value} key={value}>{label}</option>)}
        </select></>}
      {focusSession&&<button onClick={()=>change({session:undefined})}>会话 {focusSession.slice(0,8)} <X size={12}/></button>}
      {filter.status&&page!=='records'&&<button onClick={()=>change({status:undefined})}>{zh(filter.status)} <X size={12}/></button>}
      {filter.cache&&page!=='cache'&&<button onClick={()=>change({cache:undefined})}>缓存条件 <X size={12}/></button>}
      {filter.search&&page!=='records'&&<button onClick={()=>change({search:undefined})}>搜索条件 <X size={12}/></button>}
      {filter.bucketAt!=null&&<button onClick={()=>change({bucketAt:undefined})}>时段 {timeLabel(filter.bucketAt,filter.zone)} <X size={12}/></button>}
      {filter.unpriced&&<button onClick={()=>change({unpriced:undefined,currency:undefined})}>{zh(filter.unpriced)}缺口 <X size={12}/></button>}
      {hasFilters&&<button onClick={()=>change({harness:undefined,models:undefined,project:undefined,session:undefined,status:undefined,
        grain:undefined,cache:undefined,search:undefined,bucketAt:undefined,unpriced:undefined,currency:undefined})}>清除筛选</button>}
      <span className="spacer"/>
      {period&&<span className="range-label">{period.start==null?'全部已入库时间与未分配历史':`${timeLabel(period.start,period.zone,true)} 至 ${timeLabel(period.end,period.zone,true)}（不含）`} · {period.zone}</span>}
    </div>
    {custom&&<form className="custom-date inline-form" onSubmit={submit}>
      <label>开始 <input aria-label="开始日期" type="date" value={from} onChange={e=>setFrom(e.target.value)} required/></label>
      <label>截止（全天） <input aria-label="截止日期" type="date" value={to} min={from} onChange={e=>setTo(e.target.value)} required/></label>
      <button className="primary">应用日期</button>
    </form>}
  </section>
}

const detailsLabels:Record<string,string> = {
  response_usage_record:'来源响应级用量记录',reported_turn_usage:'来源轮次用量',cumulative_advance:'累计快照差值',
  initial_baseline_unallocated:'未分配的首次累计基线',message_usage:'会话消息用量',cumulative_interval:'累计观测区间',
  settlement_usage:'结算用量',stream_usage_on_settlement:'结算中最后一条流式用量',source_timestamp:'来源时间戳',
  unallocated_interval:'会话历史区间',gen_metadata:'生成元数据',steps:'步骤元数据',
}
function Drawer({record,zone,filter,close,action,go}:{record:Usage;zone:string;filter:Filter;close:()=>void;go:Navigate;
  action:<T,>(name:string,input?:unknown)=>Promise<T|undefined>}) {
  useEffect(()=>{
    const dismiss=(e:KeyboardEvent)=>{if(e.key==='Escape')close()}
    window.addEventListener('keydown',dismiss)
    return ()=>window.removeEventListener('keydown',dismiss)
  },[close])
  return <div className="drawer-wrap" onClick={close}><aside className="drawer" role="dialog" aria-modal="true" aria-label="记录详情" onClick={e=>e.stopPropagation()}>
    <div className="drawer-head"><h2>记录详情</h2><button aria-label="关闭详情" onClick={close} autoFocus><X size={17}/></button></div>
    <dl className="detail-grid">
      <div><dt>记录 ID</dt><dd title={record.id}>{record.id.slice(0,20)}…</dd></div>
      <div><dt>状态与粒度</dt><dd>{zh(record.status)} · {zh(record.grain)}</dd></div>
      <div><dt>发生时间</dt><dd>{timeLabel(record.at,zone,true)}</dd></div>
      <div><dt>时间依据</dt><dd>{detailsLabels[record.time_basis]??zh(record.time_basis)}</dd></div>
      <div><dt>Harness</dt><dd>{zh(record.harness)}</dd></div>
      <div><dt>完整模型 ID</dt><dd>{record.model??'未知模型'}</dd></div>
      <div><dt>服务商</dt><dd>{record.provider??'未知'}</dd></div>
      <div><dt>服务档位 / 推理强度</dt><dd>{zh(record.tier)} / {zh(record.effort)}</dd></div>
      <div><dt>TTFT</dt><dd>{seconds(record.ttft)}</dd></div>
      <div><dt>{zh(record.grain)}耗时</dt><dd>{seconds(record.duration)}</dd></div>
    </dl>
    <div className="drawer-section">
      <h3>Token 与字段状态</h3>
      <dl className="setting-list">
        {Object.entries({total:record.total,input:record.input,cacheRead:record.cache_read,cacheWrite:record.cache_write,
          output:record.output,reasoning:record.reasoning,sourceTotal:record.source_total}).map(([key,value])=><div key={key}>
          <dt>{zh(key)}</dt><dd>{exact(value)} <small>{zh(record.fields[key])}</small></dd></div>)}
      </dl>
    </div>
    <div className="drawer-section">
      <h3>计费依据</h3>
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
      <button onClick={()=>void action('export',{format:'json',filter:{...filter,preset:'all',id:record.id}})}><Download size={15}/>导出此记录</button>
      <button onClick={()=>{close();go('sessions',{session:record.session})}}>查看会话</button></div>
  </aside></div>
}

const taskLabels:Record<string,string>={scan:'采集',backup:'备份',restore:'恢复',export:'导出',priceSave:'保存费率与刷新估值',
  historyDelete:'历史删除',diagnostic:'来源诊断',payment:'保存订阅',paymentEdit:'更新订阅',paymentDelete:'删除订阅',
  rename:'保存别名',reparse:'历史重解析',revalue:'费率重算',timingBackfill:'Codex 计时回填',officialPriceCheck:'读取官方价格',
  officialPriceConfirm:'保存官方参考费率'}

function App() {
  const [page,setPage]=useState<View>(()=>new URLSearchParams(location.search).get('view')==='settings'?'settings':'overview')
  const [stack,setStack]=useState<{page:View;filter:Filter}[]>([])
  const [info,setInfo]=useState<Config|null>(null)
  const [filter,setFilter]=useState(defaultFilter)
  const [query,setQuery]=useState<{page?:View;data?:Dashboard;error?:string;loading?:boolean}>({loading:true})
  const [startupError,setStartupError]=useState('')
  const [operation,setOperation]=useState<Progress|null>(null)
  const [notice,setNotice]=useState<{message:string;error?:boolean}|null>(null)
  const [record,setRecord]=useState<Usage|null>(null)
  const [revision,setRevision]=useState(0)
  const [menu,setMenu]=useState(false)
  const visitedPerformance=useRef(false)
  const refresh=useCallback(async ()=>{
    const next=await invoke<Config>('config')
    applyTheme(next.preferences)
    setInfo(next)
    setFilter(f=>({...f,zone:next.preferences.zone,weekStart:next.preferences.weekStart}))
    setRevision(number=>number+1)
  },[])
  useEffect(()=>{
    if(info?.preferences.appearance!=='system')return
    const changeTheme=()=>{
      applyTheme(info.preferences)
      setInfo(prior=>prior?{...prior}:prior)
    }
    systemDark.addEventListener('change',changeTheme)
    return ()=>systemDark.removeEventListener('change',changeTheme)
  },[info?.preferences])
  const clearRecord=useCallback(()=>setRecord(null),[])
  useEffect(()=>{
    if(!window.usage){setStartupError('请使用 Windows 桌面应用启动。');return}
    void refresh().catch(error=>setStartupError(errorText(error)))
    return window.usage.subscribe(event=>{
      setOperation(event)
      if(event.type==='complete') {
        void refresh().catch(error=>setNotice({message:errorText(error),error:true}))
      } else if (event.type==='error') setNotice({message:errorText(event.code),error:true})
    })
  },[refresh])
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
  const change=(patch:Partial<Filter>)=>setFilter(f=>({...f,...patch}))
  const openPerformance=(explicit?:Partial<Filter>)=>{
    if(visitedPerformance.current)return
    visitedPerformance.current=true
    if(!explicit?.preset && filter.preset==='today')change({preset:'30',granularity:'day'})
  }
  const go:Navigate=(next,patch)=>{
    if (next!==page||patch) setStack(rows=>[...rows.slice(-20),{page,filter}])
    if(next==='performance')openPerformance(patch)
    if(patch)change(patch)
    setPage(next)
    setMenu(false)
    if(next!==page){clearRecord();document.querySelector('main')?.scrollTo(0,0)}
  }
  const back=()=>{
    if(!stack.length)return
    const previous=stack.at(-1)!
    setStack(stack.slice(0,-1))
    setPage(previous.page)
    setFilter(previous.filter)
    clearRecord()
  }
  const sidebar=(next:View)=>{
    if(next===page)return
    if(next==='performance')openPerformance()
    setStack([])
    setPage(next)
    setMenu(false)
    clearRecord()
    document.querySelector('main')?.scrollTo(0,0)
  }
  const heading=navigation.find(entry=>entry[0]===page)!
  const Icon=heading[2], active=operation&&['start','progress','cancel'].includes(operation.type)
  const dateLabel=info?timeLabel(info.stats.scan?.finished,filter.zone,true):'未记录'
  const usageLabel=info?timeLabel(info.stats.last,filter.zone,true):'未记录'
  const data=query.page===page?query.data:undefined
  const Analysis=page==='rates'||page==='settings'?null:analyticsPages[page]
  return <div className="shell">
    <aside className={'sidebar '+(menu?'menu-open':'')}>
      <div className="brand"><img className="brand-icon" src={appIcon} alt=""/>
        <div><strong>AI Usage Monitor</strong><small>本地用量分析</small></div></div>
      <nav aria-label="页面导航">
        {navigation.map(([id,title,NavIcon])=><button key={id} aria-label={title} aria-current={page===id?'page':undefined}
          className={page===id?'current':''} onClick={()=>sidebar(id)}><NavIcon size={19}/><span>{title}</span></button>)}
      </nav>
      <div className="sidebar-status">
        <div className="status-title"><Database size={16}/> 采集状态</div>
        {info&&Object.entries(info.harnesses).map(([key,label])=>{
          const source=info.sources.find(s=>s.harness===key&&s.enabled)
          return <div className={'health '+(source?.status??'')} key={key}><i/><span>{label}</span><small>{source?zh(source.status):'未配置'}</small></div>
        })}
        <div className="status-footer"><ShieldCheck size={15}/> 本地统计 · 只读采集</div>
      </div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <button className="mobile-menu" aria-label="导航" onClick={()=>setMenu(!menu)}><Menu size={20}/></button>
        <Icon className="page-icon" size={24}/>
        <h1>{heading[1]}</h1><span className="page-description">{heading[3]}</span>
        <span className="spacer"/>
        {info?.test&&<span className="test-badge">独立数据库 · 测试数据</span>}
        {info&&<button className={'refresh-badge '+(info.preferences.refresh?'enabled':'')} onClick={()=>go('settings')}>
          <RefreshCw size={13} className={active&&operation.command==='scan'?'spin':''}/>{info.preferences.refresh?`自动刷新 · ${info.preferences.refresh} 秒`:'自动刷新已关闭'}</button>}
        <span className="last-scan">最近采集 {dateLabel}</span>
      </header>
      {Analysis&&info&&<Filters filter={filter} change={change} info={info} page={page} period={data?.period}/>}
      <main>
        {startupError&&<div className="state error"><h2>启动失败</h2><p>{startupError}</p></div>}
        {!info&&!startupError&&<div className="state"><div className="thin-progress"/><h2>正在打开自有数据库</h2></div>}
        {stack.length>0&&<div className="back-row"><button className="text-button" onClick={back}>‹ 返回 {viewTitles[stack.at(-1)!.page]}</button></div>}
        {Analysis&&info&&query.page===page&&query.error&&<div className="state error"><h2>查询失败</h2><p>{query.error}</p><button onClick={()=>setRevision(n=>n+1)}>重试</button></div>}
        {Analysis&&info&&(!data&&!query.error||data&&query.loading)&&<div className="thin-progress" aria-label="查询加载中"/>}
        {Analysis&&info&&data&&<>
          {!data.summary.records?<div className="inline-state">当前范围没有用量记录。
            {filter.preset!=='all'&&<button className="text-button" onClick={()=>change({preset:'all'})}>查看全部历史</button>}
            {info.stats.records===0&&<button className="text-button" onClick={()=>go('settings')}>查看数据源</button>}</div>:
            data.hasUnknown>0&&<div className="inline-state partial">部分记录缺少时间、模型、服务商或总量 · {exact(data.hasUnknown)} / {exact(data.summary.records)} 条</div>}
          <Analysis data={data} info={info} filter={filter} change={change} go={go} action={action} revision={revision} detail={setRecord}
            timingBusy={Boolean(active&&operation?.command==='timingBackfill')}/>
        </>}
        {page==='rates'&&info&&<RatesPage info={info} action={action} revision={revision}/>}
        {page==='settings'&&info&&<SettingsPage info={info} action={action} revision={revision} progress={operation} filter={filter}/>}
      </main>
      <footer className="statusbar"><span className="health available"><i/>离线采集</span>
        {active&&<span>{taskLabels[operation.command]??operation.command} · {operation.type==='cancel'?'取消中':
          operation.current!=null?`${operation.current} / ${operation.total??operation.files??'…'}`:operation.processed!=null?`${operation.processed} / ${operation.files} 个文件`:operation.stage??'处理中'}</span>}
        <span className="spacer"/><span>最近用量 {usageLabel}</span><span>v{info?.version??'2.1.1'}</span></footer>
    </div>
    {notice&&<div role={notice.error?'alert':'status'} className={'toast '+(notice.error?'error':'')}><span>{notice.message}</span>
      <button aria-label="关闭提示" onClick={()=>setNotice(null)}><X size={15}/></button></div>}
    {record&&<Drawer record={record} zone={filter.zone} filter={filter} close={clearRecord} action={action} go={go}/>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
