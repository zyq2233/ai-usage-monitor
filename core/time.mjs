import { Temporal } from '@js-temporal/polyfill';

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export const GRANULARITIES = ['minute','hour','day','week','month','year','custom'];
const zdt = (epoch, zone) => Temporal.Instant.fromEpochMilliseconds(epoch).toZonedDateTimeISO(zone);
const days = { '7':7, '30':30, '90':90 };
const epoch = Temporal.PlainDate.from('1970-01-01');

export function verifyZone(zone) {
  try { return new Intl.DateTimeFormat('zh-CN',{timeZone:zone}).resolvedOptions().timeZone; }
  catch { throw new Error('invalid_timezone'); }
}

export function range(input = {}, now = Date.now()) {
  const zone = verifyZone(input.zone ?? localZone());
  const today = zdt(now,zone).startOfDay();
  const preset = input.preset ?? '30';
  if (preset === 'all') return { zone, start:null, end:null, preset };
  if (preset === 'custom') {
    const plainDate = value => {
      if (!/^\d{4}-\d\d-\d\d$/.test(value ?? '')) throw new Error('invalid_date_range');
      try { return Temporal.PlainDate.from(value); }
      catch { throw new Error('invalid_date_range'); }
    };
    const start = plainDate(input.from).toZonedDateTime(zone).epochMilliseconds;
    const end = plainDate(input.to).add({days:1}).toZonedDateTime(zone).epochMilliseconds;
    if (start >= end) throw new Error('invalid_date_range');
    return {zone,start,end,preset};
  }
  if (preset === 'yesterday') return {zone,start:today.subtract({days:1}).epochMilliseconds,end:today.epochMilliseconds,preset};
  const span = preset === 'today' ? 1 : preset === 'month' ? today.day :
    preset === 'week' ? (today.dayOfWeek-(input.weekStart===7?7:1)+7)%7+1 : Object.hasOwn(days,preset) ? days[preset] : null;
  if (!span) throw new Error('invalid_date_range');
  return {zone,start:today.subtract({days:span-1}).epochMilliseconds,end:today.add({days:1}).epochMilliseconds,preset};
}

export function bucketer(input, zone) {
  const granularity = input.granularity ?? 'day';
  const units = ['minute','hour','day'];
  const custom = granularity === 'custom';
  const unit = custom ? input.unit : granularity;
  const amount = custom ? Number(input.bucketSize) : 1;
  if (!GRANULARITIES.includes(granularity) || (custom && !units.includes(unit)) ||
      !Number.isInteger(amount) || amount < 1 || amount > 10080) throw new Error('invalid_granularity');
  const fixed = unit === 'minute' ? 60000*amount : unit === 'hour' ? 3600000*amount : null;
  if (!custom && unit==='hour') {
    let first=Infinity;
    return at=>{
      if(at==null) return null;
      if(at>=first && at<first+3600000) return first;
      first=zdt(at,zone).with({minute:0,second:0,millisecond:0}).epochMilliseconds;
      return first;
    };
  }
  if (fixed) return at => at == null ? null : Math.floor(at/fixed)*fixed;
  let start = Infinity, end = -Infinity;
  return (at) => {
    if (at == null) return null;
    if (at >= start && at < end) return start;
    let current = zdt(at,zone).startOfDay();
    if (unit === 'week') current = current.subtract({days:(current.dayOfWeek-(input.weekStart === 7 ? 7 : 1)+7)%7});
    if (unit === 'month') current = current.with({day:1}).startOfDay();
    if (unit === 'year') current = current.with({month:1,day:1}).startOfDay();
    if (custom) {
      const distance = epoch.until(current.toPlainDate()).days;
      current = current.subtract({days:((distance % amount)+amount)%amount}).startOfDay();
    }
    const step = unit === 'week' ? {days:7} : unit === 'month' ? {months:1} : unit === 'year' ? {years:1} : {days:amount};
    start = current.epochMilliseconds;
    end = current.add(step).startOfDay().epochMilliseconds;
    return start;
  };
}

export function previousRange(current) {
  if (current.start == null) return null;
  const start = zdt(current.start,current.zone).toPlainDate();
  const end = zdt(current.end,current.zone).toPlainDate();
  const prior = start.subtract({days:start.until(end).days}).toZonedDateTime(current.zone);
  const now=zdt(Date.now(),current.zone);
  const cutoff=current.preset==='today' && now.startOfDay().epochMilliseconds===current.start
    ? now.subtract({days:1}).epochMilliseconds : current.start;
  return { ...current, start:prior.epochMilliseconds, end:cutoff };
}

// Subscription dates are stored as UTC midnight date keys, not payment instants.
export function dateKeyAt(at,zone) {
  return zdt(at,zone).toPlainDate().toZonedDateTime('UTC').epochMilliseconds;
}

export function bucketInterval(input,zone,at) {
  const start=bucketer(input,zone)(at);
  const granularity=input.granularity ?? 'day';
  const unit=granularity==='custom' ? input.unit : granularity;
  const size=granularity==='custom' ? Number(input.bucketSize) : 1;
  const width=unit==='minute'?60000:unit==='hour'?3600000:null;
  if (width) return {start,end:start+width*size};
  const step=unit==='week'?{days:7}:unit==='month'?{months:1}:unit==='year'?{years:1}:{days:size};
  return {start,end:zdt(start,zone).add(step).startOfDay().epochMilliseconds};
}

export function localWeekHours(zone) {
  const format = new Intl.DateTimeFormat('en-GB',{timeZone:zone,weekday:'short',hour:'2-digit',hourCycle:'h23'});
  const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const cache = new Map();
  return at => {
    if (at == null) return null;
    const quarter = Math.floor(at/900000);
    if (!cache.has(quarter)) {
      const parts = Object.fromEntries(format.formatToParts(at).map(({type,value})=>[type,value]));
      cache.set(quarter,(days.indexOf(parts.weekday)+1)+'-'+parts.hour);
    }
    return cache.get(quarter);
  };
}
