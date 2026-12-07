import type { ToolDefinition, ToolContext } from '../modules/agent-door/index'
import { ToolRefusal } from '../modules/agent-door/index'
import type { NativeAccess } from '../agent-door/native'
import { type EffectFence, requireFence, sponsorFence } from '../agent-door/effect-authority'
import { canonical } from '../paging-store'
import type { Drill } from './model'

type Args=Record<string,unknown>
type Execute=(args:Args,ctx:ToolContext,fence?:EffectFence)=>ReturnType<ToolDefinition['run']>
export const unusedDrill = `alert IS NULL AND acknowledged IS NULL AND NOT EXISTS(SELECT 1 FROM oc_key_rate_usage WHERE key_id='drill:'||oc_intake_drills.id)
  AND NOT EXISTS(SELECT 1 FROM oc_key_rate_notified WHERE key_id='drill:'||oc_intake_drills.id)`

/** Only the isolated receiver handles this verifier. Its write set is separate
 * from the alert, outbox, paging due and delivery tables used by the scheduler. */
export function drillEffects(action:string, inspect: (args:Args,ctx:ToolContext)=>Promise<{
  access:NativeAccess;row:Drill|null;view:{digest:string;policyRevision:number}
}>, run:Execute): NonNullable<ToolDefinition['effectPolicy']> {
  const surfaceId='oncall.drills.'+action+(action==='retire'?'.unused':'.suppressed')
  async function evidence(args:Args,ctx:ToolContext) {
    const {access,row,view}=await inspect(args,ctx)
    if (args.native_operation!==undefined || !ctx.consent || !ctx.grant || access.client) throw new ToolRefusal('effect_evidence_unavailable')
    if (action==='enable' && view.digest!==args.digest) throw new ToolRefusal('revision_conflict')
    if (action==='retire' && (!row || !await ctx.db.prepare('SELECT 1 FROM oc_intake_drills WHERE id=? AND '+unusedDrill).bind(row.id).first()))
      throw new ToolRefusal('effect_evidence_unavailable')
    return {workspaceRevision:access.state.revision,policyRevision:view.policyRevision,digest:view.digest,
      drill:row && {id:row.id,enabled:!!row.enabled,alert:row.alert,opened:row.opened,recovered:row.recovered,acknowledged:row.acknowledged},
      source:args.source,service:args.service,recipients:[],queues:[],action}
  }
  return {surfaces:[surfaceId],prepare:async(args,ctx)=>({
    surfaceId,surface:'business-tool',operation:'ordinary',complete:true,
    effects:action==='retire'?[{kind:'remove',removingResource:'oncall:drill:'+args.id,retention:'no-company-data'}]:
      [{kind:'internal'},{kind:'delivery',customerRecipients:0}],evidence:await evidence(args,ctx),
  }),execute:async(args,ctx,fence)=>{
    if (canonical(await evidence(args,ctx))!==canonical(fence.plan.evidence)) throw new ToolRefusal('revision_conflict')
    fence=sponsorFence(ctx,fence)
    await requireFence(ctx.db,fence)
    return run(args,ctx,fence)
  }}
}
