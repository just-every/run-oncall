import type { Bindings } from '../auth.server'
import { signalFence } from './receiver-authority'
import { fail } from '../family/response-operations/domain'
import type { RateAdmission } from '../intake-rate/admission'

export type Drill = {
  id: string; source: string; service: string; tenant: string; sponsor: string; agent: string
  enabled: number; alert: string | null; opened: string | null; recovered: string | null; severity: string | null
  effect_seq:number|null; receiver_grant:string|null; grant_subject:string|null; acknowledged: string | null
}
export const drillPolicy = {
  action: 'suppress', fallback: 'reject', recipients: [], escalation: 'none',
  reminders: 'silent', recovery: 'silent', automaticIncident: false,
} as const

// Both branches require a current link to the paired installation.
export const managerBinding=(member:string)=>`(
  EXISTS(SELECT 1 FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
    JOIN operator_members l ON l.operator_id=o.id WHERE b.singleton=1 AND o.status='active' AND o.role='owner' AND l.member_id=${member})
  OR EXISTS(SELECT 1 FROM bs_team WHERE operator_id=${member} AND state='active' AND business_role='admin' AND business_id IS NOT NULL))`
export const drillAdmission = `EXISTS(SELECT 1 FROM oc_intake_drills d, agent_door_state p
    WHERE d.id=? AND d.enabled=1
    AND p.id=1 AND p.local_paused=0 AND d.policy_revision=json_extract(p.envelope,'$.revision') AND d.tenant=json_extract(p.envelope,'$.business')
    AND json_extract(p.envelope,'$.paused')=0 AND json_extract(p.envelope,'$.exp')*1000>?
    AND ((json_extract(p.envelope,'$.catalogue')='rer-agent-classes/1' AND d.effect_seq IS NULL AND NOT EXISTS(SELECT 1 FROM agent_door_effect_head WHERE id=1))
      OR (json_extract(p.envelope,'$.catalogue')='rer-agent-classes/2' AND d.effect_seq=json_extract(p.envelope,'$.seq')
        AND EXISTS(SELECT 1 FROM agent_door_effect_head h WHERE h.id=1 AND h.business=d.tenant AND h.seq=d.effect_seq
          AND h.revision=d.policy_revision AND h.installation=json_extract(p.envelope,'$.sub') AND h.iat=json_extract(p.envelope,'$.iat')
          AND json_extract(h.authority,'$.document_sha256')=json_extract(p.envelope,'$.effect_adoption.document_sha256')
          AND json_extract(p.envelope,'$.document.catalogue')='rer-agent-classes/2')
        AND EXISTS(SELECT 1 FROM json_each(p.envelope,'$.effect_adoption.surfaces') WHERE value='oncall.drills.enable.suppressed')
        AND d.grant_expires>unixepoch()
        AND EXISTS(SELECT 1 FROM agent_door_agents a WHERE a.id=d.agent AND a.sponsor=d.sponsor AND a.revoked=0)
        AND EXISTS(SELECT 1 FROM bs_settings s WHERE s.singleton=1 AND s.token=d.settings_token AND s.stopped=0
          AND s.owner_id=json_extract(s.document,'$.owner_id') AND s.owner_id=json_extract(p.envelope,'$.effect_adoption.owner') AND json_extract(s.document,'$.business')=d.tenant
          AND json_extract(s.document,'$.sub')=json_extract(p.envelope,'$.sub')
          AND EXISTS(SELECT 1 FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id JOIN operator_members l ON l.operator_id=o.id
            JOIN oc_members m ON m.id=l.member_id WHERE b.singleton=1 AND o.status='active' AND o.role='owner'
            AND o.email=json_extract(s.document,'$.email') AND json_extract(m.data,'$.active')=1 AND json_extract(m.data,'$.role')='admin'
            AND ((s.owner_id=d.grant_subject AND l.member_id=d.sponsor) OR EXISTS(SELECT 1 FROM bs_team t
              WHERE t.business_id=d.grant_subject AND t.operator_id=d.sponsor AND t.state='active' AND t.business_role='admin'))))))
    AND NOT EXISTS(SELECT 1 FROM json_each(p.envelope,'$.revoked.consents') WHERE value=d.consent)
    AND NOT EXISTS(SELECT 1 FROM agent_door_agents WHERE id=d.agent AND revoked=1)
    AND NOT EXISTS(SELECT 1 FROM json_each(p.envelope,'$.revoked.agents') WHERE value=d.agent)
    AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0 AND owner_id IS NOT NULL)
    AND ${managerBinding('d.sponsor')}
    AND EXISTS(SELECT 1 FROM oc_members WHERE id=d.sponsor AND json_extract(data,'$.active')=1 AND json_extract(data,'$.role')='admin'))`

export function readDrill(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM oc_intake_drills WHERE id=?').bind(id).first<Drill>()
}

export async function drillView(env: Bindings, row: Drill, endpoint: string) {
  const db=env.DB, fence=await signalFence(env,row)
  const paging = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM oc_on_call_due WHERE alert=?) AS queuedRuns,
    (SELECT COUNT(*) FROM oc_page_deliveries WHERE alert=?) AS deliveryRecords`)
    .bind(row.alert,row.alert).first<{queuedRuns:number;deliveryRecords:number}>()
  const admitting=!!await db.prepare('SELECT 1 WHERE '+drillAdmission+' AND ('+fence.sql+')').bind(row.id,Date.now(),...fence.values).first()
  return {admitting,id: row.id, source: row.source, service: row.service, enabled: Boolean(row.enabled),
    endpoint: endpoint === '/v2/enqueue' ? endpoint : '/api/ingress/intake:drill:'+row.id, key: row.id, policy: drillPolicy, paging,
    acknowledgedAt: row.acknowledged,
    alert: row.alert && {id: row.alert, suppressed: true, state: row.recovered ? 'recovered' : 'active',
      severity: row.severity, openedAt: row.opened, recoveredAt: row.recovered}}
}

/** Entered only after an existing receiver authenticates the dedicated drill credential.
 * No ordinary intake, recipient selection, reminder, or recovery sender runs on this path. */
export async function admitDrill(db: D1Database, row: Drill,
  input: {key: string; intent: string; severity: string; service?: string}, rate: RateAdmission) {
  const id=row.id
  if (input.key !== id || input.service !== undefined && input.service !== row.service ||
      !['trigger','recover'].includes(input.intent)) fail('Signal does not match this drill')
  if (input.intent === 'recover' && !row.opened) fail('Drill alert has not opened', 409)
  rate.guard.sql+=' AND EXISTS(SELECT 1 FROM oc_intake_drills WHERE id=? AND alert IS ? AND recovered IS ?)'
  rate.guard.values.push(id,row.alert,row.recovered)
  const opening = input.intent === 'trigger' && !row.opened
  const recovering = input.intent === 'recover' && !row.recovered
  const alert = row.alert ?? crypto.randomUUID()
  if (opening || recovering) {
    const at = new Date().toISOString()
    const changed=await db.prepare(`UPDATE oc_intake_drills SET alert=?,opened=?,severity=?,recovered=?
      WHERE id=? AND (${rate.guard.sql}) RETURNING id`)
      .bind(alert,row.opened??at,row.severity??input.severity,recovering?at:null,id,...rate.guard.values).first('id')
    if(changed!==id) fail('Drill or authority changed',409)
  } else if (!await db.prepare(`SELECT 1 WHERE ${rate.guard.sql}`).bind(...rate.guard.values).first()) {
    fail('Drill or authority changed',409)
  }
  return {id:alert,service:row.service,state:recovering || row.recovered ? 'recovered' : 'active',suppressed:true}
}
