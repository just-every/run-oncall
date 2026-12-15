import { fail, type Member } from '../family/response-operations/domain'
import { pagingSnapshot, putSchedule, putPolicy, bound } from '../paging-store'
import { workspaceRows, checkWorkspaceSize } from '../workspace-store'
import { sha256, canonicalJson } from '../modules/import-kit/src/provenance/identity'
import { loadSnapshot, planRow } from '../modules/import-kit/src/door/store'
import { DoorError } from '../modules/import-kit/src/door/protocol'
import type { DoorRequest } from '../modules/import-kit/src/door/types'
import type { D1Sql } from '../modules/import-kit/src/d1/types'
import { mailbox } from './rotations'
import { reviewPeople } from './pagerduty-people'
import { accountProposal } from './pagerduty-account'

export const completedAccount=`EXISTS(SELECT 1 FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id
    JOIN ik_door_namespaces n ON n.installation_id=p.installation_id AND n.namespace=p.namespace
    WHERE p.id=? AND p.installation_id=? AND p.namespace='pagerduty' AND n.head_id=p.id AND n.pending_id IS NULL
    AND p.fingerprint=? AND j.principal_id=? AND j.state='completed' AND j.destination='oncall'
    AND EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM move_in_previews WHERE plan_id=p.id))`

export async function reviewedAccountSnapshot(read: DoorRequest, planId: string) {
  try { return await loadSnapshot(read,await planRow(read,planId)) }
  catch(error) { if(error instanceof DoorError) fail(error.code,error.status); throw error }
}

/** Publish an explicit owner-reviewed native edit after the ordinary file
 * import. A single guarded batch commits both workspace and scheduling state. */
