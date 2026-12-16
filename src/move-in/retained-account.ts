import { fail } from '../family/response-operations/domain'
import { readD1ImportJob } from '../modules/import-kit/src/d1/jobs'
import { kitContext } from '../modules/import-kit/src/door/authority'
import { importedTargets, recordKey } from '../modules/import-kit/src/door/inventory'
import { loadSnapshot, planRow } from '../modules/import-kit/src/door/store'
import type { DoorRecord, DoorRequest, DoorSnapshot } from '../modules/import-kit/src/door/types'
import { canonicalJson, sha256 } from '../modules/import-kit/src/provenance/identity'
import { pagerdutyCatchupContent } from './pagerduty-source'
import { integrationService } from './pagerduty-saved-account'
import { nativeId } from './pagerduty-coverage'

const conflict=():never=>fail('The original account and checked schedule history must still match. Review the saved import journal again.',409)

// Capture every completed plan, including any detached or ambiguous one. Bind
// approval custody and the kit's monotonic job revisions in the commit as well.
// Undone jobs remain in the journal, so an advance and Undo invalidates review.
export const otherJobs=`(SELECT count(*) FROM ik_door_plans
  WHERE installation_id=? AND namespace='pagerduty' AND job_id IS NOT NULL AND id<>?)`
const lineage=`(SELECT json_group_array(json_object(
    'id',id,'job',job_id,'hash',snapshot_hash,'approval',approval_id,'owner',owner,
    'reviewer',reviewer,'at',approved_at,'revision',revision,'checked',checked))
  FROM (SELECT p.id,p.job_id,p.snapshot_hash,a.approval_id,a.owner,a.reviewer,a.approved_at,c.revision,
    (p.complete=1 AND j.operation_key='door:'||p.id AND j.destination='oncall' AND j.principal_id=?
     AND j.fingerprint=p.fingerprint AND j.checkpoint=j.total AND j.error IS NULL
     AND a.fingerprint=p.fingerprint AND a.owner=? AND a.approved_at<>'' AND a.approval_id<>''
     AND ((a.reviewer='operator' AND a.approval_id='operator:'||p.id) OR a.reviewer=a.approval_id)
     AND c.revision IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM move_in_previews WHERE plan_id=p.id)
     AND NOT EXISTS(SELECT 1 FROM ik_door_apply_failures WHERE plan_id=p.id)) AS checked
    FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id
    LEFT JOIN ik_door_approvals a ON a.plan_id=p.id
    LEFT JOIN ik_d1_custody_states c ON c.job_id=p.job_id
    WHERE p.installation_id=? AND p.namespace='pagerduty' AND j.state='completed' ORDER BY p.id))`

type Step={id:string;job:string;hash:string;checked:number}
const schedule=(kind:string)=>kind==='schedules'||kind==='schedules_v3'

// Workspace conversion reads the entire original file. Every row, including
// unmapped records, must have survived every step with the same ownership.
// A rejected replacement can keep the old inventory hash, so only disjoint
// schedule additions may follow. Never merge their payloads into the account.
function verifyInventory(path:DoorSnapshot[]) {
  const expected=new Map<string,DoorRecord>()
  const schedules=new Set<string>()
  for(const snapshot of path) {
    const {plan,records}=snapshot
    if(!plan.entries.length || plan.entries.length!==plan.source.records.length || plan.entries.length!==snapshot.sourceCount) conflict()
    for(const {source,identity,effects} of plan.entries) {
      const key=recordKey(source)
      if(expected.has(key) || (snapshot.previous!==null && !schedule(source.kind))) conflict()
      if(schedule(source.kind)) {
        if(schedules.has(source.sourceId)) conflict()
        schedules.add(source.sourceId)
      }
      const sourceHash=sha256(canonicalJson(pagerdutyCatchupContent(source.payload)))
      const targets=effects.map(e=>({kind:e.targetKind,id:e.targetId,ownerPlanId:snapshot.id,sourceIdentity:identity}))
      expected.set(key,{kind:source.kind,sourceId:source.sourceId,sourceHash,targets})
    }
    if(records.length!==expected.size || new Set(records.map(recordKey)).size!==expected.size) conflict()
    for(const row of records) {
      const original=expected.get(recordKey(row))
      if(!original || original.sourceHash!==row.sourceHash || canonicalJson(original.targets)!==canonicalJson(row.targets)) conflict()
    }
  }
  return [...expected.values()].flatMap(r=>r.targets)
}

