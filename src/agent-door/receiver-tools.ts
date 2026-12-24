import {bindReceiver} from './receiver-bind'
import {restageGuard,resultFor,type Lookup} from './receiver-result'
import {receiverAccess} from './receiver-revoke'
import { runtimeBindings, type Bindings } from '../auth.server'
import type { IntakeSource } from '../intake/model'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { nativeAccess, nativeCall } from './native'
import { policyExecutionAccess } from './policy-access'
import { input, standard, string } from './read-tools'
import { prepareReceiver } from './receiver-credential'
import { receiverSource, type Receiver } from './receiver-source'

const read='integrations:read', write='endpoints:write'
const proof={type:'string',pattern:'^[a-f0-9]{64}$'} as const
const fields={planId:string,reviewedFingerprint:proof,integration:{type:'string' as const,pattern:'^[A-Za-z0-9_-]{1,80}$'},
  service:string,provider:{enum:['pingdom','cloudflare','sentry']}}
const create={...fields,revision:{type:'integer' as const,minimum:0,maximum:Number.MAX_SAFE_INTEGER-1},activate:{type:'boolean'},
  credential:{anyOf:[input({sha256:proof},['sha256']),input({
    envelope:{type:'string',maxLength:6000},ciphertext:{type:'string',maxLength:512},
  },['envelope','ciphertext'])]}}
type Args=Record<string,unknown>
const view=(source:IntakeSource,origin:string,r:Receiver,staged=false)=>({
  integration:r.integration,id:source.id,service:source.service,provider:source.provider,active:source.active,revision:source.revision,
  route:source.routing!.versions.at(-1),endpoint:new URL('/api/monitoring/'+source.id,origin).href,staged,
  ...source.active||staged?{revoke:{id:source.id,plan_id:r.planId,fingerprint_id:r.reviewedFingerprint,
    integration_id:r.integration,provider_id:r.provider,service_id:r.service,revision_id:String(source.revision)}}:{},
})

export function receiverTools(env:Bindings):ToolDefinition[] {
  async function inspect(args:Args,ctx:ToolContext,scope:string,execute=false) {
    if (!ctx.scopes.includes('imports:write')) throw new ToolRefusal('insufficient_scope')
    const access=execute?await policyExecutionAccess(env,ctx,scope):await nativeAccess(env,ctx,scope,undefined,true)
    const request=args as Receiver
    const resolved=await nativeCall(()=>receiverSource(env,access,request,args))
    return {access,request,...resolved}
  }
  const base={clauses:['OC-038','OC-053'],untrusted:true,outputSchema:{type:'object' as const}}
  return [...receiverAccess(env),{
    ...base,name:'oncall.integrations.review_receiver',scope:read,readOnly:true,classes:['standard'],
    title:'Review a saved PagerDuty source and its Oncall route',
    description:'Requires imports:write. Confirm a reviewed integration ID, provider and native service ID. Review the route and revision. Only canRestage true permits a new preparation after cancellation. For an uncertain result, include lookup with original key and action. This read discloses no credential and never retries.',
    inputSchema:input({...fields,lookup:input({key:string,action:{enum:['activate','stage','revoke']}},['key','action'])},Object.keys(fields)),
    classify:async(args,ctx)=>{await inspect(args,ctx,read);return standard},
    run:async(args,ctx)=>{
      const {access,source,binding,request,staged,credentialBinding}=await inspect(args,ctx,read,true)
      const unused=source && !staged && await restageGuard(access,ctx,binding,source)
      const canRestage=unused && await env.DB.prepare('SELECT 1 WHERE '+unused.sql).bind(...unused.values).first()
      const current=source?{...view(source,env.AUTH_ORIGIN,request,staged),...canRestage?{canRestage:true}:{}}:{integration:request.integration,
        service:request.service,provider:request.provider,revision:0,active:false,staged:false}
      const result=args.lookup?{current,outcome:await resultFor(env,ctx,binding,args.lookup as Lookup)}:
        source && !staged?current:{...current,preparation:await prepareReceiver(runtimeBindings(env).SESSION_SECRET,credentialBinding,ctx.now())}
      if(!await env.DB.prepare('SELECT 1 WHERE '+access.guard.sql).bind(...access.guard.values).first())
        throw new ToolRefusal('revision_conflict')
      return {result}
    },
  },{
    ...base,name:'oncall.integrations.bind_receiver',scope:write,readOnly:false,classes:['access','live'],
    title:'Accept alerts from a monitor that PagerDuty listens to',
    description:'Requires imports:write. Use activate false without a credential at revision 0 or, after cancellation, at the current revision only when review returns canRestage true. Use a fresh key. Use activate true with a credential on a new or staged route at the reviewed revision. Pingdom and Cloudflare also support a SHA-256 digest. Never supply plaintext. Leaves the provider unchanged. Once active, incoming alerts can page through existing notification rules.',
    inputSchema:input(create,[...Object.keys(fields),'revision','activate']),revisionType:'integer',
    authority:async(args,ctx)=>({subject:(await inspect(args,ctx,write)).id,widens:true}),
    target:async(args,ctx)=>({kind:'intake',id:(await inspect(args,ctx,write)).id}),
    revision:async(args,ctx)=>(await inspect(args,ctx,write)).source?.revision??0,
    classify:async(args,ctx)=>{
      const {request}=await inspect(args,ctx,write)
      return [{class:'access',facts:{measure:1,direction:'widens'}},{class:'live',facts:{measure:1,service:request.service}}]
    },
    summary:async(args,ctx)=>{
      const {id,request,witness,source,name,access,binding,staged}=await inspect(args,ctx,write)
      if(args.revision!==(source?.revision??0)) throw new ToolRefusal('revision_conflict')
      // The commit refuses these too. Say so before an owner is asked to approve one.
      if(source&&!(staged&&args.activate)){
        const unused=!source.active&&!staged&&await restageGuard(access,ctx,binding,source)
        const canRestage=unused&&await env.DB.prepare('SELECT 1 WHERE '+unused.sql).bind(...unused.values).first()
        const reason=staged?'This receiver is already prepared. Activate it with a credential':source.active?'This receiver already accepts alerts'
          :!canRestage?'This receiver was closed and cannot be opened again. An administrator can add a new one in Settings → Integrations'
          :args.activate?'This receiver was cancelled. Prepare it again first: activate false, no credential, at this revision':''
        if(reason)throw new ToolRefusal('revision_conflict',reason,{reason})
      }
      const service=access.state.services.find(s=>s.id===request.service)!.name
      const sender=request.provider[0].toUpperCase()+request.provider.slice(1)+(name?' “'+name+'”':'')+' (PagerDuty integration '+request.integration+')'
      return {target:{id},items:[(args.activate?'Accept alerts from ':'Prepare, without accepting alerts yet, ')+sender+(args.revision?' · revision '+args.revision:''),
        'Its alerts go to '+service+' ('+request.service+') in Oncall and nowhere else',
        args.activate?'Nothing arrives until somebody points '+request.provider+' at Oncall. PagerDuty keeps what it has.':'Nothing can arrive yet. PagerDuty keeps what it has.',
        'Import review '+witness]}
    },
    run:(args,ctx)=>nativeCall(async()=>{
      const review=await inspect(args,ctx,write,true)
      const receiver=await bindReceiver(env,ctx,args,review)
      return {result:view(receiver,env.AUTH_ORIGIN,review.request,!receiver.active)}
    }),
  }]
}
