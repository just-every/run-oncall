import { ownerClaimConfig, type Bindings } from '../auth.server'
import { ToolRefusal, type ToolContext } from '../modules/agent-door/index'
import type { NativeAccess } from './native'
import { businessSubject } from './people'

// The same subject-to-member rules as people.sponsor(), evaluated in the commit.
const link=`(EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND owner_id=?1)
  AND EXISTS(SELECT 1 FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id JOIN operator_members l ON l.operator_id=o.id
    WHERE b.singleton=1 AND o.role='owner' AND o.status='active' AND l.member_id=?2)
 OR NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND owner_id=?1)
  AND (SELECT count(*) FROM bs_team WHERE business_id=?1 AND state<>'conflict' AND operator_id IS NOT NULL)=1
  AND EXISTS(SELECT 1 FROM bs_team WHERE business_id=?1 AND operator_id=?2 AND state<>'conflict')
  AND (SELECT count(*) FROM bs_team WHERE operator_id=?2 AND state<>'conflict' AND business_id IS NOT NULL)=1)`

/** Bind the Business subject and installation the request resolved through.
 * A bearer carries its subject; an approval resumes under the current link of
 * the same native sponsor, read here and held through commit. */
export async function receiverSponsor(env:Bindings, access:NativeAccess) {
  const ctx=access.principal as NativePrincipalContext
  const tagged=(ctx.person as Record<symbol,unknown>)[businessSubject] as string|undefined
  if (ctx.grant && tagged!==undefined && ctx.grant.subject!==tagged) throw new ToolRefusal('sponsor_unavailable')
  const subject=ctx.grant?.subject ?? tagged ?? await currentLink(env, access.member.id)
  const sql=link.replaceAll('?1','?').replaceAll('?2','?')
  const values=[...link.matchAll(/\?([12])/g)].map(m=>m[1]==='1'?subject:access.member.id)
  if (!subject || !await env.DB.prepare('SELECT 1 WHERE '+sql).bind(...values).first()) throw new ToolRefusal('sponsor_unavailable')
  access.guard.sql+=' AND '+sql
  access.guard.values.push(...values)
  return {subject, installation:ownerClaimConfig(env)?.installationId ?? ''}
}
type NativePrincipalContext=NativeAccess['principal']&{grant?:ToolContext['grant']}

async function currentLink(env:Bindings, member:string) {
  const owner=await env.DB.prepare(`SELECT s.owner_id AS id FROM bs_settings s, oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
    JOIN operator_members l ON l.operator_id=o.id WHERE s.singleton=1 AND b.singleton=1 AND o.role='owner' AND o.status='active' AND l.member_id=?`)
    .bind(member).first<{id:string|null}>()
  if (owner) return owner.id
  const team=(await env.DB.prepare("SELECT business_id AS id FROM bs_team WHERE operator_id=? AND state<>'conflict' AND business_id IS NOT NULL")
    .bind(member).all<{id:string}>()).results
  return team.length===1 ? team[0].id : null
}

export async function guardCoordinationPolicy(env: Bindings, current: NativeAccess, ctx: ToolContext) {
  if (ctx.decidedPolicy?.source === 'local') {
    current.guard.sql += ' AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_revision=?)'
    current.guard.values.push(ctx.decidedPolicy.revision)
    return
  }
  if (!ctx.decidedPolicy) throw new ToolRefusal('policy_unset')
  // Recheck the sponsoring link and Stop in the same transaction, including
  // when a signed-in approver resumes a previously held Business call.
  if (ctx.consent) await receiverSponsor(env, current)
  current.guard.sql += ` AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)
    AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND json_extract(envelope,'$.revision')=?
      AND json_extract(envelope,'$.paused')=0 AND json_extract(envelope,'$.exp')>?
      AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
      AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?))`
  current.guard.values.push(ctx.decidedPolicy.revision,ctx.now()/1000,ctx.agent.id,ctx.consent ?? null)
  if (ctx.consent) current.guard.sql += ' AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0 AND owner_id IS NOT NULL)'
}
