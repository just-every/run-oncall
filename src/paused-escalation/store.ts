import { canonical } from '../paging-store'
import { ToolRefusal } from '../modules/agent-door/index'
import type { NativeAccess } from '../agent-door/native'
import type { Policy, TargetReplacement } from './model'

type Row = {version: string; sponsor: string; data: string}
type Guard = NativeAccess['guard']

// Only current native targets and completed PagerDuty copies may be referenced.
// An imported user is identified by its PagerDuty source ID, not its email.
const invalidTargets = `SELECT json_extract(t.value,'$.kind') AS kind, json_extract(t.value,'$.id') AS id
  FROM json_each(?) t
  WHERE CASE json_extract(t.value,'$.kind')
    WHEN 'user' THEN NOT EXISTS(SELECT 1 FROM oc_members m WHERE m.id=json_extract(t.value,'$.id')
      AND json_extract(m.data,'$.active')=1 AND json_extract(m.data,'$.role') IN ('admin','responder'))
    WHEN 'schedule' THEN NOT EXISTS(SELECT 1 FROM paging_schedules s WHERE s.id=json_extract(t.value,'$.id'))
    ELSE 1<>(SELECT count(*) FROM move_in_objects o
      WHERE o.kind=CASE json_extract(t.value,'$.kind')
        WHEN 'pagerduty_user' THEN 'user'
        WHEN 'pagerduty_schedule' THEN 'schedule'
        WHEN 'pagerduty_schedule_v3' THEN 'pagerduty_schedule_v3' END
      AND json_extract(o.data,'$.sourceId')=json_extract(t.value,'$.id')
      AND COALESCE(json_extract(o.data,'$.sourceActivity'),'active')='active'
      AND EXISTS(SELECT 1 FROM ik_provenance p JOIN ik_jobs j ON j.id=p.job_id
        WHERE p.destination='oncall' AND p.target_kind=o.kind AND p.target_id=o.id
        AND p.reversed=0 AND j.state='completed'
        AND (j.namespace='pagerduty' OR EXISTS(SELECT 1 FROM ik_door_plans d
          WHERE d.job_id=j.id AND d.namespace='pagerduty'))))
  END`
const result = (row: Row) => ({...JSON.parse(row.data) as Policy, version: row.version, status: 'paused' as const})

async function find(db: D1Database, guard: Guard, id: string) {
  const row = await db.prepare(`SELECT
    (SELECT json_object('version',version,'sponsor',sponsor,'data',data) FROM paused_escalation_policies WHERE id=?) AS record
    WHERE ${guard.sql}`).bind(id, ...guard.values).first<{record: string | null}>()
  if (!row) throw new ToolRefusal('policy_changed')
  return row.record ? JSON.parse(row.record) as Row : null
}

export async function readPausedPolicy(db: D1Database, guard: Guard, id: string) {
  const row = await find(db, guard, id)
  if (!row) throw new ToolRefusal('not_found')
  return result(row)
}

export async function createPausedPolicy(db: D1Database, access: NativeAccess, policy: Policy) {
  const {guard, member} = access
  const data = canonical(policy)
  const targets = JSON.stringify(policy.levels.flatMap(level => level.targets))
  // The guard, target validation and unique identity are checked in the write.
  // The same payload and ID also survive loss of the door's replay receipt.
  const row = await db.prepare(`INSERT INTO paused_escalation_policies(id,version,sponsor,data)
    SELECT ?,?,?,? WHERE (${guard.sql}) AND NOT EXISTS(${invalidTargets})
    ON CONFLICT(id) DO NOTHING RETURNING version,sponsor,data`)
    .bind(policy.id, crypto.randomUUID(), member.id, data, ...guard.values, targets).first<Row>()
  if (row) return result(row)

  const existing = await find(db, guard, policy.id)
  if (existing?.data === data) return result(existing)
  if (existing) throw new ToolRefusal('revision_conflict', 'This policy ID already holds a different paused definition.')
  const missing = await db.prepare(invalidTargets + ' LIMIT 1').bind(targets).first<{kind: string; id: string}>()
  if (missing) throw new ToolRefusal('unsupported_target', 'The target does not identify one eligible native or completed PagerDuty record.', missing)
  throw new ToolRefusal('revision_conflict')
}

export async function replacePausedTarget(db: D1Database, access: NativeAccess, change: TargetReplacement) {
  const {guard, member} = access
  const {id, version, levelIndex, targetIndex, target} = change
  const row = await find(db, guard, id)
  if (!row) throw new ToolRefusal('not_found')
  if (row.sponsor !== member.id) throw new ToolRefusal('native_authority_required')
  if (row.version !== version) throw new ToolRefusal('revision_conflict')
  const policy = JSON.parse(row.data) as Policy
  const targets = policy.levels[levelIndex]?.targets
  if (!targets?.[targetIndex]) throw new ToolRefusal('invalid_arguments', 'Choose an existing level and target position.')
  if (targets.some((other, index) => index !== targetIndex && other.kind === target.kind && other.id === target.id))
    throw new ToolRefusal('invalid_arguments', 'That target already appears in this level.')
  targets[targetIndex] = target
  const updated = await db.prepare(`UPDATE paused_escalation_policies SET data=?,version=?
    WHERE id=? AND version=? AND sponsor=? AND (${guard.sql}) AND NOT EXISTS(${invalidTargets})
    RETURNING version,sponsor,data`)
    .bind(canonical(policy), crypto.randomUUID(), id, version, member.id, ...guard.values, JSON.stringify([target])).first<Row>()
  if (updated) return result(updated)
  const current = await find(db, guard, id)
  if (current?.version !== version) throw new ToolRefusal('revision_conflict')
  throw new ToolRefusal('unsupported_target', 'The replacement does not identify one eligible native or completed PagerDuty record.', target)
}

export async function removePausedPolicy(db: D1Database, access: NativeAccess, id: string, version: string) {
  const {guard, member} = access
  const removed = await db.prepare(`DELETE FROM paused_escalation_policies
    WHERE id=? AND version=? AND sponsor=? AND (${guard.sql}) RETURNING id`)
    .bind(id, version, member.id, ...guard.values).first<{id: string}>()
  if (!removed) {
    const row = await find(db, guard, id)
    if (row && row.sponsor !== member.id) throw new ToolRefusal('native_authority_required')
    if (row) throw new ToolRefusal('revision_conflict')
  }
  return {id, removed: true}
}
