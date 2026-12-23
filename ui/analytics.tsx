import { Temporal } from '@js-temporal/polyfill'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Download, Search } from 'lucide-react'
import { Cards, DataTable, Donut, Panel, Plot, GroupLabel, Shares, UsageTrend, TimePlot, groupsColumns, openButton, tokenCards } from './components'
import { exact, moneyLabel, percent, shortMoney, timeLabel, zh, errorText, invoke, type Dashboard, type Filter, type Group, type SessionResult } from './types'
import { byModel, composition, groupDonut, MiniRecords, recordColumns, useRows, type PageProps } from './dataViews'

function ActivityHours({data,filter}:{data:Dashboard;filter:Filter}) {
  const [selected,setSelected]=useState<string|null>(null)
  const days=['周一','周二','周三','周四','周五','周六','周日']
  const order=filter.weekStart===7?[7,1,2,3,4,5,6]:[1,2,3,4,5,6,7]
  const hours=Array.from({length:24},(_,i)=>String(i).padStart(2,'0'))
  const max=Math.max(1,...Object.values(data.activity).map(Number))
  const describe=(key:string)=>days[Number(key[0])-1]+' '+key.slice(2)+':00 · '+
    (data.activity[key]!=null?exact(data.activity[key])+' Token':'未记录')
  return <Panel title="每周活跃时段" className="activity-hours" actions={<span className="muted">{selected?describe(selected):filter.zone}</span>}>
    <div className="week-grid" onMouseLeave={()=>setSelected(null)}>
      {order.map(day=><div key={day}><span>{days[day-1]}</span>{hours.map(hour=>{
        const key=day+'-'+hour
        const value=data.activity[key]
        const strength=value!=null?Math.sqrt(Number(value)/max):0
        return <i key={key} aria-label={describe(key)} title={describe(key)} onMouseEnter={()=>setSelected(key)}
          style={value==null?undefined:{background:'color-mix(in srgb,var(--accent-chart) '+(12+88*strength)+'%,var(--surface))'}}/>
      })}</div>)}
      <div><span/>{hours.map((hour,i)=><small key={hour}>{i%3?'':hour}</small>)}</div>
    </div>
    <div className="heat-legend"><span>按所选日期累计 Token</span><span className="spacer"/>少 <i/><i/><i/><i/> 多</div>
  </Panel>
}

export function UsagePage(props:PageProps) {
  const {data,filter,go,action,info}=props
  const [group,setGroup]=useState<'time'|'harness'|'model'|'project'>('time')
  const [sort,setSort]=useState({key:'time',direction:'desc'})
  const [metric,setMetric]=useState<'tokens'|'cache'|'rate'|'requests'|'input'|'output'>('tokens')
  const trend=data.trends
  const compared=data.previous
  const comparison=useMemo(()=>{
    if (!compared || data.period.start==null) return []
    const zoned=(at:number)=>Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(filter.zone)
    const days=zoned(compared.period.start!).toPlainDate().until(zoned(data.period.start).toPlainDate()).days
    const prior=new Map<number,bigint>()
    for(const row of compared.trends) {
      if(row.total==null) continue
      const key=zoned(row.at).add({days}).epochMilliseconds
      prior.set(key,(prior.get(key)??0n)+BigInt(row.total))
    }
    const current=new Map(trend.map(r=>[r.at,r.total]))
    return [...new Set([...current.keys(),...prior.keys()])].sort((a,b)=>a-b)
      .map(at=>({at,prior:prior.get(at)?.toString()??null,total:current.get(at)??null}))
  },[compared,data.period.start,trend,filter.zone])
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
      {label:'推理输出',value:exact(data.summary.reasoning),note:'已包含于总输出'},
      {label:'请求级记录',value:exact(data.summary.requests),note:`另有 ${data.summary.turns} 条轮次`}]}/>
    <div className="grid wide-left">
      <Panel title="Token 使用趋势" actions={<select aria-label="统计指标" value={metric} onChange={e=>setMetric(e.target.value as typeof metric)}>
        <option value="tokens">Token 用量</option><option value="input">输入</option><option value="output">输出</option><option value="cache">缓存读写</option><option value="rate">缓存命中率</option><option value="requests">请求级记录</option></select>}>
        <UsageTrend rows={trend} filter={filter} kind={metric} height={205} zoom onPick={bucketAt=>go('records',{bucketAt})}/>
      </Panel>
      <Panel title="同期比较" actions={<span className="muted">{compared?filter.preset==='today'?'较昨日同时段':'相同日历跨度':'选择有限日期范围'}</span>}>
        <TimePlot rows={comparison} filter={filter} series={[
          {name:'本期',values:comparison.map(r=>r.total),area:true},{name:'前期',values:comparison.map(r=>r.prior),dashed:true}]} height={205}/>
      </Panel>
    </div>
    <ActivityHours data={data} filter={filter}/>
    <div className="grid three">
      <Panel title="Token 构成"><Donut entries={composition(data)}/></Panel>
      <Panel title="时段用量分布"><Plot labels={data.groups.hour.map(r=>r.key).sort()} series={[
        {name:'当地小时 Token',kind:'bar',values:[...data.groups.hour].sort((a,b)=>a.key.localeCompare(b.key)).map(r=>r.total)}]}/></Panel>
      <Panel title="Harness 对比"><Shares rows={data.groups.harness} onPick={r=>props.change({harness:r.key})}/></Panel>
    </div>
    <Panel title="用量明细分析" actions={<><select aria-label="明细分组" value={group} onChange={e=>{setGroup(e.target.value as typeof group);setSort({key:e.target.value==='time'?'time':'total',direction:'desc'})}}>
      <option value="time">按时间粒度</option><option value="harness">按 Harness</option><option value="model">按模型</option><option value="project">按项目</option></select>
      <button onClick={()=>void action('export',{format:'csv',filter})}><Download size={15}/>导出 CSV</button></>}>
      <DataTable rows={rows} columns={trendChange} sort={sort} onSort={key=>setSort({key,direction:sort.key===key&&sort.direction==='desc'?'asc':'desc'})}
        rowKey={r=>r.key} onPick={r=>group==='model'?byModel(go,r):group==='time'?go('records',{bucketAt:Number(r.key)}):go('records',{[group]:r.key})}/>
    </Panel>
  </>
}