export async function adoptPagerDutyAccount(read:DoorRequest, db:D1Database, authority:()=>D1Sql, actor:Member,
  input:Record<string,unknown>|undefined, action:'account-preview'|'account-adopt') {
  const publish=action==='account-adopt'
  if(typeof input?.planId!=='string' || typeof input.reviewedFingerprint!=='string' ||
    Object.keys(input).some(key=>!['planId','reviewedFingerprint','workspaceFingerprint','peopleLinks'].includes(key)))
    fail('Supply the reviewed PagerDuty plan and fingerprint')
  if(read.access.namespace!=='pagerduty') fail('Workspace adoption requires a PagerDuty saved export')
  // The owner can inspect the real workspace conversion while the file is
  // still a pending preview. Only a checked completed head can publish it.
  const pending=`EXISTS(SELECT 1 FROM ik_door_plans p JOIN move_in_previews v ON v.plan_id=p.id
    JOIN ik_door_namespaces n ON n.pending_id=p.id AND n.installation_id=p.installation_id AND n.namespace=p.namespace WHERE p.id=? AND p.installation_id=?
    AND p.namespace='pagerduty' AND p.fingerprint=? AND p.job_id IS NULL
    AND EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=p.id))`
  const guard=`((${completedAccount})${publish?'':' OR '+pending}) AND (${authority().sql})`
  const params=()=>[input.planId,read.access.installationId,input.reviewedFingerprint,actor.id,...(publish?[]:[input.planId,read.access.installationId,input.reviewedFingerprint]),...authority().params??[]]
  const check=async()=>{if(!await db.prepare('SELECT 1 WHERE '+guard).bind(...params()).first())
    fail('Reconcile the current completed import as its administrator before adopting workspace records',409)}
  await check()
  const saved=await reviewedAccountSnapshot(read,input.planId)
  const snap=await pagingSnapshot(db)
  // A replay answers before the links are checked again: a member linked by the adoption may since have been removed.
  const marker='pd-account:'+saved.bundleSha256
  if(snap.workspace.audit.some(entry=>entry.id===marker && entry.kind==='pagerduty-account-adopted')) {
    await check()
    return {alreadyAdopted:true,source:saved.sourceCount}
  }
  const people=await reviewPeople(db,saved.plan.source.records,snap.workspace,input.peopleLinks)
  const workspaceFingerprint=sha256(canonicalJson([saved.id,actor.id,input.reviewedFingerprint,snap.workspace.revision,snap.revision,people.peopleLinks,'pagerduty-account-v4']))
  if(publish && workspaceFingerprint!==input.workspaceFingerprint) fail('Workspace changed since adoption preview. Review it again.',409)
  const at=new Date().toISOString()
  const proposal=accountProposal(saved.plan.source.records,snap.workspace,snap.archive.schedules,actor,at,people.peopleLinks)
  if(proposal.escalations.some(policy=>snap.archive.policies.some(existing=>existing.service===policy.service)))
    fail('Existing escalation policy on an imported service',409)
  bound({...snap.archive,schedules:[...snap.archive.schedules,...proposal.schedules],policies:[...snap.archive.policies,...proposal.escalations]})
  snap.workspace.audit.push({id:marker,at,actor:actor.id,kind:'pagerduty-account-adopted',text:'Adopted the reviewed PagerDuty workspace.'})
  checkWorkspaceSize(snap.workspace)
  const inventory=new Map(saved.records.filter(r=>r.kind==='users').map(r=>[r.sourceId,r.targets]))
  const links=saved.plan.source.records.filter(r=>r.kind==='users').map(user=>{
    const email=mailbox((user.payload as {email:string}).email)
    const target=inventory.get(user.sourceId)?.find(t=>t.kind==='user' && t.id===email)
    if(!target) fail('Imported identity differs from the reviewed user '+user.sourceId,409)
    return {email,memberId:proposal.memberIds.get(user.sourceId),sourceId:user.sourceId,ownerPlan:target.ownerPlanId,identity:target.sourceIdentity}
  })
  if(!publish){await check();return {...proposal.receipt,...people,workspaceFingerprint}}
  const token=crypto.randomUUID(),gate='EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND write_token=?)'
  const results=await db.batch([
    db.prepare(`UPDATE paging_control SET revision=revision+1,write_token=? WHERE id=1 AND revision=?
      AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?) AND ${guard}`)
      .bind(token,snap.revision,snap.workspace.revision,...params()),
    db.prepare('UPDATE workspace_control SET revision=revision+1,write_token=? WHERE id=1 AND '+gate).bind(token,token),
    ...workspaceRows(db,snap.workspace,token),
    ...proposal.schedules.map(s=>putSchedule(db,s,token)),...proposal.escalations.map(p=>putPolicy(db,p,token)),
    // Bind every adopted profile to the exact retained target, including profiles
    // a catch-up inherited. Losing any binding rolls back the native writes too.
    db.prepare(`UPDATE move_in_objects AS u SET revision=?,data=json_set(data,'$.adopted',json_object('memberId',json_extract(link.value,'$.memberId')))
      FROM json_each(?) link
        JOIN ik_door_plans d ON d.id=json_extract(link.value,'$.ownerPlan') AND d.namespace='pagerduty' AND d.installation_id=?
        JOIN ik_provenance p ON p.job_id=d.job_id AND p.destination='oncall' AND p.reversed=0
      WHERE u.kind='user' AND p.target_kind='user' AND p.target_id=u.id AND p.source_identity=json_extract(link.value,'$.identity')
        AND u.id=json_extract(link.value,'$.email') AND json_extract(u.data,'$.sourceId')=json_extract(link.value,'$.sourceId')
        AND u.revision=json_extract(p.record_json,'$.appliedRevision') AND ${gate}`).bind('account-'+token,JSON.stringify(links),read.access.installationId,token),
    db.prepare(`INSERT INTO ik_d1_assertions(ok) SELECT changes()=? WHERE ${gate}`).bind(links.length,token),
    db.prepare('DELETE FROM ik_d1_assertions WHERE '+gate).bind(token),
  ])
  if(results[0].meta.changes!==1) fail('Workspace, import or administrator changed. Review adoption again.',409)
  return {...proposal.receipt,...people,alreadyAdopted:false}
}
