import { checklistDecision } from '../incident-workflows/checklist-standing'
import type { Bindings } from '../auth.server'
import { pagingMailMode } from '../mail.server.mjs'
import { textRelay } from '../paging/text-relay'
import { incidentWithinServices } from '../incident-workflows/scope'
import { ToolRefusal, type ToolDefinition } from '../modules/agent-door/index'
import { requireFence, sponsorFence } from './effect-authority'
import { nativeAccess, type NativeAccess } from './native'

// Configuration alone says nothing about permission, readiness or past pages.
// In particular, never infer text readiness from another service's last page.
export function pagingConfiguration(env: Bindings) {
  const email = pagingMailMode(env)
  const text = textRelay(env) ? 'owner' : null
  return { paging: email || text ? 'CONFIGURED' : 'OFF', pagingConfiguration: { email, text } }
}

export function visibleIncidents(access: NativeAccess, id?: unknown) {
  const rows = access.state.incidents.filter(row => incidentWithinServices(access.state, row, access.services) && (!id || row.id === id))
  if (id && !rows.length) throw new ToolRefusal('not_found')
  return rows.map(row => {
    const decision = checklistDecision(access.state, row)
    const continuing = decision?.kind === 'checklist-standing' && decision.actor === access.member.id &&
      decision.checklistAgent === access.principal.agent.id
    return {...row, erasureConfirmation:`erase ${row.id}`, ...(continuing ? {continuingChecklistDelegate: true} : {})}
  })
}

// Each projection has its own independently qualified surface and scope.
export function coordinationReadEffect(env: Bindings, tool: ToolDefinition): NonNullable<ToolDefinition['effectPolicy']> {
  const surfaceId = tool.name
  return {
    surfaces:[surfaceId],
    async prepare(_args, ctx) {
      const access = await nativeAccess(env, ctx, tool.scope)
      if (access.client || !ctx.consent) throw new ToolRefusal('effect_evidence_unavailable')
      return {surfaceId, surface:'business-tool', operation:'ordinary', complete:true,
        effects:[{kind:'internal'}], evidence:{workspaceRevision:access.state.revision}}
    },
    async execute(args, ctx, fence) {
      const access = await nativeAccess(env, ctx, tool.scope)
      if (access.client || access.state.revision !== fence.plan.evidence.workspaceRevision) throw new ToolRefusal('revision_conflict')
      const response = await tool.run(args, ctx)
      const guarded = sponsorFence(ctx, fence)
      guarded.sql += ` AND (${access.guard.sql}) AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)`
      guarded.values.push(...access.guard.values, access.state.revision)
      await requireFence(env.DB, guarded)
      return response
    },
  }
}
