import { ownerClaimConfig, type Bindings } from '../auth.server'
import { sponsorIdentity } from '../agent-door/effect-authority'
import { claimedOncallOwner } from '../agent-door/people'
import { receiverQualification } from '../agent-door/receiver-qualification'
import { receiverFence } from '../modules/agent-door/index'
import { parseReceiverClaim } from '../modules/agent-door/receiver-qualification'
import type { Drill } from './model'

const denied={sql:'0',values:[]}

/** A signal resumes the original enable. Its audience and authority cannot
 * be upgraded by installing a later release or by reusing the route secret. */
export async function signalFence(env:Bindings,row:Drill) {
  if (row.effect_seq===null) return {sql:'1',values:[]}
  const origin=ownerClaimConfig(env)
  if (!origin || !row.receiver_grant) return denied
  let saved
  try { saved=JSON.parse(row.receiver_grant) } catch { return denied }
  if (!row.grant_subject || !saved || typeof saved.email!=='string' || !saved.email) return denied
  const sponsor=sponsorIdentity(row.grant_subject,row.sponsor,saved.email)
  if (saved.catalogue==='rer-agent-classes/1') {
    return {sql:`${sponsor.sql} AND EXISTS(SELECT 1 FROM agent_door_state p JOIN oc_intake_drills d ON d.id=? WHERE p.id=1 AND d.receiver_grant=?
      AND json_extract(p.envelope,'$.effect_adoption.predecessor.seq')=?
      AND json_extract(p.envelope,'$.effect_adoption.predecessor.revision')=?
      AND json_extract(p.envelope,'$.effect_adoption.predecessor.document_sha256')=?
      AND NOT EXISTS(SELECT 1 FROM json_each(p.envelope,'$.effect_adoption.predecessor.revoked.agents') WHERE value=d.agent)
      AND NOT EXISTS(SELECT 1 FROM json_each(p.envelope,'$.effect_adoption.predecessor.revoked.consents') WHERE value=d.consent))`,
      values:[...sponsor.values,row.id,row.receiver_grant,saved.seq,saved.revision,saved.digest]}
  }
  if (saved.catalogue!=='rer-agent-classes/2') return denied
  const claim=parseReceiverClaim(saved.claim), scopes=saved.scopes
  if (!claim || !Array.isArray(scopes)) return denied
  const owner=await claimedOncallOwner(env)
  if (!owner) return denied
  const gate=await receiverFence({db:env.DB,seed:'oncall',receiverQualification:receiverQualification(env)},row.tenant,
    origin.installationId,claim,scopes,{epoch:claim.binding_epoch,bindings:[claim.id]},owner.operatorId,'oncall.drills.enable.suppressed',['own-tool-work'])
  if (!gate) return denied
  // Match the very enable and same active owner link when the alert is written.
  return {sql:`(${gate.sql}) AND ${sponsor.sql} AND EXISTS(SELECT 1 FROM oc_intake_drills d WHERE d.id=? AND d.receiver_grant=?)
    AND EXISTS(SELECT 1 FROM oa_bootstrap b JOIN oa_operators o ON b.claim_id=o.id JOIN operator_members l ON l.operator_id=o.id
      JOIN oc_members m ON m.id=l.member_id WHERE b.singleton=1 AND o.id=? AND o.version=? AND o.role='owner' AND o.status='active' AND m.id=? AND m.data=?)`,
    values:[...gate.values,...sponsor.values,row.id,row.receiver_grant,owner.operatorId,owner.operatorVersion,owner.id,owner.data]}
}
