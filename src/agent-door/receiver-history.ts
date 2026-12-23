import type { Bindings } from '../auth.server'
import { ToolRefusal } from '../modules/agent-door/index'
import { DoorError } from '../modules/import-kit/src/door/protocol'
import { loadSnapshot, planRow } from '../modules/import-kit/src/door/store'
import type { DoorSnapshot } from '../modules/import-kit/src/door/types'
import { canonicalJson, sha256 } from '../modules/import-kit/src/provenance/identity'
import { importReader } from '../move-in/owner-door'
import { nativeId } from '../move-in/pagerduty-coverage'
import { pagerdutyCatchupContent } from '../move-in/pagerduty-source'
import { importsAllowed } from '../move-in/import-switch'
import type { NativeAccess } from './native'
import type { Receiver } from './receiver-source'

function conflict():never { throw new ToolRefusal('revision_conflict') }

// These vendor receivers and their services are retained evidence. Neither
// maps to an import-kit target. Adoption creates the native service separately.
function retained(snapshot:DoorSnapshot, request:Receiver, original:boolean) {
  const {integration,service}=request
  const definitions=[]
  for(const kind of ['integrations','services']) {
    const matches=(r:{kind:string;sourceId:string})=>r.kind===kind &&
      (kind==='integrations'?r.sourceId===integration:nativeId(r.sourceId)===service)
    const rows=snapshot.records.filter(matches)
    const raw=snapshot.plan.source.records.filter(matches)
    if(rows.length!==1 || rows[0].targets.length || raw.length>1 || (original && !raw.length)) conflict()
    // Omission retains the definition. A rejected replacement can also keep
    // the old inventory hash, so compare every explicit payload on this path.
    if(raw.length && sha256(canonicalJson(pagerdutyCatchupContent(raw[0].payload)))!==rows[0].sourceHash) conflict()
    definitions.push(rows[0].sourceHash)
  }
  return JSON.stringify(definitions)
}

// Completed plans remain journalled after Undo. Binding their count also
// invalidates a waiting decision if the head advances and then returns.
const journalSize=`(SELECT count(*) FROM ik_door_plans
  WHERE installation_id=? AND namespace='pagerduty' AND job_id IS NOT NULL)`
// The adoption marker identifies a bundle. It cannot distinguish two
// completed plans for the same bytes, even with different fingerprints.
const uniqueAccount=`(SELECT count(*) FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id
  WHERE p.installation_id=? AND p.namespace='pagerduty' AND p.bundle_sha256=? AND j.state='completed')=1`
const checkedPath=`(SELECT count(*) FROM json_each(?) step
  JOIN ik_door_plans p ON p.id=json_extract(step.value,'$.id')
  JOIN ik_jobs j ON j.id=p.job_id
  JOIN ik_door_approvals a ON a.plan_id=p.id AND a.fingerprint=p.fingerprint
  WHERE p.installation_id=? AND p.namespace='pagerduty' AND p.complete=1
    AND p.previous_id IS json_extract(step.value,'$.previous')
    AND p.snapshot_hash=json_extract(step.value,'$.hash') AND p.fingerprint=json_extract(step.value,'$.fingerprint')
    AND p.bundle_sha256=json_extract(step.value,'$.bundle') AND p.job_id=json_extract(step.value,'$.job')
    AND j.namespace=json_extract(step.value,'$.namespace') AND j.operation_key='door:'||p.id
    AND j.fingerprint=p.fingerprint AND j.destination='oncall' AND j.principal_id=? AND j.state='completed'
    AND EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM move_in_previews WHERE plan_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM ik_door_apply_failures WHERE plan_id=p.id))=?`

/** Read only. The owner door alone advances or repairs the journal. */
export async function receiverHistory(env:Bindings,access:NativeAccess,request:Receiver) {
  const {member,state,guard}=access
  const reader=importReader(env.DB,'pagerduty',member.id)
  const installation=reader.access.installationId
  const importEnabled=await importsAllowed(env)
  const head=await env.DB.prepare(`SELECT head_id,${journalSize} AS size FROM ik_door_namespaces
    WHERE installation_id=? AND namespace='pagerduty' AND pending_id IS NULL AND ${importEnabled}`)
    .bind(installation,installation).first<{head_id:string|null;size:number}>()
  if(!head?.head_id) conflict()
  const steps=[]
  const seen=new Set<string>()
  let id:string|null=head.head_id, definitions:string|undefined
  try {
    while(id && !seen.has(id)) {
      seen.add(id)
      const row=await planRow(reader,id)
      const snapshot=await loadSnapshot(reader,row)
      const original=id===request.planId
      const pair=retained(snapshot,request,original)
      if(definitions && definitions!==pair) conflict()
      definitions=pair
      steps.push({id,previous:row.previous_id,hash:row.snapshot_hash,fingerprint:row.fingerprint,
        bundle:row.bundle_sha256,job:row.job_id,namespace:snapshot.kitNamespace})
      if(original) {
        const marker='pd-account:'+snapshot.bundleSha256
        if(row.fingerprint!==request.reviewedFingerprint || (row.previous_id && seen.has(row.previous_id)) ||
          !state.audit.some(a=>a.id===marker && a.kind==='pagerduty-account-adopted' && a.actor===member.id)) conflict()
        guard.sql+=` AND ${importEnabled} AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)
          AND EXISTS(SELECT 1 FROM ik_door_namespaces WHERE installation_id=? AND namespace='pagerduty'
            AND head_id=? AND pending_id IS NULL) AND ${journalSize}=? AND ${uniqueAccount} AND ${checkedPath}`
        guard.values.push(state.revision,installation,head.head_id,installation,head.size,installation,snapshot.bundleSha256,
          JSON.stringify(steps),installation,member.id,steps.length)
        if(!await env.DB.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.values).first()) conflict()
        // A waiting approval binds this import path, not every later change in the
        // workspace. The guard above still pins the revision read for this commit.
        return {snapshot,history:sha256(JSON.stringify([steps,head.size]))}
      }
      id=row.previous_id
    }
  } catch(error) {
    if(error instanceof DoorError || error instanceof SyntaxError) conflict()
    throw error
  }
  return conflict()
}
