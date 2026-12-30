import { useEffect, useState } from 'react'
import { DataTable, type Column } from './components'
import { exact, seconds, timeLabel, zh, errorText, invoke, type Config, type Dashboard, type Filter, type Navigate,
  type Group, type Usage, type RecordResult } from './types'

export type PageProps = {
  info:Config; data:Dashboard; filter:Filter; change:(patch:Partial<Filter>)=>void; go:Navigate
  action:<T,>(name:string,input?:unknown)=>Promise<T|undefined>
  revision:number; detail:(row:Usage)=>void; timingBusy?:boolean
}
export const byModel = (go:Navigate,row:Group) => go('records',{models:[row.key]})
export const groupDonut = (group:Group[]) => group.map(row=>({name:row.label,value:row.total}))
export const recordColumns = (zone:string):Column<Usage>[]=>[
  {key:'status',label:'状态',cell:r=><span className={'record-status '+r.status}><i/>{zh(r.status)}</span>},
  {key:'at',label:'时间',cell:r=>timeLabel(r.at,zone)},
  {key:'harness',label:'Harness',cell:r=><span className={'harness '+r.harness}>{zh(r.harness)}</span>},
  {key:'model',label:'模型',cell:r=>r.model??'未知'},
  {key:'grain',label:'粒度',cell:r=>zh(r.grain)},
  {key:'total',label:'总 Token',numeric:true,cell:r=>exact(r.total)},
  {key:'input',label:'输入 Token',numeric:true,cell:r=>exact(r.input)},
  {key:'cache_read',label:'缓存读取',numeric:true,cell:r=>exact(r.cache_read)},
  {key:'output',label:'输出 Token',numeric:true,cell:r=>exact(r.output)},
  {key:'duration',label:'耗时',numeric:true,cell:r=>seconds(r.duration)},
]

export function useRows(filter:Filter,revision:number,params:Record<string,unknown>) {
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

export function MiniRecords({filter,revision,detail,slow=false,count=5,cache=false}:Pick<PageProps,'filter'|'revision'|'detail'> & {slow?:boolean;count?:number;cache?:boolean}) {
  const rows = useRows(filter,revision,{size:count,sort:slow?'duration':'at'})
  if (rows.error) return <div className="inline-error">{rows.error}</div>
  if (!rows.data && rows.loading) return <div className="table-blank">正在读取记录…</div>
  const data=(rows.data?.rows??[]).filter(row=>!slow||row.duration!=null)
  const columns = recordColumns(filter.zone).filter(c=>c.key!=='status'&&(cache||c.key!=='cache_read'))
  if(cache) columns.push({key:'cache_write',label:'缓存写入',numeric:true,cell:r=>exact(r.cache_write)})
  return <DataTable rows={data} columns={columns} onPick={detail} rowKey={row=>row.id} empty={slow?'所选范围未记录可用耗时':'当前范围没有记录'}/>
}

export function composition(data:Dashboard) {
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
