import { uiLocale } from './locale'

export type Ranges = 'today'|'yesterday'|'week'|'month'|'7'|'30'|'90'|'all'|'custom'
export type View = 'overview'|'usage'|'models'|'cache'|'performance'|'sessions'|'records'|'cost'|'rates'|'settings'
export type Filter = {
  preset: Ranges; granularity: string; zone: string; weekStart: number; unit: string; bucketSize: number
  from?: string; to?: string; harness?: string; status?: string; grain?: string; search?: string
  models?: string[]; project?: string; session?: string; cache?: string; tier?: string; effort?: string; referenceAt?: number; id?: string
  bucketAt?:number; unpriced?:'historical'|'reference'|'reported'; currency?:string
}
export type Period = {zone:string; start:number|null; end:number|null; preset:string}
export type Metric = {
  records: number; requests: number; complete: number; turns: number; timed: number; unallocated: number
  cacheSamples: number; cacheRate: number|null; outputRate: number|null
  known: Record<string,number>; total:string|null; input:string|null; output:string|null
  cache_read:string|null; cache_write:string|null; reasoning:string|null
}
export type Trend = Metric & {at:number}
export type Group = Metric & {key:string;label:string;parent?:string;relation?:string;children?:string[];project?:string;last?:number}
export type Groups = Record<'harness'|'provider'|'model'|'family'|'project'|'session'|'status'|'hour'|'tier'|'effort'|'grain', Group[]>
export type Sample = {n:number; missing:number;mean:number|null;p50:number|null;p95:number|null;first:number|null;last:number|null;
  bands:{start:number;end:number|null;n:number}[]}
export type Performance = Record<'request'|'turn'|'ttft'|'codexDuration'|'turnTTFT'|'turnTPS'|'throughput',Sample>
export type TimingBackfill = {files:number;checked:number;paired:number;timed:number;turnTTFT:number;turnTPS:number;written:number;reasons:Record<string,number>}
export type Money = {kind:string;currency:string;amount:string;records:number}
export type Payment = {id:string;start:number;end:number;currency:string;amount:string;label:string;
  usdCents:string|null;exchangeDate:string|null;exchangeFetched:number|null}
export type Dashboard = {
  period: Period; boundary:number; byTool:Record<string,Performance>; outside:Metric; summary:Metric; groups:Groups; trends:Trend[]; hasUnknown:number; modelCount:number;sessionCount:number
  activity:Record<string,string>; projects:number
  previous?:{period:Period;summary:Metric;trends:Trend[]}
  coverage: {historical:number;reference:number;reported:number}
  money: Money[]; payments:Payment[]; costBuckets:Money[]; moneyTrend:{at:number;values:Money[]}[]
  moneyGroups:Record<string,{key:string;label:string;models?:string[];values:Money[]}[]>
  performance:Performance; perfTrend:(Performance & {at:number})[]; perfModels:(Performance & {key:string;label:string})[]
  codexTurns:{id:string;at:number|null;session:string;model:string|null;status:string;duration:number|null;turn_ttft:number|null;
    output_tps:number|null;tps_reason:string|null}[]
  turnTPSReasons:Record<string,number>
  modelTrend:(Group & {trends:Trend[]})[]; cacheBands:{name:string;value:number}[]
}
export type Usage = {
  id:string; harness:string; src?:string; source:string; file:string; session:string; project:string
  at:number|null; start:number|null; time_basis:string; grain:string; status:string; provider:string|null
  model:string|null; schema:string; version:string|null; basis:string; tier:string|null; effort:string|null
  total:string|null; input:string|null; output:string|null; cache_read:string|null; cache_write:string|null; reasoning:string|null
  source_total:string|null; reported:string|null; currency:string|null; duration:number|null; ttft:number|null
  write_mode:string|null; generation_ms:number|null; loc:number|null; referenceReason?:string;partial?:{fresh:string|null;visible:string|null}; fields:Record<string,string>; historical:Estimate[]; reference:Estimate[]
}
export type RecordResult = {rows:Usage[];total:number;size:number;page:number;period:Period}
export type SessionResult = {rows:Group[];total:number;size:number;page:number}
export type Estimate = {rateId:string;amount:string;currency:string;breakdown:Record<string,string>;savings:string|null;packages?:string;budgetTokens?:string}
export type Rate = {
  id?: string; created?:number; kind:'historical'|'reference'; provider:string; model:string; currency:string
  start:string; end?:string|null; source:string; verified:string; tier?:string|null; unit:number
  cacheCondition?:string|null; contextMin?:string|null; contextMax?:string|null; writeMode:string
  input?:string|null; output?:string|null; cacheRead?:string|null; cacheWrite?:string|null; disabled?:boolean
}
export type RatePreview = {added:Rate[];changed:{before:Rate;after:Rate}[];unchanged:Rate[];fingerprint:string}
export type OfficialPricePreview = {
  token:string;changed:RatePreview['changed'];unchanged:number;
  unmatched:Pick<Rate,'provider'|'model'|'tier'|'currency'|'unit'|'contextMin'|'contextMax'|'cacheCondition'|'writeMode'>[];
  sources:{provider:string;models:string[];url:string;state:'matched'|'unavailable'|'unrecognized'}[]
}
export type Preferences = {refresh:number;startup:boolean;allowNetwork:boolean;zone:string;weekStart:number;tokenUnit:string;language:'zh-CN'|'en-US';
  appearance:'dark'|'light'|'system';accent:'orange'|'violet'|'blue'|'teal'|'amber'}
