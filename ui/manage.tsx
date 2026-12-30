import { useRef, useEffect, useState, type FormEvent } from 'react'
import { Download, FolderOpen, Play, Plus, RefreshCw, Save, Square, Upload } from 'lucide-react'
import { DataTable, GroupLabel, Panel } from './components'
import { exact, invoke, moneyLabel, timeLabel, zh, errorText, type Config, type Filter, type Preferences, type Rate, type RatePreview, type OfficialPricePreview,
  type Progress, type Estimate } from './types'

type Action = <T,>(name:string,input?:unknown)=>Promise<T|undefined>
const today = () => new Date().toISOString().slice(0,10)
const makeRate = (kind:Rate['kind']):Rate => ({kind,provider:'',model:'',currency:'USD',start:today(),end:null,source:'',
  verified:today(),unit:1000000,writeMode:'unrecorded',input:null,output:null,cacheRead:null,cacheWrite:null})
const writeModes={unrecorded:'无独立写入桶',exclusive:'独立缓存写入桶',surcharge:'额外写入费',included:'写入已包含且无独立收费'}
const contextLabel=(r:Pick<Rate,'contextMax'|'contextMin'>)=>r.contextMax?
  (r.contextMin?`${exact(r.contextMin)}–${exact(String(BigInt(r.contextMax)-1n))}`:'≤'+exact(String(BigInt(r.contextMax)-1n))) :
  r.contextMin?'≥'+exact(r.contextMin):'全部'
const localDay=(value:string,zone:string)=>new Intl.DateTimeFormat('sv-SE',{
  timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
}).format(Date.parse(value))
const appearances={dark:'深色',light:'浅色',system:'跟随系统'} as const
const accents={orange:'朱橙色',violet:'紫色',blue:'蓝色',teal:'青绿色',amber:'琥珀色'} as const

