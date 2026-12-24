import {runtimeBindings,type Bindings} from '../auth.server'
import {auditIdentity,auditKind} from '../audit-store'
import {openCredential,sourceCustody} from '../changes/credentials'
import {senderAddress,type AddressProvider} from '../intake/address'
import {agentOpener,keyFingerprint,shownAt,shownText} from '../routing/key-opener'
import {loadWorkspace,workspaceWrite} from '../workspace-store'
import {isMonitorAddress,showMonitorAddress} from './monitor-address'

const tools=['oncall.integrations.create_source','oncall.integrations.rotate_source'],monitorTool='oncall.automation.read'
type Unshown={id:string;key:string;address:null;next:string}
type Caller={agent:{id:string};sponsor:{id:string};consent:string|null}
const replace='For a new address call oncall.integrations.rotate_source with a new idempotency_key; the old one then stops working. An administrator can also read it with Show key in Settings → Routing.'

/** Whether the company still lets this agent work, in the transaction that records the showing. */
function allowed(caller:Caller) {
  return {sql:`EXISTS(SELECT 1 FROM oc_members WHERE id=? AND json_extract(data,'$.active')=1 AND json_extract(data,'$.role')='admin')
    AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)
    AND NOT EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND revoked=1)
    AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0 AND (envelope IS NULL OR json_extract(envelope,'$.paused')=0
      AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
      AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?)))`,
    values:[caller.sponsor.id,caller.agent.id,caller.agent.id,caller.consent]}
}

async function callerOf(env:Bindings,decision:string) {
  const row=await env.DB.prepare('SELECT row FROM agent_door_audit WHERE id=?').bind(decision).first<{row:string}>()
  return row?JSON.parse(row.row) as Caller:null
}

/** Record that the address is being shown, then open its key. Only the first answer that commits this carries the address. */
async function show(env:Bindings,saved:Unshown,caller:Caller) {
  const guard=allowed(caller)
  // Another change to the workspace only means reading it again. Unshown is a true answer when it stays busy.
  for(let attempt=0;attempt<5;attempt++) {
    const state=await loadWorkspace(env.DB),source=state.intakeSources?.find(item=>item.id===saved.id&&item.active)
    const held=source&&await env.DB.prepare('SELECT key_digest AS digest,key_custody AS custody FROM oc_intake_credentials WHERE source=?').bind(saved.id).first<{digest:string;custody:string}>()
    if(!held||keyFingerprint(held.digest)!==saved.key)return {...saved,next:source?'This address has another key since then, so this one no longer works. '+replace:'This address was closed and takes no more alerts. Make another with a new id.'}
    const opener=agentOpener(state,saved.id,held.digest)
    if(opener?.agent.agent.id!==caller.agent.id)return saved
    const shown=shownAt(state,saved.id,saved.key)
    if(shown)return {...saved,shown_at:shown,next:'You were shown this address once, at '+shown+'. It works, and Oncall does not show it to you again. '+replace}
    const key=await openCredential(held.custody,runtimeBindings(env).SESSION_SECRET,sourceCustody),at=new Date().toISOString()
    state.audit.push({id:crypto.randomUUID(),at,actor:caller.agent.id,kind:'routing-key',text:shownText(saved.id,source!.revision,saved.key),metadata:{agent:opener.agent}})
    auditKind(env.DB,'source.key-reveal')
    auditIdentity(env.DB,{actor:{kind:'agent',id:caller.agent.id},subject:{kind:'source',id:'intake:'+saved.id},source:{kind:'member',id:caller.sponsor.id}})
    const [write]=await env.DB.batch(workspaceWrite(env.DB,state,state.revision,{
      sql:guard.sql+' AND EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=? AND key_digest=?)',values:[...guard.values,saved.id,held.digest]}))
    if(write.meta.changes===1)return {...saved,shown_at:at,address:senderAddress(source!.provider as AddressProvider,saved.id,key,new URL(env.AUTH_ORIGIN).origin),
      next:'Keep the address private and put it where paste says, now: Oncall does not show it to you again. If this answer is lost, a repeat says so and '+replace[0].toLowerCase()+replace.slice(1)}
  }
  return saved
}

/** The door keeps every answer so that a repeat runs nothing twice. The key must not be in what it keeps, so an address
 * joins the finished answer here, on its way out: one for alerts for the agent that made it, the one for a monitor for
 * every agent that may read it. */
export async function revealAddress(env:Bindings,request:Pick<Request,'json'>,response:Response):Promise<Response> {
  const call=await request.json<{method?:string;params?:{name?:string}}>().catch(()=>null),name=call?.params?.name??''
  if(call?.method!=='tools/call'||name!==monitorTool&&!tools.includes(name))return response
  const answer=await response.clone().json<any>(),result=answer.result,saved=result?.structuredContent
  if(result?.isError!==false||!saved)return response
  const monitor=name===monitorTool&&isMonitorAddress(saved.data)
  if(!monitor&&(name===monitorTool||saved.address!==null||typeof saved.key!=='string'))return response
  const caller=await callerOf(env,result._meta['com.runeditrun/decision'].id)
  if(!caller)return response
  const value=monitor?{...saved,data:await showMonitorAddress(env,saved.data,allowed(caller))}:await show(env,saved,caller)
  result.structuredContent=value
  result.content[0].text=JSON.stringify(value)
  const headers=new Headers(response.headers)
  headers.delete('content-length')
  headers.set('Cache-Control','private, no-store')
  return new Response(JSON.stringify(answer),{status:response.status,headers})
}
