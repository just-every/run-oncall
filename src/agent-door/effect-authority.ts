import { ownerClaimConfig, type Bindings } from '../auth.server'
import { settingsEffectAuthority } from '../modules/agent-door/settings-effect-authority'
import { claimedOncallOwner } from './people'
import type { NativeAccess } from './native'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'

export type EffectFence = Parameters<NonNullable<ToolDefinition['effectPolicy']>['execute']>[2]
export function requireFence(db: D1Database, fence: EffectFence) {
  return db.prepare('SELECT 1 WHERE (' + fence.sql + ')').bind(...fence.values).first().then(row => {
    if (!row) throw new ToolRefusal('effect_evidence_unavailable')
  })
}

export function effectAuthority(env: Bindings) {
  return async (business: string, installation: string) => {
    const claim = ownerClaimConfig(env)
    if (!claim || !business || claim.installationId !== installation) return null
    const [native, authority] = await Promise.all([
      claimedOncallOwner(env), settingsEffectAuthority(env.DB, { ...claim, appOrigin:env.AUTH_ORIGIN })(business, installation),
    ])
    if (!native || !authority) return null
    const guard={sql:`(${authority.guard.sql}) AND EXISTS(SELECT 1 FROM bs_settings s, oa_bootstrap b
      JOIN oa_operators o ON o.id=b.claim_id JOIN operator_members l ON l.operator_id=o.id JOIN oc_members m ON m.id=l.member_id
      WHERE s.singleton=1 AND b.singleton=1 AND o.role='owner' AND o.status='active'
      AND o.email=json_extract(s.document,'$.email') AND o.id=? AND o.version=? AND l.member_id=? AND m.data=?)`,
      values:[...authority.guard.values,native.operatorId,native.operatorVersion,native.id,native.data]}
    if (!await env.DB.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.values).first()) return null
    return {owner:authority.owner,receiverOwnerId:native.operatorId,guard}
  }
}

/** Bind the bearer subject to this very native actor in the effect transaction. */
export function sponsorIdentity(subject:string, member:string, email:string) {
  const sql=`(EXISTS(SELECT 1 FROM bs_settings s JOIN oa_bootstrap b ON b.singleton=1
    JOIN oa_operators o ON o.id=b.claim_id JOIN operator_members l ON l.operator_id=o.id
    WHERE s.singleton=1 AND s.stopped=0 AND s.owner_id=? AND l.member_id=? AND o.email=? AND o.role='owner' AND o.status='active')
    OR EXISTS(SELECT 1 FROM bs_settings s JOIN bs_team t ON t.business_id=? JOIN credentials c ON c.member=t.operator_id
      WHERE s.singleton=1 AND s.stopped=0 AND t.business_id<>s.owner_id AND t.operator_id=? AND t.email=?
      AND t.state='active' AND NOT EXISTS(SELECT 1 FROM operator_members WHERE member_id=t.operator_id)
      AND NOT EXISTS(SELECT 1 FROM bs_team other WHERE other.operator_id=t.operator_id AND other.business_id<>t.business_id AND other.state<>'conflict')))`
  return {sql,values:[subject,member,email,subject,member,email]}
}

export function sponsorFence(ctx: Parameters<NonNullable<ToolDefinition['effectPolicy']>['execute']>[1], fence:EffectFence):EffectFence {
  const grant=ctx.grant
  if (!grant) throw new ToolRefusal('effect_principal_unavailable')
  const sponsor=sponsorIdentity(grant.subject,ctx.person.id,grant.email)
  return {...fence,sql:`(${fence.sql}) AND ${sponsor.sql}`,values:[...fence.values,...sponsor.values]}
}

/** Commit a native record change only with the exact plan, policy, sponsor and enrollment that admitted it. */
export function fenceRecord(access:NativeAccess, ctx:ToolContext, fence:EffectFence) {
  if (access.state.revision!==fence.plan.evidence.workspaceRevision) throw new ToolRefusal('revision_conflict')
  const guard=sponsorFence(ctx,fence)
  access.guard.sql+=' AND ('+guard.sql+')'
  access.guard.values.push(...guard.values)
}

/** One Oncall record change that reaches no customer, money, agreement or other tool.
 * Its surface is the tool itself, so a company enrolls each one separately. */
export function recordEffect(surfaceId:string, inspect:(args:Record<string,unknown>,ctx:ToolContext)=>Promise<{access:NativeAccess;evidence:Record<string,unknown>}>,
  run:(args:Record<string,unknown>,ctx:ToolContext,fence?:EffectFence)=>ReturnType<ToolDefinition['run']>):NonNullable<ToolDefinition['effectPolicy']> {
  return {surfaces:[surfaceId],async prepare(args,ctx) {
    const {access,evidence}=await inspect(args,ctx)
    if (access.client || !ctx.consent || args.native_operation!==undefined) throw new ToolRefusal('effect_evidence_unavailable')
    return {surfaceId,surface:'business-tool',operation:'ordinary',complete:true,effects:[{kind:'internal'},{kind:'delivery',customerRecipients:0}],
      evidence:{workspaceRevision:access.state.revision,...evidence}}
  },execute:run}
}
