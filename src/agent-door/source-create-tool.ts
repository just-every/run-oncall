import type {Bindings} from '../auth.server'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {requireNewSubjectIdentity} from '../subject-erasure-identity'
import {fenceRecord,recordEffect,type EffectFence} from './effect-authority'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,string} from './read-tools'
import {aws,name,openAddress,planAddress,provider,taken,wrongArgument} from './source-address'

const scope='endpoints:write',tool='oncall.integrations.create_source'
type Args=Record<string,unknown>
export const id={type:'string',minLength:1,maxLength:100,pattern:'^[A-Za-z0-9][A-Za-z0-9_.-]*$'} as const
export const credential={type:'object',additionalProperties:false,required:['sha256'],properties:{sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}}} as const
// One key admits events to one source, whichever kind of source holds it.
const heldKeys=['sources WHERE digest=?','oc_intake_credentials WHERE key_digest=?','oc_incumbent_credentials WHERE key_digest=?']

/** The guard that keeps one key on one source, proved now and again in the commit. */
export async function unusedKey(env:Bindings,digest:string) {
  const unused=heldKeys.map(table=>`NOT EXISTS(SELECT 1 FROM ${table})`).join(' AND ')
  if(!await env.DB.prepare('SELECT 1 WHERE '+unused).bind(digest,digest,digest).first())
    throw taken('This key is already in use; generate a new one')
  return unused
}

async function plan(env:Bindings,ctx:ToolContext,args:Args,run=false,fence?:EffectFence) {
  const access=run&&!fence?await policyExecutionAccess(env,ctx,scope):await nativeAccess(env,ctx,scope,undefined,true)
  if(fence)fenceRecord(access,ctx,fence)
  const {state}=access,source=String(args.id)
  const service=state.services.find(s=>s.id===args.service&&access.services.includes(s.id))
  if(!service)throw new ToolRefusal('not_found','No service with this ID')
  if(args.provider!==undefined)return {kind:'address' as const,access,source,service,address:await planAddress(env,ctx,access,args,service)}
  for(const field of ['aws','name'])if(args[field]!==undefined)wrongArgument(field,'invalid','left out unless you name a provider')
  if(args.credential===undefined)wrongArgument('credential','missing','the SHA-256 digest of a key you generated; or name the provider that will send, and Oncall makes the key')
  const {sha256:digest}=args.credential as {sha256:string}
  await requireNewSubjectIdentity(state,'native',source)
  // A revoked source keeps its history. Only a person may open that ID again.
  if(state.events.some(e=>e.source===source)||state.intakeSources?.some(row=>row.id===source)||await env.DB.prepare('SELECT 1 FROM sources WHERE id=?').bind(source).first())
    throw taken('This source ID is in use or was used before; choose a new ID')
  const unused=await unusedKey(env,digest)
  access.guard.sql+=' AND NOT EXISTS(SELECT 1 FROM sources WHERE id=?) AND '+unused
  access.guard.values.push(source,digest,digest,digest)
  return {kind:'events' as const,access,source,service,digest}
}

/** A sender for one service: an Events API source held as the digest of the agent's own key, or the address
 * another service posts to, which an administrator opens in the same way under Settings, Routing. */
export function sourceCreateTool(env:Bindings):ToolDefinition {
  const create=(args:Args,ctx:ToolContext,fence?:EffectFence)=>nativeCall(async()=>{
    const planned=await plan(env,ctx,args,true,fence),{access,source,service}=planned
    if(planned.kind==='address')return {result:await openAddress(env,ctx,access,planned.address)}
    const actor=nativeActor(access,ctx)
    access.state.audit.push({id:crypto.randomUUID(),at:new Date(ctx.now()).toISOString(),actor:actor.id,kind:'native-source',
      text:'Opened Events API source '+source+' for '+service.id+'. Sponsor '+access.member.id+'. Key held as a digest only.',metadata:{agent:actor.agent}})
    nativeAudit(env,ctx,'native-source',source)
    await persistNative(env,access,token=>[env.DB.prepare('INSERT INTO sources(id,digest,scopes) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)')
      .bind(source,planned.digest,JSON.stringify([service.id]),token)])
    return {result:{id:source,service:service.id,authentication:'bearer',endpoint:new URL('/api/ingress/'+source,env.AUTH_ORIGIN).href,
      event:{source,service:service.id,environment:service.environment,eventId:'new for every observation',key:'the same for every report of this problem',generation:'new each time the problem comes back',
        intent:'trigger or recover',severity:'critical, warning or info',title:'what the person must know, max 300 characters',observedAt:'ISO 8601 with a timezone',evidence:'absolute http(s) link, or omit'}}}
  })
  return {
    name:tool,title:'Open an alert source for one service',scope,readOnly:false,classes:['access','live'],clauses:['OC-042'],untrusted:true,
    description:`Create a sender that may post alert events for one service, so an error or check from any tool reaches the person on call under that service’s saved escalation. Creating a source pages nobody; an accepted critical event can. The key admits events and reads nothing.
To connect a service that already sends alerts, such as Cloudflare or Amazon CloudWatch (sns), name its provider. Oncall makes the address and its key and shows them to you once, in address, with where to paste them. A repeat with the same idempotency_key opens nothing new: it shows the address if you were never shown it, and otherwise says when you were. Never write the address in an incident, a note or a log.
For a sender you write yourself, leave provider out. Generate a random key of at least 32 characters, keep it where the sender runs and pass only its lowercase SHA-256 digest in credential; never send the key here. You get the endpoint and the event fields.
Change the key later with oncall.integrations.rotate_source or shut the source with oncall.integrations.revoke_source. An administrator sees it in Settings and can do both there.`,
    inputSchema:input({id,service:string,provider,name,aws,credential,revision:{const:0}},['id','service','revision']),
    outputSchema:{type:'object'},revisionType:'integer',revision:async()=>0,
    authority:(args,ctx)=>nativeCall(async()=>{await nativeAccess(env,ctx,scope,undefined,true);return {subject:(args.provider===undefined?'native:':'intake:')+String(args.id),widens:true}}),
    target:args=>({kind:'intake',id:String(args.id)}),
    classify:(args,ctx,completed)=>nativeCall(async()=>{
      if(completed)return [...completed]
      const {service}=await plan(env,ctx,args)
      return [{class:'access',facts:{measure:1,direction:'widens'}},{class:'live',facts:{measure:1,service:service.id}}]
    }),
    summary:(args,ctx)=>nativeCall(async()=>{
      const planned=await plan(env,ctx,args),{source,service}=planned,held=planned.kind==='address'?planned.address:null
      return {target:{id:source},items:[held
        ?'Make an address where '+held.provider+' can send alerts for '+service.name+' ('+service.id+')'+(held.sns?', from the topic '+held.sns.topic+' only':'')
        :'Accept alert events for '+service.name+' ('+service.id+') from the holder of a new key','Critical events can page the people on call for this service',
        ...(held?['Oncall shows the address to the agent once. An administrator can read it in Settings, Routing.']:[]),
        'The key reads nothing. The agent that opened it, or an administrator, can revoke it.']}
    }),
    run:create,
    // It opens a way in for one service's alerts and tells nobody. What an accepted alert does is that service's own rules.
    effectPolicy:recordEffect(tool,(args,ctx)=>nativeCall(async()=>{
      const planned=await plan(env,ctx,args),{access,source,service}=planned
      return {access,evidence:{source,service:service.id,...(planned.kind==='address'?{provider:planned.address.provider,topic:planned.address.sns?.topic??null}:{digest:planned.digest})}}
    }),create),
  }
}
