import type {Bindings} from '../auth.server'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {requireNewSubjectIdentity} from '../subject-erasure-identity'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,string} from './read-tools'

const scope='endpoints:write'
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
const taken=(reason:string)=>new ToolRefusal('revision_conflict',reason,{reason})

async function plan(env:Bindings,ctx:ToolContext,args:Record<string,unknown>,run=false) {
  const access=run?await policyExecutionAccess(env,ctx,scope):await nativeAccess(env,ctx,scope,undefined,true)
  const {state}=access,source=String(args.id),digest=(args.credential as {sha256:string}).sha256
  const service=state.services.find(s=>s.id===args.service)
  if(!service)throw new ToolRefusal('not_found','No service with this ID')
  await requireNewSubjectIdentity(state,'native',source)
  // A revoked source keeps its history. Only a person may open that ID again.
  if(state.events.some(e=>e.source===source)||await env.DB.prepare('SELECT 1 FROM sources WHERE id=?').bind(source).first())
    throw taken('This source ID is in use or was used before; choose a new ID')
  const unused=await unusedKey(env,digest)
  access.guard.sql+=' AND NOT EXISTS(SELECT 1 FROM sources WHERE id=?) AND '+unused
  access.guard.values.push(source,digest,digest,digest)
  return {access,source,digest,service}
}

/** The sender's half of POST /api/sources: a bearer key for one service, given only as its digest. */
export function sourceCreateTool(env:Bindings):ToolDefinition {
  return {
    name:'oncall.integrations.create_source',title:'Open an Events API source for one service',scope,readOnly:false,classes:['access','live'],clauses:['OC-042'],untrusted:true,
    description:'Create a sender that may post alert events for one service, so an error or check from any tool reaches the person on call under that service’s saved escalation. Generate a random key of at least 32 characters yourself, keep it where the sender runs and pass only its lowercase SHA-256 digest; never send the key here. The key admits events and reads nothing. Creating a source pages nobody; an accepted critical event can. Returns the endpoint and the event fields. Change its key later with oncall.integrations.rotate_source or shut it with oncall.integrations.revoke_source; an administrator can do both in Settings → Integrations.',
    inputSchema:input({id,service:string,credential,revision:{const:0}},['id','service','credential','revision']),
    outputSchema:{type:'object'},revisionType:'integer',revision:async()=>0,
    authority:(args,ctx)=>nativeCall(async()=>{await nativeAccess(env,ctx,scope,undefined,true);return {subject:'native:'+String(args.id),widens:true}}),
    target:args=>({kind:'intake',id:String(args.id)}),
    classify:(args,ctx,completed)=>nativeCall(async()=>{
      if(completed)return [...completed]
      const {service}=await plan(env,ctx,args)
      return [{class:'access',facts:{measure:1,direction:'widens'}},{class:'live',facts:{measure:1,service:service.id}}]
    }),
    summary:(args,ctx)=>nativeCall(async()=>{
      const {source,service}=await plan(env,ctx,args)
      return {target:{id:source},items:['Accept alert events for '+service.name+' ('+service.id+') from the holder of a new key','Critical events can page the people on call for this service','The key reads nothing. The agent that opened it, or an administrator, can revoke it.']}
    }),
    run:(args,ctx)=>nativeCall(async()=>{
      const {access,source,digest,service}=await plan(env,ctx,args,true),actor=nativeActor(access,ctx)
      access.state.audit.push({id:crypto.randomUUID(),at:new Date(ctx.now()).toISOString(),actor:actor.id,kind:'native-source',
        text:'Opened Events API source '+source+' for '+service.id+'. Sponsor '+access.member.id+'. Key held as a digest only.',metadata:{agent:actor.agent}})
      nativeAudit(env,ctx,'native-source',source)
      await persistNative(env,access,token=>[env.DB.prepare('INSERT INTO sources(id,digest,scopes) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)')
        .bind(source,digest,JSON.stringify([service.id]),token)])
      return {result:{id:source,service:service.id,authentication:'bearer',endpoint:new URL('/api/ingress/'+source,env.AUTH_ORIGIN).href,
        event:{source,service:service.id,environment:service.environment,eventId:'new for every observation',key:'the same for every report of this problem',generation:'new each time the problem comes back',
          intent:'trigger or recover',severity:'critical, warning or info',title:'what the person must know, max 300 characters',observedAt:'ISO 8601 with a timezone',evidence:'absolute http(s) link, or omit'}}}
    }),
  }
}
