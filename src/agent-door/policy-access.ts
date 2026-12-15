import type { Bindings } from '../auth.server'
import { ToolRefusal, type ToolContext } from '../modules/agent-door/index'
import { nativeAccess } from './native'

export async function policyExecutionAccess(env: Bindings, ctx: ToolContext, scope: string) {
  const access = await nativeAccess(env, ctx, scope, undefined, true)
  const policy = ctx.decidedPolicy
  if (!policy || policy.source !== 'business') throw new ToolRefusal('policy_changed')
  const {guard} = access
  // Keep the legacy manager's policy decision and current native authority in
  // the record transaction. Class-set /2 still requires a qualified surface.
  guard.sql += ` AND NOT EXISTS(SELECT 1 FROM agent_door_effect_head WHERE id=1)
    AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0 AND owner_id IS NOT NULL)
    AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1
      AND json_extract(envelope,'$.catalogue')='rer-agent-classes/1'
      AND json_extract(envelope,'$.revision')=? AND json_extract(envelope,'$.paused')=0
      AND json_extract(envelope,'$.exp')>unixepoch('now')
      AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
      AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?))`
  guard.values.push(policy.revision, ctx.agent.id, ctx.consent ?? null)
  return access
}
