import { ownerClaimConfig, type Bindings } from '../auth.server'
import { claimedOncallOwner } from '../agent-door/people'
import { receiverQualification } from '../agent-door/receiver-qualification'
import { receiverFence, type ReceiverClaim } from '../modules/agent-door/index'
import type { Drill } from './model'

const denied={sql:'0',values:[]}

/** A signal resumes the original enable. Its audience and authority cannot
 * be upgraded by installing a later release or by reusing the route secret. */
export async function signalFence(env:Bindings,row:Drill) {
  if (row.effect_seq===null) return {sql:'1',values:[]}
  const origin=ownerClaimConfig(env)
  if (!origin || !row.receiver_grant) return denied
  const {claim,scopes}=JSON.parse(row.receiver_grant) as {claim:ReceiverClaim;scopes:string[]}
  const owner=await claimedOncallOwner(env)
  if (!owner) return denied
  const gate=await receiverFence({db:env.DB,seed:'oncall',receiverQualification:receiverQualification(env)},row.tenant,
    origin.installationId,claim,scopes,{epoch:claim.binding_epoch,bindings:[claim.id]},owner.operatorId,'oncall.drills.enable.suppressed',['own-tool-work'])
  if (!gate) return denied
  // Match the very enable and same active owner link when the alert is written.
  return {sql:`(${gate.sql}) AND EXISTS(SELECT 1 FROM oc_intake_drills d WHERE d.id=? AND d.receiver_grant=?)
    AND EXISTS(SELECT 1 FROM oa_bootstrap b JOIN oa_operators o ON b.claim_id=o.id JOIN operator_members l ON l.operator_id=o.id
      JOIN oc_members m ON m.id=l.member_id WHERE b.singleton=1 AND o.id=? AND o.version=? AND o.role='owner' AND o.status='active' AND m.id=? AND m.data=?)`,
    values:[...gate.values,row.id,row.receiver_grant,owner.operatorId,owner.operatorVersion,owner.id,owner.data]}
}