export function ModelsPage({data,info,filter,change,go}:PageProps) {
  const [find,setFind]=useState('')
  const [dimension,setDimension]=useState<'model'|'provider'|'family'>('model')
  const modelSet=filter.models??[]
  const timestamps=[...new Set(data.modelTrend.flatMap(row=>row.trends.map(b=>b.at)))].sort((a,b)=>a-b)
  const comparisons=data.modelTrend.map(row=>{
    const value=new Map(row.trends.map(r=>[r.at,r.total]))
    return {name:row.label,values:timestamps.map(t=>value.get(t)??null),area:true}
  })
  return <>
    <Cards cards={[{label:'已记录模型',value:exact(data.modelCount),note:'按服务商与完整 ID'},
      {label:'首位模型占比',value:Number(data.summary.total)>0?percent(100*Number(data.groups.model[0]?.total)/Number(data.summary.total)):'—',note:data.groups.model[0]?.label??'—'},
      {label:'推理输出',value:exact(data.summary.reasoning),note:'已包含于总输出'},
      {label:'输出量占比',value:percent(data.summary.outputRate),note:'有输入和输出的样本'}]}/>
    <div className="grid model-trends">
      <Panel className="ranking-table" title="模型使用排行" actions={<select aria-label="模型排行维度" value={dimension} onChange={e=>setDimension(e.target.value as typeof dimension)}>
        <option value="model">完整模型 ID</option><option value="provider">服务商</option><option value="family">模型家族</option></select>}>
        <DataTable rows={data.groups[dimension].slice(0,8)} columns={[...groupsColumns,{key:'ratio',label:'输出占比',numeric:true,cell:r=>percent(r.outputRate)}]}
          rowKey={r=>r.key} onPick={dimension==='model'?r=>byModel(go,r):undefined}/>
      </Panel>
      <Panel title="模型用量趋势"><TimePlot rows={timestamps.map(at=>({at}))} filter={filter} series={comparisons} height={220} zoom/></Panel>
    </div>
    <div className="grid three">
      <Panel title="服务商分布"><Donut entries={groupDonut(data.groups.provider)}/></Panel>
      <Panel title="推理强度分布"><Donut entries={groupDonut(data.groups.effort.map(r=>({...r,label:zh(r.label)})))}/></Panel>
      <Panel title="服务档位分布"><Donut entries={groupDonut(data.groups.tier.map(r=>({...r,label:zh(r.label)})))}/></Panel>
    </div>
    <Panel title="多模型比较" actions={<><input type="search" aria-label="查找模型" placeholder="查找模型" value={find} onChange={e=>setFind(e.target.value)}/><button onClick={()=>change({models:undefined})} disabled={!modelSet.length}>清除比较</button></>}>
      <div className="chips">{info.catalogs.models.filter(m=>(!filter.harness||m.harnesses.includes(filter.harness))&&m.label.toLowerCase().includes(find.toLowerCase().trim())).map(item=><label key={item.key} className={modelSet.includes(item.key)?'chosen':''}>
        <input type="checkbox" disabled={modelSet.length>=30&&!modelSet.includes(item.key)} checked={modelSet.includes(item.key)} onChange={e=>change({models:e.target.checked?[...modelSet,item.key]:modelSet.filter(key=>key!==item.key)})}/>{item.label}
      </label>)}</div>
      <DataTable rows={data.groups.model} columns={groupsColumns} rowKey={r=>r.key} onPick={r=>byModel(go,r)}/>
    </Panel>
  </>
}