export function RatesPage({info,action,revision}:{info:Config;action:Action;revision:number}) {
  const [saved,setSaved]=useState<Rate[]|null>(null)
  const [error,setError]=useState('')
  const [kind,setKind]=useState<Rate['kind']>('reference')
  const [provider,setProvider]=useState('')
  const [search,setSearch]=useState('')
  const [editing,setEditing]=useState<Rate>(makeRate('reference'))
  const [selection,setSelection]=useState('')
  const [preview,setPreview]=useState<{rules:Rate[];preview:RatePreview}|null>(null)
  const [official,setOfficial]=useState<OfficialPricePreview|null>(null)
  const [priceBusy,setPriceBusy]=useState(false)
  const [calculated,setCalculated]=useState<Estimate|null>(null)
  useEffect(()=>{
    let active=true
    invoke<Rate[]>('rates').then(data=>{if(active){setSaved(data);setError('')}},
      error=>{if(active)setError(errorText(error))})
    return ()=>{active=false}
  },[revision])
  const drawer=useRef<HTMLDialogElement>(null)
  const [history,setHistory]=useState(false)
  const rules=saved??[]
  const versions=rules.filter(row=>row.model===editing.model&&row.provider===editing.provider&&row.kind===editing.kind)
  const providers=[...new Set(rules.map(row=>row.provider))]
  const hasRule=new Set(rules.filter(row=>!row.disabled&&row.kind===kind).map(row=>JSON.stringify([row.provider,row.model])))
  const tableRows:Rate[]=[...rules.filter(row=>row.kind===kind)]
  const aliases=new Map<string,string[]>()
  for(const model of info.catalogs.models) {
    if (hasRule.has(model.key)) continue
    if(kind==='reference'&&hasRule.has(model.referenceKey)){
      const names=aliases.get(model.referenceKey)??[]
      names.push(model.label)
      aliases.set(model.referenceKey,names)
      continue
    }
    const [provider,modelId]=JSON.parse(model.key) as [string|null,string|null]
    tableRows.push({...makeRate(kind),provider:provider??'',model:modelId??'',start:''})
  }
  const namesFor=(r:Rate)=>aliases.get(JSON.stringify([r.provider,r.model]))?.join(' · ')
  const scopes=new Set<string>()
  const current=new Set(tableRows.filter(r=>r.id && Date.parse(r.start)<=Date.now() && (!r.end||Date.now()<Date.parse(r.end)))
    .sort((a,b)=>Date.parse(b.start)-Date.parse(a.start)||(b.created??0)-(a.created??0))
    .filter(r=>{
      const key=JSON.stringify([r.model,r.provider,r.tier,r.currency,r.contextMin,r.contextMax,r.cacheCondition,r.writeMode])
      if(scopes.has(key))return false
      scopes.add(key)
      return true
    }))
  const filtered=tableRows.filter(row=>(history||!row.id||current.has(row))&&(!provider||row.provider===provider)&&
    [row.model,row.provider,namesFor(row)].join(' ').toLowerCase().includes(search.toLowerCase()))
  const field=(name:keyof Rate,value:string|boolean|null|number)=>setEditing(prior=>({...prior,[name]:value}))
  const updateKind=(value:Rate['kind'])=>{setKind(value);setEditing(makeRate(value))}
  const edit=(row:Rate)=>{
    drawer.current?.showModal()
    setEditing(row.start ? {...row} : {...makeRate(kind),model:row.model,provider:row.provider})
    setSelection(row.id??'')
    setCalculated(null)
  }
  const save=(event:FormEvent)=>{
    event.preventDefault()
    void action('priceSave',{rules:[editing]}).then(result=>{if(result!==undefined)drawer.current?.close()})
  }
  const calc=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault()
    setCalculated(null)
    const values=Object.fromEntries(new FormData(event.currentTarget))
    void action<Estimate>('calculate',values).then(row=>{if(row)setCalculated(row)})
  }
  const checkOfficial=()=>{
    setPriceBusy(true)
    setOfficial(null)
    void action<OfficialPricePreview>('officialPriceCheck').then(value=>{if(value)setOfficial(value)}).finally(()=>setPriceBusy(false))
  }
  const confirmOfficial=()=>{
    if(!official?.changed.length)return
    setPriceBusy(true)
    void action('officialPriceConfirm',{token:official.token}).then(value=>{
      if(value){setOfficial(null);updateKind('reference')}
    }).finally(()=>setPriceBusy(false))
  }
  function rateInput(label:string,key:keyof Rate,required=false,type='text') {
    const value=editing[key]
    return <label>{label}<input aria-label={label} value={typeof value==='string'?value:''} onChange={e=>field(key,e.target.value)}
      required={required} type={type}/></label>
  }
  return <>
    <div className="toolbar standalone">
      <input className="search-input" aria-label="搜索费率" placeholder="搜索完整模型 ID" value={search} onChange={e=>setSearch(e.target.value)}/>
      <select aria-label="费率服务商" value={provider} onChange={e=>setProvider(e.target.value)}><option value="">全部服务商</option>
        {providers.map(p=><option key={p}>{p}</option>)}</select>
      <div className="segmented">
        <button className={kind==='historical'?'active':''} onClick={()=>updateKind('historical')}>历史费率</button>
        <button className={kind==='reference'?'active':''} onClick={()=>updateKind('reference')}>参考价格</button>
      </div>
      <span className="spacer"/>
      <button onClick={checkOfficial} disabled={priceBusy||!info.preferences.allowNetwork}><RefreshCw size={15}/>{!info.preferences.allowNetwork?'联网查询已关闭':priceBusy?'正在处理…':'检查官方价格更新'}</button>
      <button onClick={()=>void action<{rules:Rate[];preview:RatePreview}>('priceImport').then(row=>{if(row)setPreview(row)})}><Upload size={15}/>导入本地文件</button>
      <button onClick={()=>void action('priceExport')}><Download size={15}/>导出费率</button>
      <button className="primary" onClick={()=>{edit(makeRate(kind));document.querySelector<HTMLInputElement>('.rate-editor input')?.focus()}}><Plus size={15}/>新增费率</button>
    </div>
    {error&&<div className="inline-error">{error}</div>}
    {official&&<Panel title="官方价格更新预览" actions={<>
      <button onClick={()=>setOfficial(null)} disabled={priceBusy}>关闭预览</button>
      <button className="primary" disabled={priceBusy||!official.changed.length} onClick={confirmOfficial}>确认保存为新版本</button>
    </>}>
      <div className="panel-body">
        <p>费率变化 {official.changed.length} · 相同 {official.unchanged} · 保留原价（无可靠匹配）{official.unmatched.length}</p>
        <p className="muted">查询只读取 OpenAI、Google 和 DeepSeek 的公开定价页面。确认后追加本地参考费率版本，保留历史费率。</p>
      </div>
      {!!official.changed.length&&<DataTable rows={official.changed} columns={[
        {key:'model',label:'服务商 / 模型',cell:({after:r})=>r.provider+' · '+r.model},
        {key:'scope',label:'档位 / 输入上下文 / 缓存写入条件',cell:({after:r})=>[r.tier,contextLabel(r),r.cacheCondition??writeModes.unrecorded].join(' · ')},
        {key:'at',label:'新版本生效时间',cell:({after:r})=>timeLabel(Date.parse(r.start),info.preferences.zone)},
        ...(['input','cacheRead','cacheWrite','output'] as const).map((key,i)=>({key,
          label:['输入','缓存命中','缓存写入','输出'][i]+'（USD / 百万）',
          cell:({before,after}:RatePreview['changed'][number])=>`${before[key]??'—'} → ${after[key]??'—'}`})),
      ]}/>}
      <details className="panel-body"><summary>官方来源与匹配范围</summary>
        <ul>{official.sources.map(s=><li key={s.url}>{s.models.join('、')} · {s.state==='matched'?'已识别':s.state==='unavailable'?'查询失败，保留原价':'页面费率无法可靠解析，保留原价'}
          <span className="muted"> · {new URL(s.url).host}</span></li>)}</ul>
        {!!official.unmatched.length&&<ul>{official.unmatched.map((r,i)=><li key={i}>{r.provider} · {r.model} · {r.tier??'档位缺失'} · {r.currency} / {r.unit} · {contextLabel(r)} · {r.cacheCondition??r.writeMode}</li>)}</ul>}
      </details>
    </Panel>}
    {preview&&<Panel title="费率导入预览" actions={<>
      <button onClick={()=>setPreview(null)}>取消</button>
      <button className="primary" onClick={()=>void action('priceSave',{rules:preview.rules,reviewed:preview.preview.fingerprint}).then(saved=>{if(saved)setPreview(null)})}>确认导入</button>
    </>}>
      <div className="panel-body">新增 {preview.preview.added.length} · 更新 {preview.preview.changed.length} · 相同 {preview.preview.unchanged.length}</div>
      <DataTable rows={[...preview.preview.added.map(r=>({r,old:null})),...preview.preview.changed.map(p=>({r:p.after,old:p.before}))]}
        columns={[{key:'model',label:'模型',cell:v=>v.r.provider+' · '+v.r.model},
          {key:'start',label:'生效起点',cell:v=>v.r.start},
          {key:'input',label:'输入价',cell:v=>[v.old?.input,v.r.input].filter(Boolean).join(' → ')||'—'},
          {key:'read',label:'缓存读价',cell:v=>[v.old?.cacheRead,v.r.cacheRead].filter(Boolean).join(' → ')||'—'},
          {key:'write',label:'缓存写价',cell:v=>[v.old?.cacheWrite,v.r.cacheWrite].filter(Boolean).join(' → ')||'—'},
          {key:'output',label:'输出价',cell:v=>[v.old?.output,v.r.output].filter(Boolean).join(' → ')||'—'}]}/>
    </Panel>}
    <div>
      <Panel title="模型费率列表" className="rate-list" actions={<label><input type="checkbox" checked={history} onChange={e=>setHistory(e.target.checked)}/> 显示全部版本 · {filtered.length} 条</label>}>
        <div className="panel-body muted">{kind==='reference'?'Gemini 支持检查标准文本价格。DeepSeek 同款模型共用参考价，按请求时间自动选择峰谷。':'在这里录入当时适用的单价和生效日期。历史估算仅匹配原服务商与模型，不会自动套用当前参考价。'}</div>
        <DataTable rows={filtered} columns={[
          {key:'model',label:'服务商 / 模型',cell:r=><div title={namesFor(r)}><GroupLabel text={(r.model||'未知模型')+' · '+(r.provider||'未知')}/>
            {r.tier==='peak'?'峰时':r.tier==='off-peak'?'谷时':null}</div>},
          {key:'start',label:'生效日期',cell:r=>r.start?localDay(r.start,info.preferences.zone):'—'},{key:'input',label:'输入',numeric:true,cell:r=>r.input??'—'},
          {key:'cr',label:'缓存读',numeric:true,cell:r=>r.cacheRead??'—'},{key:'cw',label:'缓存写',numeric:true,cell:r=>r.cacheWrite??'—'},
          {key:'output',label:'输出',numeric:true,cell:r=>r.output??'—'},{key:'context',label:'输入上下文',cell:r=>r.id?contextLabel(r):'—'},
          {key:'currency',label:'币种',cell:r=>r.id?r.currency:'—'},
          {key:'status',label:'版本',cell:r=>!r.id?'未定价':r.disabled?'已停用':current.has(r)?'当前生效':Date.parse(r.start)>Date.now()?'待生效':'历史'}]}
          onPick={edit} rowKey={(r,i)=>r.id??r.model+i} selected={editing.id}
          empty={saved?'没有匹配的费率或已记录模型':'正在读取费率…'}/>
      </Panel>
      <dialog className="drawer" ref={drawer}>
      <Panel title="费率编辑" className="rate-editor" actions={<button onClick={()=>drawer.current?.close()}>关闭</button>}>
        <form className="form-grid panel-body" onSubmit={save}>
          {rateInput('完整模型 ID','model',true)}{rateInput('服务商','provider',true)}
          {rateInput('生效日期或含时区时间','start',true)}{rateInput('截止日期或含时区时间','end')}
          {rateInput('币种','currency',true)}{rateInput('服务档位','tier')}
          <label>计价单位<select value={editing.unit} onChange={e=>field('unit',Number(e.target.value))}>
            <option value={1000000}>每百万 Token</option><option value={1000}>每千 Token</option></select></label>
          <label>计费拆分<select value={editing.writeMode} onChange={e=>field('writeMode',e.target.value)}>
            {Object.entries(writeModes).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
          {rateInput('输入价','input',!editing.disabled)}{rateInput('输出价','output',!editing.disabled)}
          {rateInput('缓存读取价','cacheRead')}{rateInput('缓存写入价','cacheWrite')}
          {rateInput('上下文起点（含）','contextMin')}{rateInput('上下文上限（不含）','contextMax')}
          {rateInput('缓存条件','cacheCondition')}{rateInput('核验日期','verified',true,'date')}
          <div className="span-two">{rateInput('价格出处','source',true)}</div>
          <label className="check-line"><input type="checkbox" checked={editing.disabled??false} onChange={e=>field('disabled',e.target.checked)}/>停用此费率</label>
          <button className="primary" type="submit"><Save size={15}/>保存版本</button>
        </form>
      </Panel></dialog>
    </div>
    <div className="grid wide-left">
      <details><summary>API 参考与预算计算器</summary><Panel title="API 参考与预算计算器">
        <form className="panel-body calculator" onSubmit={calc} onChange={()=>setCalculated(null)}>
          <label>适用费率版本<select name="id" required value={selection} onChange={e=>setSelection(e.target.value)}>
            <option value="">选择本地费率</option>{rules.filter(r=>!r.disabled&&r.id).map(r=><option value={r.id} key={r.id}>
              {r.model} · {r.tier??'通用'} · {contextLabel(r)} · {r.currency} · {localDay(r.start,info.preferences.zone)}</option>)}</select></label>
          <label>总输入<input name="input" defaultValue="1000" required inputMode="numeric"/></label>
          <label>缓存读取<input name="cacheRead" defaultValue="0" required inputMode="numeric"/></label>
          <label>缓存写入<input name="cacheWrite" defaultValue="0" required inputMode="numeric"/></label>
          <label>总输出<input name="output" defaultValue="250" required inputMode="numeric"/></label>
          <label>缓存条件<input name="cacheCondition"/></label>
          <label>预算（可选）<input name="budget" inputMode="decimal"/></label>
          <button className="primary" type="submit">计算费用</button>
        </form>
        <div className="price-result"><span>单次组合估值<strong>{moneyLabel(calculated??undefined)}</strong></span>
          <span>按相同组合可用预算<strong>{calculated?.packages==null?'—':`${exact(calculated.packages)} 组 / ${exact(calculated.budgetTokens)} Token`}</strong></span></div>
      </Panel></details>
      <Panel title="费率版本记录">
        <DataTable rows={versions} columns={[
          {key:'start',label:'生效日期',cell:r=>localDay(r.start,info.preferences.zone)},
          {key:'created',label:'保存时间',cell:r=>timeLabel(r.created,info.preferences.zone,true)},
          {key:'provider',label:'状态',cell:r=>r.disabled?'已停用':'已保存'}]}
          onPick={edit} rowKey={r=>r.id??r.start} empty="选择一条费率以查看版本记录"/>
      </Panel>
    </div>
  </>
}

