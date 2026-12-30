import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Activity, ArrowLeft, ArrowUpRight, Box, Boxes, CalendarDays, Calculator, ChartNoAxesCombined,
  Check, ChevronDown, Clock3, Coins, Command, CornerDownLeft, Database, Folder, Folders, LayoutDashboard,
  Layers, ListFilter, ListTree, Moon, PanelLeftClose, PanelLeftOpen, RefreshCw, Search, Settings, Sun, X } from 'lucide-react'
import appIcon from '../desktop/icons/app.png'
import { dayLabel, exact, timeLabel, zh, type Config, type Filter, type Navigate, type Period,
  type Progress, type Ranges, type View } from './types'

const navigation = [
  ['overview','总览',LayoutDashboard],['usage','用量分析',ChartNoAxesCombined],
  ['models','模型分析',Boxes],['cache','缓存分析',Database],['performance','性能分析',Activity],
  ['sessions','项目与会话',Folders],['records','请求日志',ListTree],
  ['cost','成本分析',Coins],['rates','模型定价',Calculator],['settings','设置',Settings],
] as const
const groupTitles:Record<string,string>={overview:'统计',sessions:'工作记录',cost:'费用'}
export const viewTitles=Object.fromEntries(navigation.map(([id,label])=>[id,label]))
const ranges:[Ranges,string][]=[['today','今日'],['yesterday','昨日'],['7','7 天'],['30','30 天'],['90','90 天'],['all','全部']]
const grains=[['minute','分钟'],['hour','小时'],['day','日'],['week','周'],['month','月'],['year','年'],['custom','自定义']]
const filterFields=['harness','models','project','session','status','grain','cache','search','bucketAt','unpriced','currency','tier','effort','referenceAt'] as const
const clear=Object.fromEntries(filterFields.map(key=>[key,undefined]))

export function Sidebar({info,page,navigate,openSearch,collapsed,collapse,progress,theme}:{
  info:Config|null; page:View; navigate:(page:View)=>void; openSearch:()=>void; collapsed:boolean
  collapse:()=>void; progress:Progress|null; theme:()=>void
}) {
  const scanning=progress?.command==='scan' && ['progress','start','cancel'].includes(progress.type)
  const updated=info?.stats.scan?.finished
  const dark=document.documentElement.dataset.scheme!=='light'
  const title=collapsed?'展开导航':'收起导航'
  return <aside className="sidebar">
    <div className="brand"><img src={appIcon} alt="" width="34" height="34"/><strong>AI Usage Monitor</strong></div>
    <button className="quick-search" onClick={openSearch} title="快速查找 (Ctrl+K)" aria-label="快速查找">
      <Search size={16}/><span>快速查找</span><kbd>Ctrl K</kbd>
    </button>
    <nav aria-label="页面导航">
      {navigation.map(([id,label,Icon])=><div key={id} className={'nav-item nav-'+id}>
        {groupTitles[id]&&<div className="nav-section">{groupTitles[id]}</div>}
        <button title={label} aria-label={label} aria-current={page===id?'page':undefined} onClick={()=>navigate(id)}>
          <Icon size={18}/><span>{label}</span>
        </button>
      </div>)}
    </nav>
    <div className="side-bottom">
      {info&&<button className="collection" onClick={()=>navigate('settings')} title={updated?timeLabel(updated,info.preferences.zone,true):'等待首次扫描'}>
        <span className={'health '+(scanning?'busy':info.stats.scan?.state==='done'?'available':info.stats.scan?.state??'')}><i/>
          <span>{scanning?'正在扫描':info.preferences.refresh?'自动采集':'手动采集'}</span>
        </span>
        <small>{scanning?exact(progress.processed??0)+' / '+exact(progress.files):updated?timeLabel(updated,info.preferences.zone).slice(-5):'—'}</small>
      </button>}
      <div className="side-tools">
        <small>v{info?.version??'…'}</small>
        <button className="bare" onClick={theme} title={dark?'切换为浅色':'切换为深色'} aria-label={dark?'切换为浅色':'切换为深色'}>{dark?<Sun size={17}/>:<Moon size={17}/>}</button>
        <button className="bare collapse" onClick={collapse} title={title} aria-label={title}>{collapsed?<PanelLeftOpen size={17}/>:<PanelLeftClose size={17}/>}</button>
      </div>
    </div>
  </aside>
}

