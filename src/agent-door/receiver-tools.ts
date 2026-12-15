import { runtimeBindings, type Bindings } from '../auth.server'
import type { IntakeSource } from '../intake/model'
import { uncheckedBinding } from '../move-in/check-state'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { routingRules, routingScope } from '../routing/definition'
import { requireNewSubjectIdentity } from '../subject-erasure-identity'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative } from './native'
import { policyExecutionAccess } from './policy-access'
import { input, standard, string } from './read-tools'
import { prepareReceiver, receiveCredential, type Credential } from './receiver-credential'
import { receiverSource, type Receiver } from './receiver-source'

const read='integrations:read', write='endpoints:write'
const proof={type:'string',pattern:'^[a-f0-9]{64}$'} as const
const fields={planId:string,reviewedFingerprint:proof,integration:{type:'string' as const,pattern:'^[A-Za-z0-9_-]{1,80}$'},
  service:string,provider:{enum:['pingdom','cloudflare','sentry']}}
const create={...fields,revision:{type:'integer' as const,minimum:0,maximum:0},activate:{enum:[true]},
  credential:{anyOf:[input({sha256:proof},['sha256']),input({
    envelope:{type:'string',maxLength:6000},ciphertext:{type:'string',maxLength:512},
  },['envelope','ciphertext'])]}}
type Args=Record<string,unknown>
const view=(source:IntakeSource,origin:string,integration:string)=>({
  integration,id:source.id,service:source.service,provider:source.provider,active:source.active,revision:source.revision,
  route:source.routing!.versions.at(-1),endpoint:new URL('/api/monitoring/'+source.id,origin).href,
})

export function receiverTools(env:Bindings):ToolDefinition[] {
  async function inspect(args:Args,ctx:ToolContext,scope:string,execute=false) {
    if (!ctx.scopes.includes('imports:write')) throw new ToolRefusal('insufficient_scope')
    const access=execute?await policyExecutionAccess(env,ctx,scope):await nativeAccess(env,ctx,scope,undefined,true)
    const request=args as Receiver
    const resolved=await nativeCall(()=>receiverSource(env,access,request))
    return {access,request,...resolved}
  }
  const base={clauses:['OC-038','OC-053'],untrusted:true,outputSchema:{type:'object' as const}}
  return [{
    ...base,name:'oncall.integrations.review_receiver',scope:read,readOnly:true,classes:['standard'],
    title:'Review a saved PagerDuty source and its Oncall route',
    description:'Requires imports:write. Confirm a reviewed integration ID, provider and native service ID. Read its receiver and current routing rule or prepare a time-limited public key to encrypt a new credential locally.',
    inputSchema:input(fields,Object.keys(fields)),
    classify:async(args,ctx)=>{await inspect(args,ctx,read);return standard},
    run:async(args,ctx)=>{
      const {source,binding,request}=await inspect(args,ctx,read,true)
      if (source) return {result:view(source,env.AUTH_ORIGIN,request.integration)}
      return {result:{integration:request.integration,service:request.service,provider:request.provider,revision:0,active:false,
        preparation:await prepareReceiver(runtimeBindings(env).SESSION_SECRET,binding,ctx.now())}}
    },
  },{
    ...base,name:'oncall.integrations.bind_receiver',scope:write,readOnly:false,classes:['access','live'],
    title:'Bind a reviewed integration to an adopted service',
    description:'Requires imports:write. Explicitly activate one new authenticated receiver and its single-service routing rule. Use revision 0 and the encrypted credential from local preparation. Pingdom and Cloudflare also support a SHA-256 digest. Never supply plaintext. Does not change the provider or enable paging.',
    inputSchema:input(create,Object.keys(create)),revisionType:'integer',
    authority:async(args,ctx)=>({subject:(await inspect(args,ctx,write)).id,widens:true}),
    target:async(args,ctx)=>({kind:'intake',id:(await inspect(args,ctx,write)).id}),
    revision:async(args,ctx)=>(await inspect(args,ctx,write)).source?.revision??0,
    classify:async(args,ctx)=>{
      const {request}=await inspect(args,ctx,write)
      return [{class:'access',facts:{measure:1,direction:'widens'}},{class:'live',facts:{measure:1,service:request.service}}]
    },
    summary:async(args,ctx)=>{
      const {id,request}=await inspect(args,ctx,write)
      return {target:{id},items:['Activate '+request.provider+' receiver for PagerDuty '+request.integration,
        'Route authenticated alerts only to '+request.service,'Provider changes and paging are separate.']}
    },
    run:(args,ctx)=>nativeCall(async()=>{
      const {access,request,id,source,marker,binding}=await inspect(args,ctx,write,true)
      if (source || args.revision!==0 || args.activate!==true) throw new ToolRefusal('revision_conflict')
      const {state,guard,member}=access
      await requireNewSubjectIdentity(state,'intake',id)
      const {service,provider,integration}=request
      const scope=routingScope(state,[service])
      const rule={id:'adopted-service',match:'all',conditions:[{field:'severity',op:'exists'}],target:{service}}
      const at=new Date(ctx.now()).toISOString()
      const receiver:IntakeSource={id,provider,service,name:provider+' · '+integration,revision:1,active:true,createdBy:member.id,updatedAt:at,
        routing:{scope,owner:member.id,versions:[{version:1,...routingRules(scope,[rule],null),publishedBy:member.id,publishedAt:at}]}}
      const {digest,sealed}=await receiveCredential(args.credential as Credential,runtimeBindings(env).SESSION_SECRET,
        binding,ctx.now(),provider==='sentry',JSON.stringify(receiver))
      guard.sql+=' AND NOT EXISTS('+uncheckedBinding('intakeSource')+') AND NOT EXISTS(SELECT 1 FROM sources WHERE id=?)'+
        ' AND NOT EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=? OR key_digest=?)'+
        ' AND NOT EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=? OR key_digest=?)'
      guard.values.push(id,'intake:'+id,id,digest,id,digest)
      ;(state.intakeSources??=[]).push(receiver)
      const actor=nativeActor(access,ctx)
      state.audit.push({id:marker,actor:actor.id,at,kind:'routing-key',metadata:{agent:actor.agent},
        text:'Bound PagerDuty '+integration+' from '+request.reviewedFingerprint+' to '+provider+' receiver '+id+' and '+service+' rule version 1'})
      nativeAudit(env,ctx,'routing-key',id)
      await persistNative(env,access,token=>[env.DB.prepare('INSERT INTO oc_intake_credentials(source,key_digest,key_custody) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)').bind(id,digest,sealed,token)])
      return {result:view(receiver,env.AUTH_ORIGIN,integration)}
    }),
  }]
}