const sourceSchemas:Record<string,string>={codex:'JSONL / Zstandard',opencode:'SQLite / JSON',antigravity:'SQLite / Protobuf',dsh:'JSONL / Zstandard'}
const skips:Record<string,string>={
  covered_initial_baseline:'已由请求明细覆盖的累计基线',
  session_usage_gap_tokens:'会话汇总超出可归属消息的 Token 数',
  no_candidates:'未发现候选文件',unchanged:'文件未变化',deferred:'文件末尾待补齐',unrecognized_file:'未识别的文件',
  existing_or_suppressed:'记录已存在或已删除',non_assistant_message:'非助手或压缩消息',missing_message_usage:'助手或压缩消息缺少用量',
  invalid_message_json:'消息 JSON 无效',
  empty_or_invalid_message_usage:'用量为空或无效',inherited_message:'继承的消息',
  opencode_unresolved_fork_boundary:'无法确认分叉边界',invalid_legacy_message:'旧版消息格式无效',
  non_settlement_event:'非结算事件',no_billable_settlement:'结算缺少用量',no_billable_session:'来源暂无可入账事件',
  missing_settlement_payload:'结算事件缺少数据',
  inherited_settlement:'继承的结算事件',missing_settlement_counters:'结算计数器缺失',session_header_missing:'会话头缺失',
  invalid_dsh_event:'事件格式无效',unsupported_dsh_header:'会话版本不支持',missing_dsh_sequence:'结算序号缺失',
  missing_generation_usage:'生成记录缺少计数',invalid_antigravity_proto:'Protobuf 无法解析',
  identity_missing_for_possible_step_mirror:'可能为镜像且缺少身份',invalid_json_line:'JSONL 行无效',
  partial_message_usage:'消息用量分项不完整',
  initial_baseline_unallocated:'首次累计量中的历史部分无法归入具体时段',
  paired_response_counter_scope_differs:'响应和快照统计范围不同，已按响应计入',
  lineage_requires_owner_marker:'分叉缺少边界，需按归属标记区分历史',
  cumulative_reset_or_correction:'累计值下降，已从新基线继续',
  unreconciled_response_and_snapshot:'响应与快照无法核对',
  response_and_snapshot_usage_conflict:'响应与快照用量冲突',
  invalid_response_usage:'响应标识或计数无效',
  invalid_codex_event:'Codex 事件格式无效',
  cumulative_totals_missing:'累计用量缺失',
  seed_boundary_missing:'继承历史的结束标记缺失',
  source_permission:'没有读取权限',
  source_busy:'来源暂时被占用',
  source_missing:'来源文件已移动或缺失',
  source_read_error:'无法读取来源',
  unsupported_schema:'来源格式不受支持',
  invalid_zstd_frame:'压缩帧无效',
  invalid_zstd_block:'压缩块无效',
  zstd_frame_too_large:'压缩帧过大',
  jsonl_line_too_large:'单条日志过大',
  ambiguous_identity_bridge:'多个记录标识无法唯一对应',
  source_total_differs:'来源总量与分项合计不同',
  identity_usage_conflict:'同一记录标识对应不同用量',
}
function ScanSummary({value}:{value:Progress|undefined}) {
  const detail=value?.result??value
  const pairs:[string,number|undefined][]=[
    ['已发现文件',detail?.files],['已扫描文件',detail?.processed],['新入库',detail?.inserted],
    ['重复记录',detail?.duplicates],['补全记录',detail?.updated],['文件未变化',detail?.unchanged],['跳过',detail?.skipped],
    ['延后读取',detail?.deferred],['口径问题',detail?.issues],['源读取错误',detail?.errors],
  ]
  return <div className="diag-grid">{pairs.map(([name,val])=><span key={name}>{name}<strong>{val==null?'—':exact(val)}</strong></span>)}</div>
}

