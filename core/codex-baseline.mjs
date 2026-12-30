import { bigStatement, transaction } from './storage.mjs';

const fields=['input','output','cache_read','cache_write','reasoning','source_total','total'];

// A resumed rollout may start with a cumulative counter from a previously
// scanned file. Only a complete prefix of one earlier rollout can cover it.
// Do not combine branches, providers, partial counters, or unrelated sessions.
function covered(base,rows) {
  let file, sums;
  for (const row of rows) {
    if (row.file!==file) {
      file=row.file;
      sums=fields.map(()=>0n);
    }
    if (!sums) continue;
    if (row.at==null || row.at>=base.start || row.loc==null || row.provider!==base.provider ||
        row.project!==base.project || row.basis!=='response_usage_record' || row.grain!=='request' ||
        row.total==null || row.total!==row.source_total) {
      sums=null;
      continue;
    }
    for (const [i,key] of fields.entries()) {
      if (base[key]==null && row[key]==null) continue;
      if (base[key]==null || row[key]==null || (sums[i]+=row[key])>base[key]) {
        sums=null;
        break;
      }
    }
    if (sums && fields.every((key,i)=>base[key]==null || sums[i]===base[key])) return true;
  }
  return false;
}

export function reconcileCodexBaselines(db,sourceId) {
  const bases=bigStatement(db,`SELECT id,file,session,provider,project,start,${fields}
    FROM usage WHERE source=? AND harness='codex' AND grain='session_total' AND at IS NULL
    AND basis='initial_baseline_unallocated' AND start IS NOT NULL AND provider IS NOT NULL
    AND input IS NOT NULL AND output IS NOT NULL AND cache_read IS NOT NULL AND reasoning IS NOT NULL
    AND total>0 AND total=source_total`);
  const details=bigStatement(db,`SELECT file,loc,at,provider,project,basis,grain,${fields}
    FROM usage WHERE source=? AND harness='codex' AND session=? AND file<>? ORDER BY file,loc`);
  // Preserve the source row and its stable identity. A later deletion of the
  // underlying requests must never resurrect an aggregate of the deleted data.
  const mark=db.prepare("UPDATE usage SET basis='covered_initial_baseline' WHERE id=? AND basis='initial_baseline_unallocated'");
  const reconcile=()=>{
    let updated=0;
    for (const base of bases.all(sourceId)) {
      if (covered(base,details.iterate(sourceId,base.session,base.file))) updated+=mark.run(base.id).changes;
    }
    const matched=db.prepare("SELECT count(*) AS n FROM usage WHERE source=? AND harness='codex' AND basis='covered_initial_baseline'").get(sourceId).n;
    return {matched,updated};
  };
  return transaction(db,reconcile);
}