export type Progress = {
  type:string;command:string; code?:string; elapsed?:number; files?:number;processed?:number;inserted?:number;updated?:number
  duplicates?:number;issues?:number;errors?:number;deferred?:number; skipped?:number;unchanged?:number
  records?:number;first?:number|null;last?:number|null
  stage?:string;current?:number;total?:number;harness?:string;result?:Progress & {state?:string}
}
export type Source = {id:string;root:string;harness:string;enabled:number;status:string;checked:number|null;adapter?:string;
  detail?:Omit<Progress,'issues'> & {issues?:string[];issueCount?:number;schemas?:string[];adapter?:string;parsed?:number;reasons?:Record<string,number>;
    lastParsed?:{parsed:number;inserted:number;reasons:Record<string,number>};
    timestamps?:number;turnDurations?:number;requestDurations?:number;requestTTFT?:number;generationDurations?:number}}
export type Config = {
  preferences:Preferences; version:string;test:boolean;harnesses:Record<string,string>;storage:string;sources:Source[]
  stats:{first:number|null;last:number|null;records:number;bytes:number;scan?:{finished:number|null;state:string;detail:Progress}}
  catalogs:{models:{key:string;label:string;referenceKey:string;harnesses:string[]}[];projects:{id:string;alias:string}[]
    hasHistorical:boolean;health:{harness:string;records:number;duplicates:number;undated:number;reported:number}[]}
  lastReparse?:{proven:number;retained:number;sourceErrors:number;updatedAt:number}
  lastTimingBackfill?:TimingBackfill
}
export type Navigate = (view:View, patch?:Partial<Filter>)=>void
declare global {
  interface Window {
    usage: {
      invoke(name:string,input?:unknown):Promise<unknown>
      subscribe(notify:(event:Progress)=>void):()=>void
    }
  }
}
export const invoke = <T,>(name:string,input?:unknown) => window.usage.invoke(name,input) as Promise<T>