export function QuickFind({info,go,close}:{info:Config;go:Navigate;close:()=>void}) {
  const modal=useRef<HTMLDialogElement>(null)
  const [search,setSearch]=useState('')
  const [index,setIndex]=useState(0)
  const term=search.trim().toLowerCase()
  const hits=[
    ...navigation.map(([page,label,icon])=>({icon,title:label,group:'页面',search:page+' '+label,run:()=>go(page)})),
    ...info.catalogs.models.map(row=>({icon:Box,title:row.label,group:'模型',search:row.label,run:()=>go('models',{harness:undefined,models:[row.key]})})),
    ...info.catalogs.projects.map(row=>({icon:Folder,title:row.alias,group:'项目',search:row.alias,run:()=>go('sessions',{project:row.id,session:undefined})})),
  ].filter(item=>item.search.toLowerCase().includes(term)).slice(0,40)
  if (term) hits.push({icon:ListFilter,title:'在请求日志中搜索 “'+search.trim()+'”',group:'日志',search:term,run:()=>go('records',{search:search.trim()})})
  function pick(position:number) { const item=hits[position]; if(item){close();item.run()} }
  useEffect(()=>{modal.current?.showModal()},[])
  useEffect(()=>{document.getElementById('result-'+index)?.scrollIntoView({block:'nearest'})},[index])
  return <dialog ref={modal} className="find-dialog" aria-label="快速查找" onCancel={close}
    onClick={e=>{if(e.target===modal.current)close()}}>
    <div>
      <label className="query-line"><Search size={20}/>
        <input autoFocus value={search} placeholder="跳转页面、筛选模型或项目" aria-label="搜索页面、模型和项目" maxLength={120}
          role="combobox" aria-expanded="true" aria-controls="quick-results" aria-activedescendant={'result-'+index}
          onChange={e=>{setSearch(e.target.value);setIndex(0)}} onKeyDown={e=>{
            if(e.nativeEvent.isComposing)return
            if(e.key==='Enter'){e.preventDefault();pick(index)}
            if(e.key==='ArrowDown'||e.key==='ArrowUp'){
              e.preventDefault()
              setIndex((index+(e.key==='ArrowUp'?-1:1)+hits.length)%hits.length)
            }
          }}/>
        <button onClick={close}>Esc</button>
      </label>
      <div className="results" role="listbox" id="quick-results">
        {hits.map(({icon:Icon,title,group},i)=><button key={i} id={'result-'+i} role="option" aria-selected={i===index}
          onPointerMove={()=>setIndex(i)} onClick={()=>pick(i)} tabIndex={-1}>
          <Icon size={17}/><span>{title}</span><small>{group}</small>{i===index?<CornerDownLeft size={15}/>:<ArrowUpRight size={15}/>}
        </button>)}
      </div>
      <div className="find-footer"><Command size={14}/> ↑ ↓ 选择 <CornerDownLeft size={14}/> 打开</div>
    </div>
  </dialog>
}

type FilterProps={filter:Filter;change:(patch:Partial<Filter>)=>void;info:Config;page:View;period?:Period}

