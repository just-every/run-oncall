import type {Bindings} from '../auth.server'
import {changeHash} from '../changes/credentials'
import {ToolRefusal,type ToolContext} from '../modules/agent-door/index'
import {persistNative,type NativeAccess} from './native'
import type {IntakeSource} from '../intake/model'

type Action='stage'|'activate'|'revoke'
export type Lookup={key:string;action:Action}
const subject=(binding:string,ctx:ToolContext)=>changeHash(JSON.stringify([binding,ctx.clientId,ctx.consent]))
const claim=` FROM agent_door_calls c JOIN agent_door_audit a ON a.id=c.decision_id
  WHERE c.agent=? AND c.key=? AND c.digest<>'' AND (c.expires_at IS NULL OR c.expires_at>?)
  AND json_extract(a.row,'$.tombstone') IS NULL`

// A result past its lookup window is unreadable. Removing it never touches the
// call claim, so an uncertain mutation stays claimed and is never released for retry.
export const expireReceiverResults=(db:D1Database,now:number)=>db.prepare('DELETE FROM oc_receiver_results WHERE expires<=?').bind(now)

// The claim exists before execution. Record what actually committed, even if
// the runtime stops before it can publish the caller's normal saved result.
export async function commitReceiver(env:Bindings,access:NativeAccess,ctx:ToolContext,binding:string,
  source:IntakeSource,action:Action,writes:(token:string)=>D1PreparedStatement[]) {
  if(!ctx.idempotencyKey)throw new ToolRefusal('idempotency_key_required')
  const owner=await subject(binding,ctx)
  const match=claim+" AND json_extract(a.row,'$.operation_id')=? AND json_extract(a.row,'$.tool')=?"
  const values=[ctx.agent.id,ctx.idempotencyKey,ctx.now(),ctx.operationId,
    'oncall.integrations.'+(action==='revoke'?'revoke':'bind')+'_receiver']
  access.guard.sql+=' AND EXISTS(SELECT 1'+match+')'
  access.guard.values.push(...values)
  await persistNative(env,access,token=>[...writes(token),expireReceiverResults(env.DB,ctx.now()),
    env.DB.prepare(`INSERT INTO oc_receiver_results(decision,digest,binding,action,source,revision,expires)
      SELECT c.decision_id,c.digest,?,?,?,?,?${match} AND EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)`)
      .bind(owner,action,source.id,source.revision,ctx.now()+30*86400000,...values,token)])
}

export async function resultFor(env:Bindings,ctx:ToolContext,binding:string,lookup:Lookup) {
  const found=await env.DB.prepare(`SELECT decision,action,source,revision FROM oc_receiver_results r
    WHERE binding=? AND action=? AND expires>? AND EXISTS(SELECT 1${claim}
      AND c.decision_id=r.decision AND c.digest=r.digest)`)
    .bind(await subject(binding,ctx),lookup.action,ctx.now(),ctx.agent.id,lookup.key,ctx.now()).first()
  return found?{status:'confirmed',...found}:{status:'indeterminate'}
}
