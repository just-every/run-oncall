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

// Inactivity alone also describes a retired live route or a portable restore.
// Require the local, completed stage immediately before this cancellation.
// Use the same predicate for discovery and the guarded workspace write.
export async function restageGuard(access:NativeAccess,ctx:ToolContext,binding:string,source:IntakeSource) {
  const {id,revision,routing}=source
  if(source.active || revision<2 || !routing || routing.versions.length!==1 ||
    access.state.intakeReceipts?.some(receipt=>receipt.source===id))return
  const native='Revoked integration '+id+'; revision '+revision
  const revoked=access.state.audit.find(row=>row.kind==='intake-source-revoked' && row.at===source.updatedAt &&
    (row.text===native || row.text==='Revoked integration '+id+' at revision '+revision))
  if(!revoked)return
  const owner=await subject(binding,ctx),now=ctx.now()
  const completed=`EXISTS(SELECT 1 FROM oc_receiver_results r
    JOIN agent_door_calls c ON c.decision_id=r.decision AND c.digest=r.digest
    JOIN agent_door_audit a ON a.id=r.decision
    WHERE r.source=? AND r.revision=? AND r.action=? AND r.binding=? AND r.expires>?
    AND c.agent=? AND c.state='done' AND c.digest<>'' AND c.expires_at>?
    AND json_extract(a.row,'$.tombstone') IS NULL)`
  const sql=`NOT EXISTS(SELECT 1 FROM oc_receiver_stages WHERE source=?)
    AND NOT EXISTS(SELECT 1 FROM oc_receiver_results WHERE source=? AND action='activate')
    AND NOT EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=?)
    AND NOT EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=?)
    AND ${completed}`
  const values=[id,id,id,id,id,revision-1,'stage',owner,now,ctx.agent.id,now]
  // Routing cancellations are native administrator writes, with no agent call.
  if(revoked.text===native)return {sql,values}
  return {sql:sql+' AND '+completed,values:[...values,id,revision,'revoke',owner,now,ctx.agent.id,now]}
}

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