function DateRange({filter,change}:Pick<FilterProps,'filter'|'change'>) {
  const root=useRef<HTMLDivElement>(null)
  const [custom,setCustom]=useState(false)
  const [from,setFrom]=useState('')
  const [to,setTo]=useState('')
  useEffect(()=>{
    if (!custom) return
    const away=(e:PointerEvent)=>{if (!root.current?.contains(e.target as Node)) setCustom(false)}
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')setCustom(false)}
    document.addEventListener('pointerdown',away)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',away);document.removeEventListener('keydown',escape)}
  },[custom])
  const choose=(preset:Ranges)=>{
    const short=preset==='today'||preset==='yesterday'||(preset==='custom'&&from===to)
    const granularity=short?'hour':'day'
    change({preset,bucketAt:undefined,granularity,...(preset==='custom'?{from,to}:{from:undefined,to:undefined})})
    setCustom(false)
  }
  const submit=(e:FormEvent)=>{e.preventDefault();choose('custom')}
  const extra=filter.preset==='week'?'本周':filter.preset==='month'?'本月':filter.preset==='custom'?'自定义':null
  return <div className="range-picker" ref={root}>
    <div className="segmented date-segments" aria-label="日期范围">
      {ranges.map(([key,title])=><button key={key} className={filter.preset===key?'active':''} aria-pressed={filter.preset===key}
        onClick={()=>choose(key)}>{title}</button>)}
    </div>
    <button className={'date-more'+(extra?' active':'')} aria-label="自定义" title="本周、本月或自定义日期" aria-expanded={custom} onClick={()=>{
      setFrom(filter.from??dayLabel(Date.now(),filter.zone))
      setTo(filter.to??dayLabel(Date.now(),filter.zone))
      setCustom(!custom)
    }}><CalendarDays size={16}/>{extra}<ChevronDown size={13}/></button>
    {custom&&<form className="custom-date" onSubmit={submit}>
      <div className="inline-form"><button type="button" onClick={()=>choose('week')}>本周</button>
        <button type="button" onClick={()=>choose('month')}>本月</button>
        <span className="spacer"/><small>{filter.zone}</small></div>
      <label>开始 <input aria-label="开始日期" type="date" value={from} onChange={e=>setFrom(e.target.value)} required/></label>
      <label>截止（全天） <input aria-label="截止日期" type="date" value={to} min={from} onChange={e=>setTo(e.target.value)} required/></label>
      <button className="primary"><Check size={15}/>应用日期</button>
    </form>}
  </div>
}

export function Header({page,previous,back,info,filter,change,period,scan,scanning,loading}:FilterProps&{
  previous?:View;back:()=>void;scan:()=>void;scanning:boolean;loading:boolean
}) {
  const analytical=page!=='settings'&&page!=='rates'
  const rangeText=period?.start!=null&&period?.end!=null?
    [dayLabel(period.start,period.zone),dayLabel(period.end-1,period.zone)].filter((v,i,a)=>!i||a[0]!==v).join(' – '):period?'全部历史':''
  return <header className="topbar">
    {previous&&<button className="bare back" title={'返回 '+viewTitles[previous]} aria-label={'返回 '+viewTitles[previous]} onClick={back}><ArrowLeft size={19}/></button>}
    <h1>{viewTitles[page]}</h1>
    {analytical&&<span className="range-label" title={rangeText+' · '+filter.zone}>{rangeText}</span>}
    {info.test&&<span className="test-badge">测试数据</span>}
    <span className="spacer"/>
    {analytical&&<DateRange filter={filter} change={change}/>}
    <button className="sync-button" aria-label={scanning?'停止本次采集':'刷新用量'} onClick={scan}
      title={scanning?'停止本次采集':'刷新用量 · '+timeLabel(info.stats.scan?.finished,filter.zone,true)}>
      <RefreshCw size={16} className={scanning?'spin':''}/>
    </button>
    {loading&&<div className="thin-progress" aria-label="查询加载中"/>}
  </header>
}

