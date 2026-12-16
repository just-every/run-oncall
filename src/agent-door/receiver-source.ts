import type { Bindings } from '../auth.server'
import { changeHash } from '../changes/credentials'
import { completedAccount, reviewedAccountSnapshot } from '../move-in/account-adoption'
import { importReader } from '../move-in/owner-door'
import { nativeId } from '../move-in/pagerduty-coverage'
import { ToolRefusal } from '../modules/agent-door/index'
import { importEnabled } from './import-effects'
import type { NativeAccess } from './native'
import { receiverSponsor } from './receiver-sponsor'

export type Receiver = {
  planId:string; reviewedFingerprint:string; integration:string; service:string
  provider:'cloudflare'|'pingdom'|'sentry'
}

// A name, URL or position in the export is never a join key. The operator
// explicitly identifies the provider for generic vendor-hosted integrations.
export async function receiverSource(env:Bindings, access:NativeAccess, request:Receiver) {
  const {member,state,guard,principal}=access
  const {planId,reviewedFingerprint,integration,service,provider}=request
  const reader=importReader(env.DB,'pagerduty',member.id)
  guard.sql+=' AND '+importEnabled+' AND '+completedAccount+' AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)'
  guard.values.push(planId,reader.access.installationId,reviewedFingerprint,member.id,state.revision)
  if (!await env.DB.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.values).first()) throw new ToolRefusal('revision_conflict')
  const sponsor=await receiverSponsor(env,access)
  const saved=await reviewedAccountSnapshot(reader,planId)
  if (saved.plan.fingerprint!==reviewedFingerprint ||
      !state.audit.some(a=>a.kind==='pagerduty-account-adopted' && a.id==='pd-account:'+saved.bundleSha256))
    throw new ToolRefusal('revision_conflict')
  const records=saved.plan.source.records
  const rows=records.filter(r=>r.kind==='integrations' && r.sourceId===integration)
  if (rows.length!==1) throw new ToolRefusal('not_found')
  const data=rows[0].payload as Record<string,any>
  const parents=[data._service,data.service].filter(p=>p!==undefined)
  if (!parents.length || parents.some(p=>!p || typeof p.id!=='string' || !p.id || nativeId(p.id)!==service) ||
      records.filter(r=>r.kind==='services' && nativeId(r.sourceId)===service).length!==1 ||
      !access.services.includes(service)) throw new ToolRefusal('invalid_arguments')
  if (!['vendor_inbound_integration','integration_reference',provider+'_inbound_integration'].includes(data.type))
    throw new ToolRefusal('invalid_arguments')
  const id='pd-'+await changeHash(integration)
  const marker='pd-receiver:'+id
  const source=state.intakeSources?.find(s=>s.id===id)
  const origin=state.audit.find(a=>a.id===marker && a.kind==='routing-key')
  if (source && (!origin || !origin.text.includes(' from '+reviewedFingerprint+' to ') || source.provider!==provider || source.service!==service || !source.routing) ||
      !source && origin) throw new ToolRefusal('revision_conflict')
  const binding=JSON.stringify([principal.agent.id,member.id,planId,reviewedFingerprint,integration,service,provider,sponsor.installation,sponsor.subject])
  const tuple=[planId,reviewedFingerprint,integration,service,provider]
  // Keep the original stage format. A later preparation and its encryption
  // envelope belong only to that revision, never to a previous cycle.
  const stageKey=(revision:number)=>changeHash(JSON.stringify(revision===1?tuple:[...tuple,revision]))
  const revision=source?.revision??0
  const staged=!!source && !source.active && !!await env.DB.prepare(
    'SELECT 1 FROM oc_receiver_stages WHERE source=? AND binding=?').bind(id,await stageKey(revision)).first()
  const credentialBinding=revision>1?JSON.stringify([binding,revision]):binding
  return {id,marker,binding,source,staged,stageKey,credentialBinding}
}