export function SettingsPage({info,action,revision,progress,filter}:{info:Config;action:Action;revision:number;progress:Progress|null;filter:Filter}) {
  const [tab,setTab]=useState(()=>new URLSearchParams(location.search).get('tab')==='display'?'display':'sources')
  const [source,setSource]=useState('codex')
  const [root,setRoot]=useState('')
  const [zone,setZone]=useState(info.preferences.zone)
  useEffect(()=>setZone(info.preferences.zone),[info.preferences.zone])
  const [scans,setScans]=useState<{id:number;state:string;started:number;finished:number;detail:Progress}[]>([])
  const [issues,setIssues]=useState<{code:string;n:number;last:number}[]>([])
  const [diagnostic,setDiagnostic]=useState<Record<string,unknown>|null>(null)
  const [restore,setRestore]=useState(false)
  const [deletion,setDeletion]=useState<{count:number;fingerprint:string;filter:Filter}|null>(null)
  const [verifyText,setVerifyText]=useState('')
  const [scope,setScope]=useState<'filtered'|'all'>('filtered')
  const [deleteScope,setDeleteScope]=useState<'filtered'|'all'>('filtered')
  useEffect(()=>{setDeletion(null);setVerifyText('')},[deleteScope,filter,tab])
  const active=progress?.command==='scan'&&['start','progress','cancel'].includes(progress.type)
  const preferences=(value:Partial<Preferences>)=>void action('preferences',value)
  useEffect(()=>{
    const url=new URL(location.href)
    if(url.searchParams.get('view')==='settings'){
      url.search=''
      history.replaceState(null,'',url)
    }
  },[])
  useEffect(()=>{
    let live=true
    if(tab==='diagnostic'){
      invoke<typeof scans>('recentScans').then(value=>{if(live)setScans(value)},()=>{})
      invoke<typeof issues>('issues').then(value=>{if(live)setIssues(value)},()=>{})
    }
    return ()=>{live=false}
  },[tab,revision])
  const scan=()=>void action('scan')
  const addSource=(event:FormEvent)=>{
    event.preventDefault()
    void action('source',{harness:source,root}).then(id=>{if(id){setRoot('');scan()}})
  }
  const selectedScopes=['sources','diagnostic','backup','export','display']
  const titles=['数据源与扫描','数据诊断','备份与恢复','导入与导出','显示与隐私']
  const scanned=info.stats.scan
  const currentProgress=active?progress:scanned?.detail
  return <>
    <div className="sub-tabs">{selectedScopes.map((key,index)=><button key={key} className={tab===key?'active':''}
      onClick={()=>setTab(key)}>{titles[index]}</button>)}</div>
    {tab==='sources'&&<div className="grid wide-left aligned-start">
      <div className="stack">
        <Panel title="本地数据源">
          <DataTable rows={Object.entries(info.harnesses).flatMap(([key,label])=>{
            const rows=info.sources.filter(row=>row.harness===key)
            return rows.length?rows.map(row=>({key,label,row})):[{key,label,row:undefined} as {key:string;label:string;row:Config['sources'][number]|undefined}]
          })} columns={[
            {key:'source',label:'Harness',cell:v=><span className={'harness '+v.key}>{v.label}</span>},
            {key:'root',label:'本地源路径',cell:v=>v.row?<span className="path" title={v.row.root}>{info.test?'测试来源 · '+v.key:v.row.root}</span>:'未配置'},
            {key:'schema',label:'格式',cell:v=> sourceSchemas[v.key]},
            {key:'status',label:'状态',cell:v=><span className={'health '+(v.row?.status??'')}><i/>
              {v.row?(v.row.status==='available'&&v.row.detail?.records===0?'已识别 · 无用量':zh(v.row.status)):'未配置'}</span>},
            {key:'enabled',label:'启用',cell:v=>v.row?<label className="switch"><input aria-label={v.label+' 启用'} type="checkbox"
              checked={Boolean(v.row.enabled)} onChange={e=>void action('toggleSource',{id:v.row?.id,enabled:e.target.checked})}/><span/></label>:
              <button onClick={()=>{setSource(v.key);document.getElementById('new-root')?.focus()}}>配置</button>}]}/>
          <form className="panel-body inline-form source-form" onSubmit={addSource}>
            <select aria-label="要添加的 Harness" value={source} onChange={e=>setSource(e.target.value)}>
              {Object.entries(info.harnesses).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
            <input id="new-root" aria-label="本地数据源路径" placeholder="输入已知来源根目录" value={root} onChange={e=>setRoot(e.target.value)} required/>
            <button type="button" onClick={()=>void action<string>('pickSource',{harness:source}).then(value=>{if(value)setRoot(value)})}><FolderOpen size={16}/>浏览目录</button>
            {source==='opencode'&&<button type="button" onClick={()=>void action<string>('pickSource',{harness:source,file:true}).then(value=>{if(value)setRoot(value)})}>选择数据库</button>}
            <button className="primary" type="submit"><Plus size={15}/>添加来源</button>
          </form>
        </Panel>
        <Panel title="数据源覆盖" className="source-coverage">
          <div className="panel-body muted">解析条目取最近一次实际读取的结果。Codex 的响应和快照分别统计，入库时去重。</div>
          <DataTable rows={Object.keys(info.harnesses).flatMap<{key:string;source?:Config['sources'][number]}>(key=>{
            const sources=info.sources.filter(row=>row.harness===key)
            return sources.length?sources.map(source=>({key,source})):[{key,source:undefined}]
          })} columns={[
            {key:'source',label:'来源',cell:v=>info.harnesses[v.key]},
            {key:'found',label:'发现文件',numeric:true,cell:v=>v.source?.detail?.files??0},
            {key:'parsed',label:'解析条目',numeric:true,cell:v=>{
              const last=v.source?.detail?.lastParsed
              return !last||(v.key==='codex'&&!last.parsed&&last.inserted)?'—':exact(last.parsed)
            }},
            {key:'imported',label:'入库（本次 / 累计）',numeric:true,cell:v=>`${v.source?.detail?.inserted??0} / ${v.source?.detail?.records??0}`},
            {key:'timing',label:'计时覆盖',cell:v=>{
              const d=v.source?.detail
              return `时间戳 ${d?.timestamps??0} · 轮次耗时 ${d?.turnDurations??0} · 请求耗时 / TTFT / 生成时长 ${d?.requestDurations??0} / ${d?.requestTTFT??0} / ${d?.generationDurations??0}`
            }},
            {key:'reasons',label:'口径与跳过原因',cell:v=>{
              const d=v.source?.detail
              const reasons={...d?.lastParsed?.reasons,...d?.reasons}
              if(!v.source)return '默认路径未发现可用来源'
              if(!v.source.enabled)return '此来源已禁用'
              if(!d)return '等待扫描'
              return Object.entries(reasons).map(([key,n])=>`${skips[key]??zh(key)}${key==='no_billable_session'?'':key==='session_usage_gap_tokens'?' '+exact(n):` ×${n}`}`).join(' · ')||'—'
            }},
          ]}/>
        </Panel>
        <details><summary>历史数据完整性</summary><Panel title="历史数据完整性">
          <DataTable rows={info.catalogs.health} rowKey={r=>r.harness} columns={[
            {key:'source',label:'来源',cell:r=>info.harnesses[r.harness]},
            {key:'records',label:'计入统计',numeric:true,cell:r=>exact(r.records)},
            {key:'undated',label:'缺少日期',numeric:true,cell:r=>exact(r.undated)},
            {key:'duplicates',label:'已排除的重复累计',numeric:true,cell:r=>exact(r.duplicates)},
            {key:'reported',label:'日志含金额',numeric:true,cell:r=>exact(r.reported)},
          ]}/>
          <div className="panel-body muted">缺少日期的记录只计入全部历史。已确认重复的累计行保留在账本中，不再相加。</div>
        </Panel></details>
        <Panel title="扫描与刷新" actions={active?
          <button onClick={()=>void action('cancelScan')} disabled={progress.type==='cancel'}><Square size={14}/>取消扫描</button>:
          <button onClick={scan} className="primary"><Play size={16}/>{scanned?.state==='cancelled'?'继续扫描':'立即扫描'}</button>}>
          {active&&<div className="thin-progress"/>}
          <div className="panel-body setting-list">
            <label>启动时自动发现和扫描 <input type="checkbox" checked={info.preferences.startup} onChange={e=>preferences({startup:e.target.checked})}/></label>
            <label>自动刷新间隔 <select value={info.preferences.refresh} onChange={e=>preferences({refresh:Number(e.target.value)})}
              aria-label="自动刷新间隔">{[0,15,30,60,120,300].map(n=><option value={n} key={n}>{n?n+' 秒':'关闭'}</option>)}</select></label>
            <div>增量游标 <strong>每个批次与用量同事务提交</strong></div>
          </div>
        </Panel>
        <Panel title="本地存储" actions={<button onClick={()=>setTab('backup')}>备份与恢复</button>}>
          <div className="panel-body setting-list">
            <div>自有 SQLite <strong className="path">{info.test?'独立测试数据库':info.storage}</strong></div>
            <div>主库大小 <strong>{exact(info.stats.bytes/(1024*1024))} MB</strong></div>
            <div>历史保留 <strong>长期保留</strong></div>
          </div>
        </Panel>
      </div>
      <div className="stack">
        <Panel title="采集诊断" actions={<button onClick={()=>setTab('diagnostic')}>查看明细</button>}>
          <ScanSummary value={currentProgress??undefined}/>
          <div className="panel-body setting-list">
            <div>采集状态 <strong>{active?(progress.type==='cancel'?'取消中':`扫描中 · ${zh(progress.harness)}`):scanned?zh(scanned.state):'等待首次扫描'}</strong></div>
            <div>扫描耗时 <strong>{currentProgress?.elapsed==null?'—':exact(currentProgress.elapsed/1000)+' 秒'}</strong></div>
            <div>最近完成采集 <strong>{timeLabel(scanned?.finished,info.preferences.zone,true)}</strong></div>
            <div>最近用量 <strong>{timeLabel(info.stats.last,info.preferences.zone,true)}</strong></div>
            <div>最早用量 <strong>{timeLabel(info.stats.first,info.preferences.zone,true)}</strong></div>
          </div>
        </Panel>
        <Panel title="显示与隐私" actions={<button onClick={()=>setTab('display')}>调整</button>}>
          <div className="panel-body setting-list"><div>语言 <strong>{info.preferences.language==='en-US'?'English':'简体中文'}</strong></div>
            <div>时区 <strong>{info.preferences.zone}</strong></div><div>项目表示 <strong>本地别名</strong></div>
            <div>外部网络 <strong>{info.preferences.allowNetwork?'官方定价与公开汇率':'联网查询已关闭'}</strong></div><div>采集内容 <strong>离线读取用量元数据</strong></div>
          </div>
        </Panel>
      </div>
    </div>}
    {tab==='diagnostic'&&<>
      <div className="grid">
        <Panel title="最新扫描结果"><ScanSummary value={currentProgress??undefined}/></Panel>
        <Panel title="本机结构诊断" actions={<button onClick={()=>void action<Record<string,unknown>>('diagnostic').then(r=>{if(r)setDiagnostic(r)})}>运行诊断</button>}>
          {diagnostic?<pre className="diagnostic-output">{JSON.stringify(diagnostic,null,2)}</pre>:<div className="table-blank">显示格式、字段类型和计数</div>}
        </Panel>
      </div>
      <div className="grid">
        <Panel title="最近扫描"><DataTable rows={scans} rowKey={row=>String(row.id)} columns={[
          {key:'time',label:'开始',cell:r=>timeLabel(r.started,info.preferences.zone,true)},
          {key:'state',label:'状态',cell:r=>zh(r.state)},
          {key:'new',label:'新入库',numeric:true,cell:r=>exact(r.detail.inserted)},
          {key:'error',label:'错误',numeric:true,cell:r=>exact(r.detail.errors)}]}/></Panel>
        <Panel title="累计诊断事项"><DataTable rows={issues} rowKey={row=>row.code} columns={[
          {key:'code',label:'事项',cell:r=><span className="group-label" title={r.code}>{skips[r.code]??zh(r.code)}</span>},{key:'n',label:'数量',numeric:true,cell:r=>r.n},
          {key:'last',label:'最近发现',cell:r=>timeLabel(r.last,info.preferences.zone,true)}]}/></Panel>
      </div>
    </>}
    {tab==='backup'&&<div className="grid">
      <Panel title="备份自有数据库" actions={<button className="primary" onClick={()=>void action('backup')}><Save size={15}/>创建备份</button>}>
        <div className="panel-body">备份含用量、来源路径、订阅、费率、设置和别名。文件未加密，请保存在可信位置。</div>
      </Panel>
      <Panel title="恢复备份" actions={<button onClick={()=>setRestore(!restore)}>{restore?'取消':'准备恢复'}</button>}>
        <div className="panel-body">恢复会替换当前自有数据库的内容。应用会先校验备份并保存当前数据库的恢复副本。
          {restore&&<button className="danger" onClick={()=>void action('restore').then(value=>{if(value)setRestore(false)})}>选择备份并恢复</button>}</div>
      </Panel>
    </div>}
    {tab==='export'&&<div className="grid">
      <Panel title="用量导出">
        <div className="panel-body inline-form"><select aria-label="导出范围" value={scope} onChange={e=>setScope(e.target.value as typeof scope)}>
          <option value="filtered">当前全局筛选</option><option value="all">全部用量历史</option></select>
          <button onClick={()=>void action('export',{format:'json',filter:scope==='all'?{preset:'all',zone:filter.zone}:filter})}>导出 JSON</button>
          <button onClick={()=>void action('export',{format:'csv',filter:scope==='all'?{preset:'all',zone:filter.zone}:filter})}>导出 CSV</button>
        </div>
      </Panel>
      <Panel title="历史管理">
        <div className="panel-body setting-list">
          <div><span>重解析现有来源</span><button onClick={()=>void action('reparse')}>核对并重解析</button></div>
          {info.lastReparse&&<div>上次重解析<strong>更新 {exact(info.lastReparse.proven)} · 保留缺源 {exact(info.lastReparse.retained)} · 源错误 {exact(info.lastReparse.sourceErrors)}</strong></div>}
          <p>删除只影响用量记录。订阅、独立轮次计时和扫描游标会保留。已删除记录不会通过重扫恢复。</p>
          <label>删除范围 <select value={deleteScope} onChange={e=>setDeleteScope(e.target.value as typeof deleteScope)}>
            <option value="filtered">当前全局筛选</option><option value="all">全部用量历史</option>
          </select></label>
          <button onClick={()=>{
            const pick:Filter=deleteScope==='all'?{preset:'all',zone:filter.zone,granularity:filter.granularity,
              unit:filter.unit,bucketSize:filter.bucketSize,weekStart:filter.weekStart}:filter
            void action<{count:number;fingerprint:string}>('historyPreview',{filter:pick}).then(data=>{if(data){setDeletion({...data,filter:pick});setVerifyText('')}})
          }}>预览删除范围</button>
          {deletion&&<div className="danger-zone"><p><strong>{deleteScope==='all'?'全部用量历史':'当前全局筛选'}</strong> · 此范围有 {exact(deletion.count)} 条记录。输入「删除」确认。</p>
            <input aria-label="删除确认" value={verifyText} onChange={e=>setVerifyText(e.target.value)}/>
            <button className="danger" disabled={verifyText!=='删除'||!deletion.count} onClick={()=>void action('historyDelete',deletion).then(value=>{if(value!=null)setDeletion(null)})}>删除已预览历史</button>
            <button onClick={()=>setDeletion(null)}>取消</button></div>}
        </div>
      </Panel>
    </div>}
    {tab==='display'&&<div className="grid">
      <Panel title="时间与显示">
        <div className="panel-body setting-list">
          <label>界面语言 <select value={info.preferences.language}
            onChange={e=>preferences({language:e.target.value as Preferences['language']})}>
            <option value="zh-CN">简体中文</option><option value="en-US">English</option>
          </select></label>
          <form className="inline-form" onSubmit={e=>{e.preventDefault();preferences({zone})}}>
            <label>IANA 时区 <input aria-label="IANA 时区" value={zone} onChange={e=>setZone(e.target.value)} placeholder="Asia/Shanghai" required/></label>
            <button>应用时区</button>
          </form>
          <label>每周起点 <select value={info.preferences.weekStart} onChange={e=>preferences({weekStart:Number(e.target.value)})}>
            <option value={1}>周一</option><option value={7}>周日</option></select></label>
          <label>Token 显示 <select value={info.preferences.tokenUnit} onChange={e=>preferences({tokenUnit:e.target.value})}>
            <option value="full">完整整数</option><option value="compact">紧凑单位</option></select></label>
        </div>
      </Panel>
      <Panel title="界面主题">
        <div className="panel-body theme-settings">
          <fieldset><legend>外观模式</legend>
            {(Object.entries(appearances) as [Preferences['appearance'],string][]).map(([id,label])=>
              <label key={id}><input type="radio" name="appearance" value={id} checked={info.preferences.appearance===id}
                onChange={()=>preferences({appearance:id})}/>{label}</label>)}
          </fieldset>
          <fieldset><legend>强调色</legend>
            {(Object.entries(accents) as [Preferences['accent'],string][]).map(([id,label])=>
              <label key={id}><input type="radio" name="accent" value={id} checked={info.preferences.accent===id}
                onChange={()=>preferences({accent:id})}/><span className="theme-swatch" data-preview-accent={id} aria-hidden="true"/>{label}</label>)}
          </fieldset>
        </div>
      </Panel>
      <Panel title="应用与隐私">
        <div className="panel-body setting-list"><div>版本 <strong>v{info.version}</strong></div><div>统计库 <strong>SQLite</strong></div>
          <div>采集权限 <strong>只读</strong></div><div>遥测 <strong>未集成</strong></div>
          <label>允许查询公开价格与汇率 <input type="checkbox" checked={info.preferences.allowNetwork}
            onChange={e=>preferences({allowNetwork:e.target.checked})}/></label>
          <p className="muted">开启后，模型价格由你手动检查。显示外币订阅时自动获取公开汇率。关闭后只用本地费率和已有汇率缓存。</p>
        </div>
      </Panel>
    </div>}
  </>
}