export function Filters({filter,change,info,page}:FilterProps) {
  const performance=page==='performance'
  const hasFilters=filterFields.some(key=>key==='models'?Boolean(filter.models?.length):!(performance&&key==='harness')&&filter[key]!=null)
  const models=info.catalogs.models.filter(m=>!filter.harness||m.harnesses.includes(filter.harness))
  const switchSource=(harness?:string)=>{
    const compatible=filter.models?.filter(key=>!harness||info.catalogs.models.some(m=>m.key===key&&m.harnesses.includes(harness)))
    change({harness,models:compatible?.length?compatible:undefined,session:undefined,project:undefined,grain:undefined,tier:undefined,effort:undefined})
  }
  const multi=(filter.models?.length??0)>1
  const tag=(label:string,patch:Partial<Filter>)=><button className="filter-tag" title={label} onClick={()=>change(patch)}>
    <span>{label}</span><X size={13}/></button>
  const selectedModel=info.catalogs.models.find(model=>filter.models?.includes(model.key))
  const project=info.catalogs.projects.find(row=>row.id===filter.project)
  return <section className="filter-region" aria-label="全局筛选">
    <div className="toolbar filter-row">
      <label className="picker"><Layers size={15}/><select aria-label="数据源" value={filter.harness??''} onChange={e=>switchSource(e.target.value||undefined)}>
        {!performance&&<option value="">全部数据源</option>}
        {Object.entries(info.harnesses).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select><ChevronDown size={13}/></label>
      <label className="picker"><Box size={15}/><select aria-label="模型" value={multi?'multi':filter.models?.[0]??''} title={selectedModel?.label}
        onChange={e=>change({models:e.target.value?[e.target.value]:undefined})}>
        <option value="">全部模型</option>{multi&&<option value="multi" disabled>已选 {filter.models?.length} 个模型</option>}
        {models.map(model=><option value={model.key} key={model.key}>{model.label}</option>)}</select><ChevronDown size={13}/></label>
      <label className="picker"><Folder size={15}/><select aria-label="项目" value={filter.project??''} title={project?.alias}
        onChange={e=>change({project:e.target.value||undefined})}>
        <option value="">全部项目</option><option value="unknown">未知归属</option>
        {info.catalogs.projects.map(project=><option value={project.id} key={project.id}>{project.alias}</option>)}</select><ChevronDown size={13}/></label>
      {page==='records'&&<><select aria-label="记录状态" value={filter.status??''} onChange={e=>change({status:e.target.value||undefined})}>
        <option value="">全部状态</option>{['success','failed','interrupted','unknown'].map(s=><option value={s} key={s}>{zh(s)}</option>)}</select>
        <select aria-label="记录粒度" value={filter.grain??''} onChange={e=>change({grain:e.target.value||undefined})}>
          <option value="">全部记录粒度</option>{['request','turn','session_delta','session_total'].map(s=><option value={s} key={s}>{zh(s)}</option>)}</select></>}
      {filter.session&&tag('会话 '+filter.session.slice(0,8),{session:undefined})}
      {filter.status&&page!=='records'&&tag(zh(filter.status),{status:undefined})}
      {filter.grain&&page!=='records'&&tag(zh(filter.grain),{grain:undefined})}
      {filter.cache&&page!=='cache'&&tag('缓存条件',{cache:undefined})}
      {filter.search&&page!=='records'&&tag('搜索 '+filter.search,{search:undefined})}
      {filter.tier&&tag(zh(filter.tier),{tier:undefined})}
      {filter.effort&&tag(zh(filter.effort),{effort:undefined})}
      {filter.bucketAt!=null&&tag(timeLabel(filter.bucketAt,filter.zone),{bucketAt:undefined})}
      {filter.unpriced&&tag(zh(filter.unpriced)+'缺口',{unpriced:undefined,currency:undefined})}
      {filter.referenceAt!=null&&page!=='cost'&&tag('参考价快照日期 '+new Date(filter.referenceAt).toISOString().slice(0,10),{referenceAt:undefined})}
      {hasFilters&&<button className="text-button" onClick={()=>change(performance?{...clear,harness:filter.harness}:clear)}>清除筛选</button>}
      <span className="spacer"/>
      <div className="interval">
        <label className="picker"><Clock3 size={15}/><span>统计粒度</span>
          <select aria-label="时间粒度" value={filter.granularity} onChange={e=>change({granularity:e.target.value,bucketAt:undefined})}>
            {grains.map(([value,label])=><option value={value} key={value}>{label}</option>)}</select><ChevronDown size={13}/></label>
        {filter.granularity==='custom'&&<><input aria-label="自定义粒度数值" type="number" className="bucket-number" min={1} max={10080}
          value={filter.bucketSize} onChange={e=>{const size=e.target.valueAsNumber;if(Number.isInteger(size)&&size>=1&&size<=10080) change({bucketSize:size,bucketAt:undefined})}}/>
          <select aria-label="自定义粒度单位" value={filter.unit} onChange={e=>change({unit:e.target.value,bucketAt:undefined})}>
            {grains.slice(0,3).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></>}
      </div>
    </div>
  </section>
}
