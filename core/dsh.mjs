import { count, epochTime, identifier, sumFields } from './model.mjs';
import { fingerprint } from './codex.mjs';

const settlement = new Set(['assistant/message','assistant/attempt','compaction/summary']);
export function dshLine(event, state, { loc, write }) {
  if (!event || typeof event.type!=='string') { write.skip?.('invalid_dsh_event'); return; }
  write.parsed?.();
  if (event?.type === 'session') {
    state.version = Number(event.version);
    if (![1,2,3,4].includes(state.version) || !event.id) {
      write.issue('unsupported_dsh_header',loc);
      return;
    }
    state.recognized = true;
    state.session = fingerprint(event.id);
    state.started = epochTime(event.createdAt);
    state.project = fingerprint(event.cwd);
    state.parent = fingerprint(event.parentSessionId);
    state.seeded = event.isSeeded === true;
    state.relation = Number(event.delegationDepth) > 0 ? 'subagent' : state.seeded ? 'fork' : null;
    return;
  }
  if (!state.session) { write.skip?.('session_header_missing'); return; }
  const data = event?.data;
  if (!data || typeof data !== 'object') {
    if (settlement.has(event.type)) write.skip?.('missing_settlement_payload');
    return;
  }
  if (event.type === 'request/header' || event.type === 'request/context') {
    const route = event.type === 'request/header' ? data.header?.config : data;
    if (route) {
      state.model = identifier(route.model);
      state.provider = identifier(route.provider);
      state.effort = identifier(route.reasoningEffort);
    }
    return;
  }
  if (event.type === 'session/end-seed' && data.inherited === true) {
    // An active file may acquire the boundary only after the header was scanned.
    if (state.seeded && state.cut == null) state.cut=loc;
    return;
  }
  if (!settlement.has(event.type)) { write.skip?.('non_settlement_event'); return; }
  if (state.seeded && (state.cut == null || loc <= state.cut)) { write.skip?.('inherited_settlement'); return; }
  let observed = data.usage;
  if (!observed && Array.isArray(data.stream)) {
    observed = data.stream.findLast(record => record?.type === 'chunk' && record.chunk?.type === 'usage')?.chunk?.usage;
  }
  if (!observed) { write.skip?.('no_billable_settlement'); return; }
  const seq = count(event.seq);
  if (seq == null) { write.issue('missing_dsh_sequence',loc); return; }
  // The DSH TokenUsage schema omits cache counters when no cache usage was reported.
  // Preserve this as missing evidence unless totalTokens accounts for every token.
  const uncached = count(observed.inputTokens), rawOutput = count(observed.outputTokens);
  const sourceTotal = count(observed.totalTokens);
  const read = count(observed.cacheReadTokens), written = count(observed.cacheWriteTokens);
  const sumKnown = sumFields(uncached, rawOutput, read ?? 0n, written ?? 0n);
  const complete = sourceTotal != null && sourceTotal === sumKnown;
  const cacheRead = read ?? (complete ? 0n : null);
  const cacheWrite = written ?? (complete ? 0n : null);
  const components = sumFields(uncached,cacheRead,cacheWrite);
  const knownInput = sumFields(uncached,cacheRead ?? 0n,cacheWrite ?? 0n);
  const input = components ?? (sourceTotal != null && rawOutput != null && knownInput != null &&
    sourceTotal >= rawOutput + knownInput ? sourceTotal-rawOutput : null);
  const output = rawOutput ?? (sourceTotal != null && input != null && sourceTotal >= input ? sourceTotal-input : null);
  if ([uncached,output,cacheRead,cacheWrite,sourceTotal].every(value => value == null)) {
    write.skip?.('missing_settlement_counters'); return;
  }
  const compaction = event.type === 'compaction/summary';
  write.row({ key:`event:${state.session}:${seq}`, session:state.session, project:state.project, parent:state.parent,
    relation:state.relation, sessionStart:state.started, schema:`dsh-session-v${state.version}`, version:String(state.version),
    model:compaction ? data.model : state.model, provider:compaction ? data.provider : state.provider, effort:state.effort,
    at:epochTime(event.time), loc, grain:'request',
    status:data.interrupted ? 'interrupted' : event.type === 'assistant/attempt' ? 'failed' : 'success',
    basis:data.usage ? 'settlement_usage' : 'stream_usage_on_settlement',
    tokens:{input,output,cacheRead,cacheWrite,sourceTotal}, writeMode:'exclusive',
    fieldStates:{input:'derived',...(rawOutput == null && output != null ? {output:'derived'} : {}),
      ...(read == null && cacheRead != null ? {cacheRead:'derived'} : {}),
      ...(written == null && cacheWrite != null ? {cacheWrite:'derived'} : {})} });
}