export async function retainedAccount(read:DoorRequest,planId:string,fingerprint:string,head:string) {
  const {database:db,ownerPrincipalId:actor}=read.options
  const params=[actor,read.access.email,read.access.installationId]
  const result=await db.prepare(`SELECT ${lineage} AS history`).bind(...params).first<{history:string}>()
  if(!result) return conflict()
  const steps:Step[]=JSON.parse(result.history)
  const remaining=new Map(steps.map(row=>[row.id,row]))
  const bundles=new Set<string>(), path:DoorSnapshot[]=[]
  const checks=[`${lineage}=?`], values:unknown[]=[...params,result.history]
  let id:string|null=head
  while(id!==null) {
    const step:Step|undefined=remaining.get(id)
    if(!step?.checked) return conflict()
    remaining.delete(id)
    const row=await planRow(read,id)
    if(step.job!==row.job_id || step.hash!==row.snapshot_hash || bundles.has(row.bundle_sha256)) conflict()
    bundles.add(row.bundle_sha256)
    const snapshot=await loadSnapshot(read,row)
    if(snapshot.kitNamespace!=='door:'+sha256(canonicalJson([read.access.namespace,row.bundle_sha256,id]))) conflict()
    const job=await readD1ImportJob(step.job,{...kitContext(read,snapshot),reviewedFingerprint:row.fingerprint})
    if(job.state!=='completed' || snapshot.plan.mappingVersion!==read.options.mapping.version) conflict()
    path.unshift(snapshot)
    // Door chunks are outside the kit job revision. Match their actual contents
    // as well as the metadata, even if a withdrawal races the final batch.
    checks.push(`EXISTS(SELECT 1 FROM ik_door_plans WHERE id=? AND previous_id IS ? AND fingerprint=? AND bundle_sha256=?)
      AND (SELECT CASE WHEN min(ordinal)=0 AND max(ordinal)=count(*)-1 THEN group_concat(body,'') END
        FROM (SELECT ordinal,body FROM ik_door_plan_chunks WHERE plan_id=? ORDER BY ordinal))=?`)
    values.push(id,row.previous_id,row.fingerprint,row.bundle_sha256,id,canonicalJson(snapshot))
    id=row.previous_id
  }
  const saved=path[0]
  if(remaining.size || path.length<2 || saved.id!==planId || saved.plan.fingerprint!==fingerprint) conflict()
  const targets=verifyInventory(path)
  const records=saved.plan.source.records
  const integrations=records.filter(row=>row.kind==='integrations').map(row=>{
    const parent=integrationService(row,records)
    if(!parent) return conflict()
    return {integration:row.sourceId,service:nativeId(parent)}
  })
  const found=await importedTargets(read,targets)
  const native=found.map(({matches,current})=>{
    if(!matches || !current) return conflict()
    return {kind:current.targetKind,id:current.targetId,revision:current.revision,data:JSON.stringify(current.value)}
  })
  const latest=path.at(-1)!
  const data=JSON.stringify(native)
  // Users gain precisely one reviewed native link. All other targets must
  // still be byte-for-byte the ones checked by the kit.
  const after={sql:`NOT EXISTS(SELECT 1 FROM json_each(?) item WHERE NOT EXISTS(
    SELECT 1 FROM move_in_objects o WHERE o.kind=json_extract(item.value,'$.kind') AND o.id=json_extract(item.value,'$.id')
      AND CASE WHEN o.kind='user' THEN o.revision=? AND EXISTS(
        SELECT 1 FROM json_each(?) link WHERE json_extract(link.value,'$.email')=o.id
          AND o.data=json_set(json_extract(item.value,'$.data'),'$.adopted',json_object('memberId',json_extract(link.value,'$.memberId'))))
      ELSE o.revision=json_extract(item.value,'$.revision') AND o.data=json_extract(item.value,'$.data') END))`,params:[data]}
  return {saved,after,history:sha256(result.history),review:{headPlanId:head,headFingerprint:latest.plan.fingerprint,
      accountSha256:saved.bundleSha256,scheduleImports:path.length-1,integrations},
    evidence:{sql:checks.join(' AND '),params:values},
    native:{sql:`NOT EXISTS(SELECT 1 FROM json_each(?) item WHERE NOT EXISTS(
      SELECT 1 FROM move_in_objects o WHERE o.kind=json_extract(item.value,'$.kind') AND o.id=json_extract(item.value,'$.id')
        AND o.revision=json_extract(item.value,'$.revision') AND o.data=json_extract(item.value,'$.data')))`,params:[data]}}
}