export const names: Record<string,string> = {codex:'Codex',opencode:'OpenCode',antigravity:'Antigravity',dsh:'DeepSeek Harness',
  request:'请求',turn:'轮次',session_delta:'会话差值',session_total:'会话总量',
  success:'成功',failed:'失败',interrupted:'中断',unknown:'未知',available:'可用',partial:'部分可用',
  pending:'等待扫描',disabled:'已停用',not_found:'未发现文件',busy:'暂时占用',no_access:'无权限',
  unsupported:'格式不支持',cancelled:'已取消',error:'发生错误',done:'已完成',running:'进行中',
  reported:'来源报告费用',historical:'历史费率估算',reference:'参考 API 等价值',referenceSavings:'参考缓存费用差额',
  historicalSavings:'历史缓存费用差额', observed:'源记录', derived:'派生', estimated:'估算', invalid:'无效',
  input:'输入 Token',output:'输出 Token',cacheRead:'缓存读取',cacheWrite:'缓存写入',reasoning:'推理输出',sourceTotal:'来源总量',total:'总 Token'
}
export const zh = (value: string | null | undefined) => value == null ? '未记录' : names[value] ?? value
const numberFormat=new Intl.NumberFormat(uiLocale,{maximumFractionDigits:2})
const compactFormat=new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:2})
export const exact = (value:string|number|null|undefined) => {
  if (value == null) return '—'
  return typeof value === 'number' ? numberFormat.format(value)
    : /^-?\d+$/.test(value) ? numberFormat.format(BigInt(value)) : value
}
export function token(value:string|null,compact=false) {
  if (value == null) return '—'
  if (!compact || BigInt(value)<10000n) return exact(value)
  return compactFormat.format(BigInt(value))
}
export const percent = (value:number|null|undefined) => value == null ? '—' : value.toFixed(2)+'%'
export const seconds = (value:number|null|undefined) => value == null ? '未记录' : (value/1000).toFixed(2)+' s'
const dateFormats = new Map<string,Intl.DateTimeFormat>()
export function timeLabel(epoch:number|null|undefined,zone:string,long=false) {
  if (epoch==null) return '未记录'
  const key=zone+Number(long)
  let format=dateFormats.get(key)
  if (!format) {
    format=new Intl.DateTimeFormat(uiLocale,{timeZone:zone,...(long?{year:'numeric'}:{}),month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:long?'2-digit':undefined,hourCycle:'h23'})
    dateFormats.set(key,format)
  }
  return format.format(epoch)
}
export const dayLabel=(at:number,zone:string)=>new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(at)
export function shortMoney(value:Money|undefined) {
  if (!value) return '未记录'
  const amount=Number(value.amount)
  if (amount!==0 && Math.abs(amount)<0.01) return value.currency+(amount<0?' > −0.01':' < 0.01')
  return value.currency+' '+new Intl.NumberFormat(uiLocale,{minimumFractionDigits:2,maximumFractionDigits:2}).format(amount)
}
export const moneyLabel = (value:Money|Estimate|undefined) => value ? `${value.currency} ${value.amount}` : '未记录'
export const errorText = (error:unknown) => {
  const raw = String((error as Error)?.message ?? error)
  const code = raw.match(/([a-z][a-z_]+)$/)?.[1] ?? ''
  const known:Record<string,string> = {invalid_date_range:'检查自定义日期的起止范围',invalid_timezone:'请输入有效的 IANA 时区',
    invalid_rate:'检查费率字段、生效日期、价格出处和核验日期',ambiguous_rate_import:'导入文件包含重复费率条件',
    overlapping_rate_context:'同一模型、档位与有效期内的上下文区间相交',
    network_disabled:'已在显示与隐私中关闭联网查询',
    invalid_rate_import:'无法识别费率 JSON 文件',price_preview_changed:'费率已变化，请重新预览',
    insufficient_pricing_fields:'当前组合缺少适用价格或用量字段',context_outside_rate:'组合同该费率的上下文区间不匹配',
    destination_exists:'目标文件已存在，请选择新文件名',worker_unavailable:'本地数据库工作进程无法启动',
    invalid_backup:'备份校验失败',invalid_database:'所选文件不是应用数据库',history_preview_changed:'数据已更新，请重新预览删除范围',
    scan_in_progress:'扫描进行中。请等待当前扫描结束或在设置中取消扫描',
    price_check_in_progress:'正在检查官方价格',language_load_failed:'无法打开选定语言的界面',
    invalid_alias:'别名须包含 1 至 80 个字符',invalid_payment:'请检查订阅周期、币种、金额与名称',
    invalid_payment_precision:'金额的小数位超过该币种的 ISO 4217 精度',payment_changed:'该笔支付已更新或删除，请刷新后重新确认'}
  return known[code] ?? (code ? '操作失败 · '+code : '操作失败')
}
