import type { Bindings } from '../auth.server'
import { changeHash } from '../changes/credentials'
import { receiverHistory } from './receiver-history'
import { nativeId } from '../move-in/pagerduty-coverage'
import { integrationService } from '../move-in/pagerduty-saved-account'
import { ToolRefusal } from '../modules/agent-door/index'
import type { NativeAccess } from './native'
import { receiverSponsor } from './receiver-sponsor'

export type Receiver = {
  planId:string; reviewedFingerprint:string; integration:string; service:string
  provider:'cloudflare'|'pingdom'|'sentry'
}

// The tool pipeline retains the same argument object from admission to
// execution. A resumed approval has fresh arguments and checks its saved
// summary digest before execution. Neither binding travels with a stage.
const decisions=new WeakMap<object,string>()

// A name, URL or position in the export is never a join key. The operator
// explicitly identifies the provider for generic vendor-hosted integrations.
export async function receiverSource(env:Bindings, access:NativeAccess, request:Receiver, args:object) {
  const {member,state,principal}=access
  const {planId,reviewedFingerprint,integration,service,provider}=request
  const sponsor=await receiverSponsor(env,access)
  const {snapshot:saved,history}=await receiverHistory(env,access,request)
  const records=saved.plan.source.records
  const rows=records.filter(r=>r.kind==='integrations' && r.sourceId===integration)
  if (rows.length!==1) throw new ToolRefusal('not_found')
  const data=rows[0].payload as Record<string,any>
  const parent=integrationService(rows[0],records)
  if (!parent || nativeId(parent)!==service ||
      state.services.filter(s=>s.id===service).length!==1 || !access.services.includes(service)) throw new ToolRefusal('invalid_arguments')
  if (!['vendor_inbound_integration','integration_reference',provider+'_inbound_integration'].includes(data.type))
    throw new ToolRefusal('invalid_arguments')
  const id='pd-'+await changeHash(integration)
  const marker='pd-receiver:'+id
  const source=state.intakeSources?.find(s=>s.id===id)
  const origin=state.audit.find(a=>a.id===marker && a.kind==='routing-key')
  if (source && (!origin || !origin.text.includes(' from '+reviewedFingerprint+' to ') || source.provider!==provider || source.service!==service || !source.routing) ||
      !source && origin) throw new ToolRefusal('revision_conflict')
  const binding=JSON.stringify([principal.agent.id,member.id,planId,reviewedFingerprint,integration,service,provider,sponsor.installation,sponsor.subject])
  const witness=await changeHash(JSON.stringify([binding,history,principal.clientId,principal.consent]))
  if(decisions.has(args) && decisions.get(args)!==witness) throw new ToolRefusal('revision_conflict')
  decisions.set(args,witness)
  const tuple=[planId,reviewedFingerprint,integration,service,provider]
  // Keep the original stage format. A later preparation and its encryption
  // envelope belong only to that revision, never to a previous cycle.
  const stageKey=(revision:number)=>changeHash(JSON.stringify(revision===1?tuple:[...tuple,revision]))
  const revision=source?.revision??0
  const staged=!!source && !source.active && !!await env.DB.prepare(
    'SELECT 1 FROM oc_receiver_stages WHERE source=? AND binding=?').bind(id,await stageKey(revision)).first()
  const credentialBinding=revision>1?JSON.stringify([binding,revision]):binding
  const name=[data.name,data.summary].find(value=>typeof value==='string' && value.trim())?.slice(0,200)
  return {id,name,marker,binding,witness,source,staged,stageKey,credentialBinding}
}
