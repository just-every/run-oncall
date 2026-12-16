import type {Bindings} from '../auth.server'
import {retireKeys} from '../intake/revoke'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {nativeAccess,nativeActor,nativeAudit,nativeCall} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,standard,string} from './read-tools'
import {commitReceiver,resultFor} from './receiver-result'
import {receiverSource,type Receiver} from './receiver-source'

type Args=Record<string,unknown>
const scope='endpoints:write'
const fields={id:string,plan_id:string,fingerprint_id:string,integration_id:string,service_id:string,
  provider_id:{...string,enum:['pingdom','cloudflare','sentry']},revision_id:{...string,pattern:'^[1-9][0-9]*$'}}

export function receiverAccess(env:Bindings):ToolDefinition[] {
  async function current(args:Args,ctx:ToolContext,execute=false,mode:'read'|'revoke'|'replay'='revoke') {
    const permission=mode==='read'?'integrations:read':scope
    if(!ctx.scopes.includes('imports:write'))throw new ToolRefusal('insufficient_scope')
    const access=execute?await policyExecutionAccess(env,ctx,permission):await nativeAccess(env,ctx,permission,undefined,true)
    const request={planId:args.plan_id,reviewedFingerprint:args.fingerprint_id,integration:args.integration_id,
      service:args.service_id,provider:args.provider_id} as Receiver
    const {id,binding,source,staged,witness}=await nativeCall(()=>receiverSource(env,access,request,args))
    if(!source || id!==args.id || mode==='revoke' && ((!source.active && !staged) || String(source.revision)!==args.revision_id))
      throw new ToolRefusal('revision_conflict')
    if(mode==='replay'){
      // A completed revoke consumed the reviewed revision. Require its own
      // committed result under the current sponsor, installation and consent.
      if(source.active || staged || String(source.revision-1)!==args.revision_id || !ctx.idempotencyKey ||
        (await resultFor(env,ctx,binding,{key:ctx.idempotencyKey,action:'revoke'})).status!=='confirmed')
        throw new ToolRefusal('revision_conflict')
    }
    return {access,id,binding,source,witness}
  }
  return [{
    name:'oncall.integrations.read_receiver_access',scope:'integrations:read',readOnly:true,classes:['standard'],
    clauses:['OC-038','OC-053'],untrusted:true,inputSchema:input(fields,Object.keys(fields)),outputSchema:{type:'object'},
    title:'Read current access for a receiver target',
    description:'Requires imports:write. Read the current revision and active grant for the revoke target, including after retirement.',
    classify:async(args,ctx)=>{await current(args,ctx,false,'read');return standard},
    run:async(args,ctx)=>{
      const {id,source,access}=await current(args,ctx,true,'read')
      const credentials=await env.DB.prepare(`SELECT
        EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=?) OR
        EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=?) AS present WHERE `+access.guard.sql)
        .bind(id,id,...access.guard.values).first<{present:number}>()
      if(!credentials)throw new ToolRefusal('revision_conflict')
      return {result:{id,revision:source.revision,effectiveGrants:source.active && credentials.present?[id]:[]}}
    },
  },{
    name:'oncall.integrations.revoke_receiver',scope,readOnly:false,classes:['access'],clauses:['OC-038','OC-053'],untrusted:true,
    title:'Revoke one reviewed inbound receiver',
    description:'Requires imports:write. Use the revoke target from a current receiver review. Retire both key types or cancel an inert stage. Routing history stays intact. Earlier work is unaffected.',
    widens:false,narrowing:{effect:'revoke',target:Object.keys(fields)},
    inputSchema:input(fields,Object.keys(fields)),outputSchema:{type:'object'},
    target:async(args,ctx)=>({kind:'intake',id:(await current(args,ctx)).id}),
    revision:async(args,ctx)=>(await current(args,ctx)).source.revision,
    classify:async(args,ctx,completed)=>{
      await current(args,ctx,false,completed?'replay':'revoke')
      return completed?[...completed]:[{class:'access',facts:{measure:1,direction:'narrows'}}]
    },
    authority:async(args,ctx)=>({subject:(await current(args,ctx)).id,widens:false}),
    summary:async(args,ctx)=>{
      const {source,witness}=await current(args,ctx)
      return {target:{id:source.id},items:['Retire '+source.provider+' receiver for '+source.service,'Revision '+source.revision,'Import review '+witness]}
    },
    run:(args,ctx)=>nativeCall(async()=>{
      const {access,id,binding,source}=await current(args,ctx,true)
      const actor=nativeActor(access,ctx)
      source.active=false
      source.revision++
      source.updatedAt=new Date(ctx.now()).toISOString()
      access.state.audit.push({id:crypto.randomUUID(),at:source.updatedAt,actor:actor.id,kind:'intake-source-revoked',
        metadata:{agent:actor.agent},text:'Revoked integration '+id+' at revision '+source.revision})
      nativeAudit(env,ctx,'intake-source-revoked',id)
      await commitReceiver(env,access,ctx,binding,source,'revoke',token=>retireKeys(env.DB,id,token))
      return {result:{id,revision:source.revision,active:false}}
    }),
  }]
}
