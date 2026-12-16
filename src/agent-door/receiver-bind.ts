import {runtimeBindings,type Bindings} from '../auth.server'
import type {IntakeSource} from '../intake/model'
import {uncheckedBinding} from '../move-in/check-state'
import {ToolRefusal,type ToolContext} from '../modules/agent-door/index'
import {routingRules,routingScope} from '../routing/definition'
import {requireNewSubjectIdentity} from '../subject-erasure-identity'
import {nativeActor,nativeAudit,type NativeAccess} from './native'
import {receiveCredential,type Credential} from './receiver-credential'
import {commitReceiver,restageGuard} from './receiver-result'
import type {Receiver,receiverSource} from './receiver-source'

type Inspected=Awaited<ReturnType<typeof receiverSource>>&{access:NativeAccess;request:Receiver}
export async function bindReceiver(env:Bindings,ctx:ToolContext,args:Record<string,unknown>,review:Inspected) {
  const {access,request,id,source,marker,binding,staged,stageKey}=review
  const activate=args.activate===true
  if(activate!==(args.credential!==undefined))throw new ToolRefusal('invalid_arguments')
  if(args.revision!==(source?.revision??0) || (source && activate!==staged))throw new ToolRefusal('revision_conflict')
  const {state,guard,member}=access
  const {service,provider,integration}=request
  const at=new Date(ctx.now()).toISOString()
  let receiver:IntakeSource
  if(source){
    if(activate){
      guard.sql+=' AND EXISTS(SELECT 1 FROM oc_receiver_stages WHERE source=? AND binding=?)'
      guard.values.push(id,await stageKey(source.revision))
    }else{
      const unused=await restageGuard(access,ctx,binding,source)
      if(!unused || !await env.DB.prepare('SELECT 1 WHERE '+unused.sql).bind(...unused.values).first())throw new ToolRefusal('revision_conflict')
      guard.sql+=' AND '+unused.sql
      guard.values.push(...unused.values)
    }
    receiver=source
    receiver.revision++
    receiver.active=activate
    receiver.updatedAt=at
  }else{
    await requireNewSubjectIdentity(state,'intake',id)
    const scope=routingScope(state,[service])
    const rule={id:'adopted-service',match:'all',conditions:[{field:'severity',op:'exists'}],target:{service}}
    receiver={id,provider,service,name:provider+' · '+integration,revision:1,active:activate,createdBy:member.id,updatedAt:at,
      routing:{scope,owner:member.id,versions:[{version:1,...routingRules(scope,[rule],null),publishedBy:member.id,publishedAt:at}]}}
    ;(state.intakeSources??=[]).push(receiver)
  }
  const key=activate?await receiveCredential(args.credential as Credential,runtimeBindings(env).SESSION_SECRET,
    review.credentialBinding,ctx.now(),provider==='sentry',JSON.stringify(receiver)):null
  guard.sql+=' AND NOT EXISTS('+uncheckedBinding('intakeSource')+') AND NOT EXISTS(SELECT 1 FROM sources WHERE id=?)'+
    ' AND NOT EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=? OR key_digest=?)'+
    ' AND NOT EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=? OR key_digest=?)'
  guard.values.push(id,'intake:'+id,id,key?.digest??null,id,key?.digest??null)
  const actor=nativeActor(access,ctx)
  state.audit.push({id:source?crypto.randomUUID():marker,actor:actor.id,at,kind:'routing-key',metadata:{agent:actor.agent},
    text:(activate?'Bound':'Staged')+' PagerDuty '+integration+' from '+request.reviewedFingerprint+' to '+provider+' receiver '+id+' and '+service+' rule version 1'})
  nativeAudit(env,ctx,'routing-key',id)
  const preparation=key?null:await stageKey(receiver.revision)
  await commitReceiver(env,access,ctx,binding,receiver,activate?'activate':'stage',token=>{
    const applied=' WHERE EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)'
    if(!key)return [env.DB.prepare('INSERT INTO oc_receiver_stages(source,binding) SELECT ?,?'+applied).bind(id,preparation,token)]
    return [
      env.DB.prepare('DELETE FROM oc_receiver_stages WHERE source=? AND EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)').bind(id,token),
      env.DB.prepare('INSERT INTO oc_intake_credentials(source,key_digest,key_custody) SELECT ?,?,?'+applied).bind(id,key.digest,key.sealed,token),
    ]
  })
  return receiver
}