export function CachePage(props:PageProps) {
  const {data,filter,change,go}=props
  const m=data.summary
  const [series,setSeries]=useState<'cache'|'read'|'write'>('cache')
  const savings=data.money.filter(row=>row.kind==='referenceSavings'&&row.currency==='USD')
  return <>
    <Cards cards={[
      {label:'加权缓存命中率',value:percent(m.cacheRate),note:`${m.cacheSamples} / ${m.records} 条有效记录`},
      {label:'缓存读取 Token',value:exact(m.cache_read),note:`${m.known.cache_read??0} 条有字段`},
      {label:'缓存写入 Token',value:exact(m.cache_write),note:`${m.known.cache_write??0} 条有字段`},
      {label:'参考缓存费用差额',value:shortMoney(savings[0]),fullValue:moneyLabel(savings[0]),note:'基准为相同输入全部未缓存'},
      {label:'读取字段覆盖',value:m.records?percent(100*(m.known.cache_read??0)/m.records):'—',note:'加权率仅用可比较的字段'},
    ]}/>
    <div className="grid wide-left">
      <Panel title="缓存命中率趋势"><UsageTrend rows={data.trends} filter={filter} kind="rate" height={200} zoom/></Panel>
      <Panel title="缓存读写量趋势" actions={<select value={series} aria-label="缓存读写" onChange={e=>setSeries(e.target.value as typeof series)}>
        <option value="cache">缓存读写</option><option value="read">缓存读取</option><option value="write">缓存写入</option></select>}><UsageTrend rows={data.trends} filter={filter} kind={series} height={200}/></Panel>
    </div>
    <div className="grid three">
      <Panel className="ranking-table" title="各模型缓存效率"><DataTable rows={data.groups.model.slice(0,7)} columns={[
        {key:'name',label:'模型',cell:r=><GroupLabel text={r.label}/>},{key:'reads',label:'读取',numeric:true,cell:r=>exact(r.cache_read)},
        {key:'rate',label:'命中率',numeric:true,cell:r=>percent(r.cacheRate)}]} onPick={r=>byModel(go,r)} rowKey={r=>r.key}/></Panel>
      <Panel title="各来源缓存效率"><DataTable rows={data.groups.harness} columns={[
        {key:'name',label:'Harness',cell:r=>r.label},{key:'samples',label:'样本',numeric:true,cell:r=>exact(r.cacheSamples)},
        {key:'rate',label:'命中率',numeric:true,cell:r=>percent(r.cacheRate)}]} onPick={r=>change({harness:r.key})} rowKey={r=>r.key}/></Panel>
      <Panel title="缓存效率分布 · 请求级"><Donut entries={data.cacheBands}/></Panel>
    </div>
    <Panel title="最近缓存记录" actions={<><select aria-label="缓存记录状态" value={filter.cache??''} onChange={e=>change({cache:e.target.value||undefined})}>
      <option value="">所有缓存状态</option><option value="hit">有缓存读取</option><option value="miss">确认零读取</option><option value="write">有缓存写入</option></select>
      {openButton('查看完整日志',()=>go('records'))}</>}>
      <MiniRecords {...props} cache count={8}/>
    </Panel>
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
  useEffect(()=>{
    if(!active && rows.length && window.innerWidth>=1100)setSelected(rows[0].key)
  },[active,rows])
  const related=(id:string)=>{
    if(rows.some(r=>r.key===id)||data.groups.session.some(r=>r.key===id))setSelected(id)
    else go('sessions',{session:id})
  }
  const scoped={...filter,session:active?.key}
  const scope=JSON.stringify(scoped)
  useEffect(()=>{
    let active=true
    if (selected && JSON.parse(scope).session) invoke<Dashboard>('dashboard',{...JSON.parse(scope),view:'sessions'}).then(value=>{if(active)setSessionData(value)},()=>{if(active)setSessionData(null)})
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
      {label:'项目组',value:exact(data.groups.project.length),note:'含无项目归属组'},
      {label:'会话',value:exact(data.sessionCount),note:'会话级汇总'},
      {label:'轮次记录',value:exact(data.summary.turns)},
      {label:'总 Token',value:exact(data.summary.total),note:'已知总量合计'},
      {label:'已成功请求',value:exact(data.summary.complete),note:'仅请求级且状态明确'},
    ]}/>
    <div className="grid">
      <Panel className="ranking-table" title="项目用量排行" actions={<span className="muted">选择项目可设置本地别名</span>}>
        <DataTable rows={data.groups.project.slice(0,6)} columns={groupsColumns} rowKey={r=>r.key} onPick={r=>{setSelected(null);setPage(0);change({project:r.key})}}/>
        {filter.project&&filter.project!=='unknown'&&<form className="panel-body inline-form" onSubmit={event=>{
          event.preventDefault()
          void action('rename',{kind:'project',id:filter.project,label:projectAlias}).then(value=>{if(value)setProjectAlias('')})
        }}><input aria-label="项目别名" placeholder="本地项目别名" value={projectAlias} maxLength={80} onChange={e=>setProjectAlias(e.target.value)}/>
          <button disabled={!projectAlias.trim()}>保存项目别名</button></form>}
      </Panel>
      <Panel title="用量历史"><UsageTrend rows={data.trends} filter={filter} height={168}/></Panel>
    </div>
    <div className="grid session-grid">
      <Panel title="会话列表" actions={<>
        <label className="search"><Search size={15}/><input placeholder="搜索会话／项目别名" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/></label>
        <select aria-label="会话排序" value={order} onChange={e=>{setOrder(e.target.value);setPage(0)}}><option value="recent">最近用量</option><option value="usage">总 Token</option></select></>}>
        {listError&&<div className="inline-error">{listError}</div>}
        <DataTable rows={rows} columns={[...groupsColumns.filter(col=>!['input','output'].includes(col.key)),
          {key:'recent',label:'最近用量',cell:r=>timeLabel(r.last,filter.zone)}]} rowKey={r=>r.key}
          empty={list?'没有匹配的会话':'正在读取会话…'}
          onPick={row=>{if(selected!==row.key){setSelected(row.key);setSessionData(null);setAlias('')}}} selected={selected??undefined}/>
        {list&&<div className="pager"><span>{exact(list.total)} 个会话 · 第 {list.page+1} 页</span>
          <button disabled={list.page===0} onClick={()=>setPage(list.page-1)}>上一页</button>
          <button disabled={(list.page+1)*list.size>=list.total} onClick={()=>setPage(list.page+1)}>下一页</button></div>}
      </Panel>
      <Panel title="会话详情" actions={active&&<>{openButton('在日志中查看',()=>go('records',{session:active.key}))}
        <button onClick={()=>void action('export',{format:'json',filter:scoped})}><Download size={14}/>导出</button></>}>
        {active?<><div className="panel-body session-detail"><h3>{active.label}</h3>
          <div className="mini-stats"><span>总 Token<strong>{exact(active.total)}</strong></span><span>用量记录<strong>{exact(active.records)}</strong></span>
            <span>已记录请求<strong>{exact(active.requests)}</strong></span><span>缓存命中率<strong>{percent(active.cacheRate)}</strong></span></div>
          <form className="inline-form" onSubmit={save}><input aria-label="会话别名" placeholder="本地显示别名" value={alias} onChange={e=>setAlias(e.target.value)} maxLength={80}/><button disabled={!alias.trim()}>保存别名</button></form>
        </div><UsageTrend rows={sessionData?.trends??[]} filter={filter} height={155}/></>:<div className="table-blank">选择一条会话查看用量、别名和父子关系</div>}
      </Panel>
    </div>
    <div className="grid">
      <Panel title="父子与分叉关系">
        {active?<div className="panel-body relationship">
          <span>{active.relation==='subagent'?'子代理':active.relation==='fork'?'分叉会话':'会话'}</span>
          {active.parent && <button onClick={()=>related(active.parent!)}>父会话 {active.parent.slice(0,8)}</button>}
          {(active.children??[]).map(id=><button key={id} onClick={()=>related(id)}>子会话 {id.slice(0,8)}</button>)}
          {!active.parent&&!active.children?.length&&<span className="muted">来源未记录可识别的父子关系</span>}
        </div>:<div className="table-blank">选择要查看关系的会话</div>}
      </Panel>
      <Panel title="所选会话最近用量">{active?<MiniRecords {...props} filter={scoped}/>:<div className="table-blank">选择会话后显示最近记录</div>}</Panel>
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
      {label:'用量记录',value:exact(rowCount),note:`${exact(data.summary.requests)} 条请求级`},
      {label:'成功',active:filter.status==='success',value:exact(statusValue('success')),note:'各粒度中明确成功记录',onClick:()=>change({status:filter.status==='success'?undefined:'success'})},
      {label:'失败',active:filter.status==='failed',value:exact(statusValue('failed')),note:'含记录了消耗的失败',onClick:()=>change({status:filter.status==='failed'?undefined:'failed'})},
      {label:'中断',active:filter.status==='interrupted',value:exact(statusValue('interrupted')),note:'含记录了消耗的中断',onClick:()=>change({status:filter.status==='interrupted'?undefined:'interrupted'})},
      {label:'总 Token',value:exact(data.summary.total),note:'已知总量合计'},
    ]}/>
    <Panel title="请求与用量记录" className="records-panel" actions={<>
      <label className="search"><Search size={15}/><input aria-label="搜索记录" placeholder="记录 ID、会话或模型" value={filter.search??''} onChange={e=>change({search:e.target.value||undefined})}/></label>
      <button onClick={()=>void action('export',{format:'json',filter})}><Download size={14}/>JSON</button>
      <button onClick={()=>void action('export',{format:'csv',filter})}><Download size={14}/>CSV</button></>}>
      {state.loading&&<div className="thin-progress"/>}{state.error&&<div className="inline-error">{state.error}</div>}
      <DataTable key={page} rows={result?.rows??[]} columns={[...recordColumns(filter.zone),{key:'reference',label:'参考 API 等价值',numeric:true,cell:r=>r.reference.map(v=>moneyLabel(v)).join(' · ')||'—'}]} rowKey={r=>r.id} onPick={detail} sort={sort}
        onSort={key=>{setSort({key,direction:sort.key===key&&sort.direction==='desc'?'asc':'desc'});setCurrent({index:0,key:filterKey})}}/>
      <div className="pager"><span>{exact(result?.total??0)} 条 · 第 {Math.min(page+1,pageCount)} / {pageCount} 页</span>
        {pageCount>2&&<form className="page-jump" onSubmit={e=>{
          e.preventDefault()
          const input=e.currentTarget.elements.namedItem('number') as HTMLInputElement
          setCurrent({index:input.valueAsNumber-1,key:filterKey})
          input.value=''
        }}>
          <input aria-label="目标页码" name="number" type="number" placeholder="页码" min={1} max={pageCount} required/>
          <button>跳转</button>
        </form>}
        <button disabled={page===0} onClick={()=>setCurrent({index:page-1,key:filterKey})}>上一页</button>
        <button disabled={page+1>=pageCount} onClick={()=>setCurrent({index:page+1,key:filterKey})}>下一页</button>
        <select aria-label="每页记录" value={size} onChange={e=>{setSize(Number(e.target.value));setCurrent({index:0,key:filterKey})}}>
          {[10,20,50,100].map(n=><option key={n} value={n}>每页 {n} 条</option>)}
        </select></div>
    </Panel>
    <div className="grid narrow-left">
      <Panel title="记录状态分布"><Donut entries={data.groups.status.map(r=>({name:zh(r.key),value:r.records}))}/></Panel>
      <Panel title="请求级记录趋势"><UsageTrend rows={data.trends} filter={filter} kind="requests" height={166}/></Panel>
    </div>
  </>
}
