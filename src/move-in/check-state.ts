import { fail } from '../family/response-operations/domain'
import type { DoorPlanRow, DoorRequest } from '../modules/import-kit/src/door/types'

export const snapshotHeld = (plan: string) =>
 `EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=${plan})`

export type ImportCheckState = 'pending' | 'withdrawn' | null

// Erasure withdraws the snapshot even if a successful check already removed the marker.
export const journalCheckState = `(SELECT CASE
 WHEN NOT ${snapshotHeld('d.id')} THEN 'withdrawn'
 WHEN EXISTS(SELECT 1 FROM move_in_previews v WHERE v.plan_id=d.id) THEN 'pending' END
 FROM ik_door_plans d WHERE d.job_id=j.id AND j.state='completed')`

export const journalLiveSchedules = `(SELECT json_group_array(p.target_id) FROM ik_provenance p
 WHERE p.job_id=j.id AND p.target_kind='schedule' AND p.reversed=0 AND j.state='completed')`

export const markedTargets = `FROM ik_provenance p JOIN ik_door_plans d ON d.job_id=p.job_id
 JOIN move_in_previews v ON v.plan_id=d.id JOIN ik_jobs j ON j.id=p.job_id
 WHERE p.destination='oncall' AND p.reversed=0 AND j.state='completed'`

export const uncheckedTarget = (kind:'schedule'|'integration',id='?') =>
 `SELECT 1 ${markedTargets} AND ${snapshotHeld('d.id')} AND p.target_kind='${kind}' AND p.target_id=${id}`

export const uncheckedBinding = (field:'intakeSource'|'emailAddress') =>
 `SELECT 1 FROM move_in_objects WHERE kind='integration' AND json_extract(data,'$.${field}')=?
 AND EXISTS(${uncheckedTarget('integration','move_in_objects.id')})`

export async function requireIntegrationCheck(db:D1Database,query:string,id:string) {
 if(await db.prepare(query).bind(id).first())fail('Check imported data in the saved journal before activating this integration',409)
}

/** The head compares inherited targets. A replacement matched its predecessor
 * before writing, and Undo can only restore that exact revision. */
export async function clearCheckedLineage({options:{database},access:{installationId,namespace},authority}:DoorRequest,planId:string) {
 await database.batch([database.prepare(`WITH RECURSIVE lineage(id, previous_id) AS (
  SELECT p.id,p.previous_id FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id
  JOIN ik_door_namespaces n ON n.installation_id=p.installation_id AND n.namespace=p.namespace AND n.head_id=p.id
  WHERE p.id=? AND p.installation_id=? AND p.namespace=? AND j.state='completed' AND ${snapshotHeld('p.id')}
  UNION SELECT p.id,p.previous_id FROM ik_door_plans p JOIN lineage l ON l.previous_id=p.id
  WHERE p.installation_id=? AND p.namespace=?
 ) DELETE FROM move_in_previews WHERE plan_id IN (
  SELECT l.id FROM lineage l JOIN ik_door_plans p ON p.id=l.id JOIN ik_jobs j ON j.id=p.job_id
  WHERE j.state='completed' AND ${snapshotHeld('l.id')}
 ) AND (${authority.sql})`).bind(planId,installationId,namespace,installationId,namespace,...authority.params??[])])
}

// A rewound namespace pointer must not turn a detached account into the
// current plan. The selected plan p must reach a root and cover every live
// completed job in this installation. Undone branches stay in the journal.
export const attachedPagerDutyHead=`(
 WITH RECURSIVE path(id,previous) AS (
   SELECT p.id,p.previous_id
   UNION SELECT d.id,d.previous_id FROM path l JOIN ik_door_plans d ON d.id=l.previous
    JOIN ik_jobs prior ON prior.id=d.job_id AND prior.state='completed'
    WHERE d.installation_id=p.installation_id AND d.namespace=p.namespace AND d.complete=1
 )
 SELECT EXISTS(SELECT 1 FROM path WHERE previous IS NULL)
   AND NOT EXISTS(SELECT 1 FROM ik_door_plans d JOIN ik_jobs other ON other.id=d.job_id
    WHERE d.installation_id=p.installation_id AND d.namespace=p.namespace
      AND other.state IN ('completed','undoing') AND d.id NOT IN (SELECT id FROM path)))`

// A schedule can inherit an account without replacing any native target.
// Guard the lineage as well as the marker, including inside every Undo batch.
// Leave cancellation, rollback and completed reversal bookkeeping intact.
export const latestPagerDutyJob=`EXISTS(SELECT 1 FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id
 WHERE p.job_id=? AND p.namespace='pagerduty' AND (j.state NOT IN ('completed','undoing') OR
   ${attachedPagerDutyHead} AND EXISTS(SELECT 1 FROM ik_door_namespaces n WHERE n.installation_id=p.installation_id
     AND n.namespace=p.namespace AND (n.pending_id=p.id OR (n.pending_id IS NULL AND n.head_id=p.id)))))`

export function allowAccountUndo(plan: DoorPlanRow) {
 if(plan.namespace!=='pagerduty') return
 return {sql:`${latestPagerDutyJob} AND NOT EXISTS(SELECT 1 FROM oc_audit WHERE id=?
   AND json_extract(data,'$.kind')='pagerduty-account-adopted')`,params:[plan.job_id,'pd-account:'+plan.bundle_sha256]}
}
