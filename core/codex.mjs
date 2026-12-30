import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { count, epochTime, isoTime, json, identifier, sumFields } from './model.mjs';

export const fingerprint = value => typeof value === 'string' && value.length ? createHash('sha256').update(value).digest('hex') : null;
const metrics = {
  input: 'input_tokens', output: 'output_tokens', cacheRead: 'cached_input_tokens',
  cacheWrite: 'cache_creation_tokens', reasoning: 'reasoning_output_tokens', sourceTotal: 'total_tokens',
};
function usage(value) {
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(Object.entries(metrics).map(([key, field]) => [key, value[field] == null ? null : count(value[field])]));
}
function delta(after, before) {
  if (!after || !before) return null;
  const result = {};
  for (const key of Object.keys(metrics)) {
    const a = count(after[key]), b = count(before[key]);
    if (a != null && b != null && a < b) return null;
    result[key] = a != null && b != null ? a - b : null;
  }
  if (result.input == null && result.output == null && result.sourceTotal == null) return null;
  return result;
}
const hasUsage = tokens => Object.values(tokens ?? {}).some(value => count(value) > 0n);
const zero = tokens => Object.fromEntries(Object.keys(tokens).map(k => [k, tokens[k] == null ? null : 0n]));
const derived = Object.fromEntries(Object.keys(metrics).map(key => [key,'derived']));
const equal = (a,b) => a && b && Object.keys(metrics).every(key=>count(a[key])===count(b[key]));
const turnStarts = new Set(['task_started','turn_started']);
const turnEnds = new Set(['task_complete','turn_complete','turn_aborted','task_aborted']);
const milliseconds = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const outputItems = new Set(['Reasoning','AgentMessage','reasoning','agent_message']);

function finishOutput(turn, status) {
  if (status !== 'success') return {tpsReason:'turn_incomplete'};
  const windows=Object.values(turn.windows??{});
  if (!windows.length || turn.invalidWindow) return {tpsReason:turn.invalidWindow?'output_window_incomplete':'output_window_missing'};
  const responses=Object.values(turn.responses??{});
  if (!responses.length) return {tpsReason:'response_usage_missing'};
  if (responses.length!==1 || turn.conflictingResponse) return {tpsReason:'response_attribution_ambiguous'};
  const tokens=count(responses[0]);
  if (!(tokens>0n)) return {tpsReason:'output_tokens_missing'};
  windows.sort(([a],[b])=>a-b);
  let [begin,end]=windows[0], duration=0;
  for (const [a,b] of windows.slice(1)) {
    if (a>end) { duration+=end-begin; begin=a; }
    end=Math.max(end,b);
  }
  return {outputMs:duration+end-begin,outputTokens:tokens,tpsReason:null};
}

function trackTurn(type,payload,state,row,write) {
  if (!write.turn || !payload) return;
  const turnId = fingerprint(payload.turn_id);
  if (!turnId) return;
  if (turnStarts.has(type)) {
    if (!ownsHistory(state)) return;
    (state.turnStarts ??= {})[turnId] = {
      at:row.at ?? (Number.isSafeInteger(payload.started_at) ? epochTime(payload.started_at*1000) : null),
      model:row.model, tier:row.tier, effort:row.effort,
    };
    return;
  }
  const start = state.turnStarts?.[turnId];
  if (!start) return;
  if (type==='item_completed' || type==='token_usage_record') {
    if (fingerprint(payload.thread_id)!==state.session) return;
    if (type==='item_completed' && outputItems.has(payload.item?.type)) {
      const at=milliseconds(payload.started_at_ms), end=milliseconds(payload.completed_at_ms);
      const item=fingerprint(payload.item.id);
      if (!item || at==null || end==null || end<=at) { start.invalidWindow=true; return; }
      const windows=start.windows??={};
      const prior=windows[item];
      if (prior && (prior[0]!==at || prior[1]!==end)) start.invalidWindow=true;
      else windows[item]=[at,end];
    }
    if (type==='token_usage_record') {
      const id=fingerprint(payload.response_id);
      if (!id) { start.conflictingResponse=true; return; }
      const responses=start.responses??={};
      const output=count(payload.usage?.output_tokens)?.toString()??null;
      if (Object.hasOwn(responses,id) && responses[id]!==output) start.conflictingResponse=true;
      else responses[id]=output;
    }
    return;
  }
  if (!turnEnds.has(type)) return;
  delete state.turnStarts[turnId];
  const duration = milliseconds(payload.duration_ms);
  const observedTTFT = milliseconds(payload.time_to_first_token_ms);
  const status=type.endsWith('aborted')?'interrupted':payload.error?'failed':'success';
  write.turn({...row,turnId,at:start.at,model:row.model ?? start.model,tier:row.tier ?? start.tier,
    effort:row.effort ?? start.effort,duration,turnTTFT:duration!=null && observedTTFT>duration?null:observedTTFT,
    status,...finishOutput(start,status)});
}

