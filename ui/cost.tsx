import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Download } from 'lucide-react'
import { uiLocale } from './locale'
import { Cards, DataTable, Donut, Panel, TimePlot, openButton } from './components'
import { exact, moneyLabel, percent, shortMoney, timeLabel, zh, invoke, type Money, type Payment } from './types'
import type { PageProps } from './dataViews'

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
        if(event.nativeEvent.isComposing)return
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

export function CostPage({data,filter,action,go,change,info}:PageProps) {
  const online=info.preferences.allowNetwork
  const [kind,setKind]=useState<'reference'|'historical'|'reported'>('reference')
  const [currency,setCurrency]=useState('USD')
  const [compareId,setCompareId]=useState('')
  const payment=data.payments.find(p=>p.id===compareId)
  const [paymentCurrency,setPaymentCurrency]=useState('')
  const [subscription,setSubscription]=useState('')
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
    if(online&&hasForeign&&!tried.current){tried.current=true;refreshRates()}
  },[online,hasForeign,refreshRates])
  const availableCodes=[...new Set([...codes,'USD',...(editing&&editing!==true?[editing.currency]:[])])]
  const beginEdit=(row:Payment|true)=>{
    setEditing(row);setDeleting(null)
    setCurrencyInput(row===true?paymentCurrency||'USD':row.currency)
  }
  const found=data.money.filter(row=>['reference','historical','reported'].includes(row.kind))
  const paymentCurrencies=[...new Set(data.payments.map(row=>row.currency).concat(paymentCurrency||[]))].sort()
  const subscriptions=[...new Set(data.payments.map(p=>p.label))].sort()
  const activeSubscription=subscriptions.includes(subscription)?subscription:''
  const visiblePayments=data.payments.filter(p=>(!paymentCurrency||p.currency===paymentCurrency)&&(!activeSubscription||p.label===activeSubscription))
  const included=visiblePayments.filter(p=>p.usdCents!=null)
  const totalPaid=included.reduce((sum,p)=>sum+BigInt(p.usdCents??0),0n)
  const excluded=visiblePayments.length-included.length
  const estimate=(bucket:string)=>found.find(m=>m.kind===bucket&&m.currency===currency)
  const amounts=(values:Money[])=>values.find(m=>m.kind===kind&&m.currency===currency)?.amount??null
  const entries=(data.moneyGroups[group]??[]).flatMap(row=>amounts(row.values)!=null?[{...row,amount:amounts(row.values)}]:[])
    .sort((a,b)=>Number(b.amount)-Number(a.amount))
  const openGroup=(entry:typeof entries[number])=>go('records',group==='model'
    ? {models:kind==='reference'&&entry.models?entry.models:[entry.key]} : {[group]:entry.key})
  const covered=found.find(row=>row.kind===kind&&row.currency===currency)?.records??0
  const known=(key:string)=>found.find(row=>row.kind===key&&row.currency===currency)?.records??0
  const historyStatus=info.catalogs.hasHistorical?'无匹配费率':'未配置'
  const buckets=data.costBuckets.filter(row=>row.kind.startsWith(kind+'/')&&row.currency===currency)
  const periodMatches=payment && filter.preset==='custom' && filter.from===day(payment.start) && filter.to===day(payment.end-1)
  const canCompare=periodMatches && filter.harness && filter.models?.length && filter.models.every(key=>
    info.catalogs.models.some(model=>model.key===key&&model.harnesses.includes(filter.harness!))) && !filter.project && !filter.session && !filter.unpriced &&
    !filter.id && !filter.grain && !filter.status && !filter.cache && !filter.search && !filter.tier && !filter.effort && filter.bucketAt==null
  const referenceUSD=found.find(m=>m.kind==='reference' && m.currency==='USD')
  const ratio=canCompare && payment?.usdCents && Number(payment.usdCents)>0 && referenceUSD ?
    Number(referenceUSD.amount)*100/Number(payment.usdCents):null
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
  function day(when:number){return new Date(when).toISOString().slice(0,10)}
  return <>
    <div className="sub-tabs">{(['reference','historical','reported'] as const).map(key=><button key={key}
      className={kind===key?'active':''} onClick={()=>setKind(key)}>{zh(key)}</button>)}
      <select aria-label="模型估值币种" value={currency} onChange={e=>setCurrency(e.target.value)}>
        {[...new Set(['USD',currency,...found.map(r=>r.currency)])].map(c=><option key={c}>{c}</option>)}
      </select>
    </div>
    <Cards cards={[
      {label:'参考 API 等价值',value:shortMoney(estimate('reference')),fullValue:moneyLabel(estimate('reference')),note:`${known('reference')} 条记录 · 标准档参考`},
      {label:'历史费率估算',value:known('historical')?shortMoney(estimate('historical')):historyStatus,fullValue:known('historical')?moneyLabel(estimate('historical')):historyStatus,note:known('historical')?`${known('historical')} 条覆盖`:'按请求当日有效的自定义费率'},
      {label:'来源报告费用',value:known('reported')?shortMoney(estimate('reported')):'无金额字段',fullValue:known('reported')?moneyLabel(estimate('reported')):'无金额字段',note:known('reported')?`${known('reported')} 条覆盖`:'仅统计日志直接给出的金额'},
      {label:'订阅支付 USD 合计',value:included.length?usdCents(totalPaid):'未记录',
        note:included.length+' 笔已计入 · '+excluded+' 笔缺汇率'},
      {label:'当前费用覆盖',value:data.summary.records?percent(100*covered/data.summary.records):'—',note:`${data.summary.records-covered} 条缺少适用费用`},
    ]}/>
    {payment&&<Panel title={payment.label+' · '+day(payment.start)+' — '+day(payment.end-1)} actions={<button onClick={()=>setCompareId('')}>关闭</button>}>
      <div className="panel-body">
        {ratio!=null&&referenceUSD?<><strong>{ratio.toFixed(2)}×</strong> · {moneyLabel(referenceUSD)} / {usdCents(BigInt(payment.usdCents!))} · {percent(100*referenceUSD.records/data.summary.records)} · {referenceUSD.records} / {data.summary.records}</>:
          <p>保持付款周期，选择一个数据源和订阅包含的模型，清除其他筛选。缺汇率、零付款或无美元参考价时不计算。</p>}
        {filter.harness&&<div className="chips">{info.catalogs.models.filter(m=>m.harnesses.includes(filter.harness!)).map(m=>{
          const selected=filter.models??[]
          return <label key={m.key} className={selected.includes(m.key)?'chosen':''}>
            <input type="checkbox" checked={selected.includes(m.key)} disabled={selected.length>=30&&!selected.includes(m.key)}
              onChange={e=>change({models:e.target.checked?[...selected,m.key]:selected.filter(k=>k!==m.key)})}/>{m.label}
          </label>
        })}</div>}
        <p className="muted">仅比较所选模型的已估价用量与本笔整期付款。请排除额外付费或其他订阅的用量。倍率不代表实际节省。</p>
      </div>
    </Panel>}
    <div className="payment-caption">
      {!covered&&found.some(r=>r.kind===kind)&&<span>此口径有其他币种的记录，请切换币种。</span>}
      {kind==='reference'?'按所选参考价折算 API 等值。订阅付款单独列出，不计入估值。':
        kind==='historical'?'按请求时间匹配服务商、模型和有效期。请在「模型定价 → 历史费率」录入当时的单价。':
        '仅汇总原始日志的费用字段。金额为零也计入覆盖，缺失时不使用估值代替。'}
      {kind==='historical'&&<button className="text-button" onClick={()=>go('rates')}>前往模型定价</button>}
    </div>
    {(covered>0||kind==='reference')&&<div className="grid wide-left">
      <Panel title={zh(kind)+'趋势'} actions={<button onClick={()=>void action('export',{format:'json',filter})}><Download size={14}/>导出估值明细</button>}>
        <TimePlot unit={' '+currency} rows={data.moneyTrend} filter={filter} series={[{name:currency,values:data.moneyTrend.map(r=>amounts(r.values)),kind:'bar'}]}
          height={220} zoom empty="所选币种和口径暂无适用费用"/>
      </Panel>
      <Panel title="费用结构"><Donut entries={buckets.length?buckets.map(r=>({name:r.kind.endsWith('/input')?'非缓存输入':zh(r.kind.split('/')[1]),value:r.amount})):
        entries.map(e=>({name:e.label,value:e.amount}))} height={205}
        onPick={buckets.length?undefined:i=>openGroup(entries[i])}/></Panel>
    </div>}
    <Panel title="订阅支付记录" className="payments-panel" actions={<>
      <select aria-label="订阅名称筛选" value={activeSubscription} onChange={e=>setSubscription(e.target.value)} style={{maxWidth:180}}>
        <option value="">全部订阅</option>
        {subscriptions.map(label=><option key={label} value={label}>{label}</option>)}</select>
      <select aria-label="订阅支付币种筛选" value={paymentCurrency} onChange={e=>setPaymentCurrency(e.target.value)}>
        <option value="">全部币种</option>
        {paymentCurrencies.map(code=><option key={code} value={code}>{displayCode(code)}</option>)}</select>
      <button disabled={!online||fx==='refreshing'} onClick={()=>refreshRates(true)}>{!online?'联网查询已关闭':fx==='refreshing'?'正在更新汇率…':'更新汇率'}</button>
      <button className="primary" onClick={()=>beginEdit(true)}>记一笔支付</button></>}>
      <div className="payment-caption">按日期、订阅名称和币种合计整期付款，不随数据源、模型或项目筛选。</div>
      {(hasForeign||fx)&&<div className="panel-body muted">
        {!online?'当前仅使用已缓存的公开汇率。':fx==='unavailable'?'汇率暂不可用。已有汇率沿用上次成功值。':'USD 等值按最新可用公开汇率折算。'}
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
          <button onClick={()=>{setCompareId(r.id);setKind('reference');setCurrency('USD')
            change({preset:'custom',from:day(r.start),to:day(r.end-1),granularity:'day',bucketAt:undefined,unpriced:undefined,project:undefined,session:undefined})
            document.querySelector('main')?.scrollTo(0,0)}}>对比等值</button>
          <button onClick={()=>beginEdit(r)} aria-label={'编辑 '+r.label}>编辑</button>
          <button onClick={()=>{setEditing(null);setDeleting(r)}} aria-label={'删除 '+r.label}>删除</button></span>}]} rowKey={r=>r.id}/>
    </Panel>
    <Panel title="费用明细" actions={<select aria-label="费用分组" value={group} onChange={e=>setGroup(e.target.value as typeof group)}>
      <option value="model">按模型</option><option value="harness">按 Harness</option><option value="project">按项目</option></select>}>
      {kind==='reference'&&group==='model'&&<div className="panel-body muted">同款模型按统一参考价汇总。点击金额可核对各来源的原始记录。</div>}
      <DataTable rows={entries} columns={[{key:'label',label:'分组',cell:r=>r.label},
        {key:'amount',label:currency,numeric:true,cell:r=>r.amount??'—'}]}
        onPick={openGroup} rowKey={r=>r.key}/>
    </Panel>
    <Panel title="估值覆盖" actions={<button onClick={()=>void action('revalue',{filter})}>按本地费率重算</button>}>
      <div className="panel-body inline-form">
        <label>参考价快照日期 <input type="date" aria-label="参考价快照日期" value={filter.referenceAt?new Date(filter.referenceAt).toISOString().slice(0,10):''}
          onChange={e=>change({referenceAt:e.target.value?Date.parse(e.target.value+'T23:59:59Z'):undefined})}/></label>
        <span className="muted">留空采用当前有效的参考费率。不同币种分别显示。</span>
        {openButton('查看用量与费率依据',()=>go('records'))}
        {openButton('查看未覆盖记录',()=>go('records',{unpriced:kind,currency}))}
      </div>
    </Panel>
  </>
}