function historyCut(payload) {
  const candidates = [payload.history_base?.forked_from_ordinal_exclusive, payload.forked_from_ordinal_exclusive,
    payload.subagent_history_start_ordinal, payload.history_base?.subagent_history_start_ordinal];
  return candidates.find(value => Number.isSafeInteger(value) && value >= 0) ?? null;
}

export function codexLine(event, state, { path, loc, write }) {
  const payload = event?.payload;
  const at = isoTime(event?.timestamp);
  state.ordinal = (state.ordinal ?? -1) + 1;
  if (!event || typeof event.type!=='string') { write.issue('invalid_codex_event',loc); return; }
  if (event?.type === 'session_meta' && payload?.id) {
    if (state.session && state.session !== fingerprint(payload.id)) {
      // Never carry a prior thread's counters, model, or unfinished turn into the next one.
      for (const key of Object.keys(state)) delete state[key];
      state.ordinal = 0;
    }
    const agent = payload.source?.subagent?.thread_spawn;
    const fork = payload.forked_from_id ?? payload.history_base?.forked_from_id;
    state.session = fingerprint(payload.id);
    state.parent = fingerprint(agent?.parent_thread_id ?? fork);
    state.relation = agent ? 'subagent' : fork ? 'fork' : null;
    state.cut = historyCut(payload);
    state.ownerReached = !state.parent || state.cut === 0;
    state.project = fingerprint(payload.cwd);
    state.provider = identifier(payload.model_provider);
    state.started = isoTime(payload.timestamp) ?? at;
    state.version = identifier(payload.cli_version);
    state.rollout = fingerprint(basename(path).replace(/\.jsonl(?:\.zstd?)?$/i,''));
    state.recognized = true;
    if (state.parent && state.cut == null) write.issue('lineage_requires_owner_marker', loc);
    return;
  }
  if (event?.type === 'thread.started' && event.thread_id) {
    if (state.session!==fingerprint(event.thread_id)) {
      for(const k of Object.keys(state)) if(k!=='ordinal') delete state[k];
    }
    state.recognized = true;
    state.session = fingerprint(event.thread_id);
    return;
  }
  if (!state.session) return;
  if (event.type === 'turn_context') {
    state.model = identifier(payload?.model) ?? state.model;
    state.tier = identifier(payload?.service_tier) ?? state.tier;
    state.effort = identifier(payload?.effort) ?? state.effort;
    return;
  }
  if (event.type === 'event_msg' && payload?.type === 'thread_settings_applied') {
    state.tier = identifier(payload.thread_settings?.service_tier) ?? state.tier;
    if (fingerprint(payload.thread_id) === state.session) state.ownerReached = true;
    return;
  }
  if (event.type === 'turn.completed' && event.usage) {
    write.parsed?.();
    const tokens = usage(event.usage);
    if (!tokens) return;
    write.row({ key: `exec:${state.session}:${state.ordinal}`, session: state.session, at, loc,
      model:state.model,provider:state.provider,project:state.project,tier:state.tier,effort:state.effort,
      grain:'turn', status:'success', schema:'codex-exec-jsonl', basis:'reported_turn_usage', tokens });
    return;
  }
  const row = { session: state.session, parent: state.parent, relation: state.relation, project: state.project,
    sessionStart: state.started, at, loc, model: identifier(payload?.model) ?? state.model,
    provider: state.provider, tier: state.tier, effort: state.effort, version: state.version, schema:'codex-rollout' };
  if (event.type === 'token_usage_record' || event.type === 'event_msg' &&
      (turnStarts.has(payload?.type) || turnEnds.has(payload?.type) || payload?.type==='item_completed')) {
    trackTurn(event.type==='event_msg'?payload?.type:event.type,payload,state,row,write);
  }
  if (event.type === 'token_usage_record') {
    write.parsed?.();
    const owned = fingerprint(payload?.thread_id);
    const ownsExplicitly = owned && owned === state.session;
    const tokens = usage(payload?.usage);
    const response = fingerprint(payload?.response_id);
    if (!response || !tokens) { write.issue('invalid_response_usage',loc); return; }
    const totals = usage(payload.thread_token_usage);
    if ((owned && !ownsExplicitly) || (!ownsExplicitly && !ownsHistory(state))) {
      if (totals && !owned) state.total = totals;
      return;
    }
    state.ownerReached = true;
    const prior = state.lastSnapshot;
    const belongsToSnapshot = prior && totals && equal(prior.total,totals);
    if (response !== state.lastResponse) {
      if (totals && !state.total && !state.parent && !state.lastResponse) {
        writeBaseline(row,delta(totals,tokens),state,write);
      }
      if (!belongsToSnapshot || equal(prior.tokens,tokens)) {
        write.row({ ...row, key:`response:${response}`, identities:belongsToSnapshot ? prior.identities : undefined, replaces:belongsToSnapshot ? prior.key : undefined,
          grain:'request', status:'success', basis:'response_usage_record', tokens,
          writeMode:tokens.cacheWrite == null ? 'unknown' : null });
      } else write.issue('response_and_snapshot_usage_conflict',loc);
      state.lastResponse = response;
      state.lastSnapshot = null;
    }
    // Promote only a continuous thread counter. Other generations maintain
    // independent snapshot totals even when the last response happens to match.
    state.continuous = !belongsToSnapshot && equal(delta(totals,state.total),tokens);
    if (state.continuous) {
      state.total=totals;
      state.totalAt=at;
    }
    state.responseTotals = totals;
    state.responseTokens = tokens;
    if (!totals) {
      state.pending = Object.fromEntries(Object.keys(metrics).map(key => [key, sumFields(count(state.pending?.[key] ?? 0), count(tokens[key]))]));
    }
    return;
  }
  if (event.type !== 'event_msg' || payload?.type !== 'token_count' || !payload.info) return;
  write.parsed?.();
  const totals = usage(payload.info.total_token_usage);
  if (!totals) { write.issue('cumulative_totals_missing',loc); return; }
  const last = usage(payload.info.last_token_usage);
  const before = state.total;
  const start = state.totalAt;
  state.total = totals;
  state.totalAt = at;
  if (!ownsHistory(state)) return;
  state.ownerReached = true;
  // Some rollout generations expose both a thread-wide total and a
  // snapshot-local total. A paired last-usage event is already accounted for.
  if (state.responseTokens && (equal(state.responseTotals,totals) ||
      (state.responseTotals && equal(state.responseTokens,last) &&
       !(state.continuous && equal(delta(totals,state.responseTotals),last))))) {
    if (!equal(state.responseTotals,totals) && !state.scopeDifference) {
      state.scopeDifference = true;
      write.issue('paired_response_counter_scope_differs',loc);
    }
    state.responseTokens = null;
    state.pending = null;
    return;
  }
  state.responseTokens=null;
  state.continuous=false;
  if (equal(totals,before)) return;
  let change = delta(totals,before ?? zero(totals));
  if (!change) {
    state.resets=(state.resets??0)+1;
    write.issue('cumulative_reset_or_correction',loc);
    state.pending = null;
    state.lastSnapshot = null;
    return;
  }
  if (!before) {
    const base = last && hasUsage(last) ? delta(totals,last) : totals;
    if (!state.lastResponse) writeBaseline(row,base,state,write);
    change = last && base ? last : null;
  }
  if (state.pending) {
    change = delta(change,state.pending);
    state.pending = null;
    if (!change) { write.issue('unreconciled_response_and_snapshot',loc); return; }
  }
  if (hasUsage(change)) {
    const key = `cumulative:${state.session}:${state.ordinal}:${at ?? ''}:${fingerprint(json(totals))}`;
    const stable = at == null ? null : ['snapshot',state.session,at,fingerprint(json(totals)),start??'',fingerprint(json(change))].join(':');
    const identities = stable ? [state.resets ? stable+':reset:'+state.resets : stable] : [];
    state.lastSnapshot = {total:totals,tokens:change,key,identities};
    write.row({ ...row, key, identities, start:start ?? null, timeBasis:'cumulative_interval',
      grain:'session_delta', basis:'cumulative_advance', tokens:change, fieldStates:derived });
  }
}

function ownsHistory(state) {
  return state.ownerReached || (state.cut != null && state.ordinal >= state.cut);
}

function writeBaseline(row,tokens,state,write) {
  if (!hasUsage(tokens)) return;
  write.issue('initial_baseline_unallocated',row.loc);
  write.row({ ...row, key: `baseline:${state.session}`, at:null, start:state.started,
    timeBasis:'unallocated_interval', grain:'session_total', basis:'initial_baseline_unallocated',
    tokens, model:null, tier:null, fieldStates:derived });
}
