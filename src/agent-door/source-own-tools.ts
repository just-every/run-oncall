import type {Bindings} from '../auth.server'
import type {State} from '../family/response-operations/domain'
import {intakeSourceIdentity} from '../intake/model'
import {isReceiver} from '../intake/receiver-stage'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {fenceRecord,recordEffect,type EffectFence} from './effect-authority'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative} from './native'
import {policyExecutionAccess} from './policy-access'
import {input} from './read-tools'
import {guardAddress,heldAddress,revokeAddress,rotateAddress,wrongArgument} from './source-address'
import {credential,id,unusedKey} from './source-create-tool'

const scope='endpoints:write'
type Args=Record<string,unknown>
type Row={id:string;digest:string;scopes:string;custody:number}
const refused=(reason:string)=>new ToolRefusal('native_authority_required',reason,{reason})

/** Who opened a native source. A person who saves its key in Settings takes it over, and that key's custody is theirs. */
export function sourceOpener(state:State,row:{id:string;custody:number}) {
  const opened=row.custody?undefined:state.audit.findLast(entry=>entry.kind==='native-source'&&entry.text.startsWith('Opened Events API source '+row.id+' for '))
  return opened?{agent:opened.actor,name:opened.metadata?.agent?.agent.name??opened.actor}:null
}

async function own(env:Bindings,ctx:ToolContext,args:Args,run=false,fence?:EffectFence) {
  const access=run&&!fence?await policyExecutionAccess(env,ctx,scope):await nativeAccess(env,ctx,scope,undefined,true)
  if(fence)fenceRecord(access,ctx,fence)
  const source=String(args.id),me=nativeActor(access,ctx).id
  const [row,address]=await Promise.all([
    env.DB.prepare('SELECT id,digest,scopes,key_custody IS NOT NULL AS custody FROM sources WHERE id=?').bind(source).first<Row>(),heldAddress(env,access.state,source)])
  const events=row&&{row,opener:sourceOpener(access.state,row)}
  // People can give an Events API source and an address the same ID. The agent means the one it opened.
  const held=address&&(!events||address.opener?.id===me)?{address,opener:address.opener&&{agent:address.opener.id,name:address.opener.name},where:'Routing'}:events&&{...events,address:null,where:'Integrations'}
  if(!held)throw new ToolRefusal('not_found')
  if(held.address&&isReceiver(access.state,source))throw refused('Source '+source+' came with a reviewed PagerDuty import. Close it with oncall.integrations.revoke_receiver. An administrator changes its key in Settings → Routing.')
  if(!held.opener)throw refused('A person holds source '+source+'. An administrator rotates or revokes it in Settings → '+held.where+'.')
  if(held.opener.agent!==me)throw refused('Another agent, '+held.opener.name+', opened source '+source+'. That agent or an administrator can change it.')
  if(held.address)guardAddress(access,held.address)
  else {
    access.guard.sql+=' AND EXISTS(SELECT 1 FROM sources WHERE id=? AND digest=? AND key_custody IS NULL)'
    access.guard.values.push(source,held.row.digest)
  }
  const identity=held.address?intakeSourceIdentity(source):source
  const openAlerts=access.state.alerts.filter(alert=>alert.source===identity&&alert.state==='active').map(alert=>alert.id)
  return {access,source,address:held.address,digest:held.address?held.address.digest:held.row.digest,openAlerts,
    services:held.address?held.address.source.routing.scope:JSON.parse(held.row.scopes) as string[]}
}
function record(env:Bindings,ctx:ToolContext,held:Awaited<ReturnType<typeof own>>,kind:string,text:string) {
  const actor=nativeActor(held.access,ctx)
  held.access.state.audit.push({id:crypto.randomUUID(),at:new Date(ctx.now()).toISOString(),actor:actor.id,kind,text,metadata:{agent:actor.agent}})
  nativeAudit(env,ctx,kind,held.source)
}
/** The new key of an Events API source is the agent's own. Oncall makes the key of an address. */
function newDigest(address:boolean,args:Args) {
  const digest=(args.credential as {sha256:string}|undefined)?.sha256
  if(address&&digest!==undefined)wrongArgument('credential','invalid','left out for an address: Oncall makes its new key and shows you the address once')
  if(!address&&digest===undefined)wrongArgument('credential','missing','the SHA-256 digest of a new key you generated')
  return digest
}

/** An agent can close or re-key the sender it opened. Everyone else's sender stays theirs. */
export function sourceOwnTools(env:Bindings):ToolDefinition[] {
  const target=(args:Args)=>({kind:'intake',id:String(args.id)})
  const common={scope,readOnly:false,clauses:['OC-042'],untrusted:true,outputSchema:{type:'object'},target}
  const revoke=(args:Args,ctx:ToolContext,fence?:EffectFence)=>nativeCall(async()=>{
    const held=await own(env,ctx,args,true,fence)
    if(held.address)await revokeAddress(env,ctx,held.access,held.address)
    else {
      record(env,ctx,held,'native-source-revoked','Revoked Events API source '+held.source+'. Its alerts and incidents stay as they are.')
      await persistNative(env,held.access,token=>[env.DB.prepare('DELETE FROM sources WHERE id=? AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)').bind(held.source,token)])
    }
    return {result:{id:held.source,active:false,openAlerts:held.openAlerts}}
  })
  const rotate=(args:Args,ctx:ToolContext,fence?:EffectFence)=>nativeCall(async()=>{
    const held=await own(env,ctx,args,true,fence),digest=newDigest(!!held.address,args)
    if(held.address)return {result:await rotateAddress(env,ctx,held.access,held.address)}
    const unused=await unusedKey(env,digest!)
    held.access.guard.sql+=' AND '+unused
    held.access.guard.values.push(digest!,digest!,digest!)
    record(env,ctx,held,'native-source-rotated','Changed the key of Events API source '+held.source+'. The new key is held as a digest only.')
    await persistNative(env,held.access,token=>[env.DB.prepare('UPDATE sources SET digest=? WHERE id=? AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)').bind(digest!,held.source,token)])
    return {result:{id:held.source,services:held.services,endpoint:new URL('/api/ingress/'+held.source,env.AUTH_ORIGIN).href,effect:'The old key no longer admits events.'}}
  })
  // The sender keeps its service and its records; only the key that admits its events changes or ends.
  const effect=(name:string,run:Parameters<typeof recordEffect>[2])=>recordEffect(name,(args,ctx)=>nativeCall(async()=>{
    const {access,source,digest,services}=await own(env,ctx,args)
    return {access,evidence:{source,digest,services}}
  }),run)
  return [{...common,
    name:'oncall.integrations.revoke_source',title:'Close a source you opened',classes:['access'],
    description:'Shut an Events API source or an alert address that you opened with oncall.integrations.create_source. Use it when the sender is retired or its key may have leaked. The key stops working at once and the ID cannot be reused by an agent. Alerts and incidents it opened stay open and keep paging; the answer lists the open alerts, which no event can recover any more. A source another agent or a person opened is refused with the reason. To keep the sender and change only its key, use oncall.integrations.rotate_source.',
    widens:false,narrowing:{effect:'revoke',target:'id'},inputSchema:input({id},['id']),
    authority:(args,ctx)=>nativeCall(async()=>{await nativeAccess(env,ctx,scope,undefined,true);return {subject:'native:'+String(args.id),widens:false}}),
    classify:(args,ctx,completed)=>nativeCall(async()=>{
      if(completed){await nativeAccess(env,ctx,scope,undefined,true);return [...completed]}
      await own(env,ctx,args);return [{class:'access',facts:{measure:1,direction:'narrows'}}]
    }),
    summary:(args,ctx)=>nativeCall(async()=>{
      const {source,services,openAlerts}=await own(env,ctx,args)
      return {target:{id:source},items:['Stop accepting events from '+source+' for '+services.join(', '),openAlerts.length+' open alerts stay open']}
    }),
    run:revoke,effectPolicy:effect('oncall.integrations.revoke_source',revoke),
  },{...common,
    name:'oncall.integrations.rotate_source',title:'Change the key of a source you opened',classes:['access'],
    description:'Replace the key of a source that you opened with oncall.integrations.create_source. Use it on a schedule, when the key may have leaked, or when the answer that showed you an address was lost. For an Events API source, generate a new random key of at least 32 characters, keep it where the sender runs and pass only its lowercase SHA-256 digest in credential. For an alert address leave credential out: Oncall makes the new key and shows you the new address once. The old key stops working at once, so update the sender straight away. The service, open alerts and incidents do not change. A source another agent or a person opened is refused with the reason.',
    inputSchema:input({id,credential},['id']),
    authority:(args,ctx)=>nativeCall(async()=>{await nativeAccess(env,ctx,scope,undefined,true);return {subject:'native:'+String(args.id),widens:true}}),
    classify:(args,ctx,completed)=>nativeCall(async()=>{
      if(completed)return [...completed]
      const {address}=await own(env,ctx,args),digest=newDigest(!!address,args)
      if(digest!==undefined)await unusedKey(env,digest)
      return [{class:'access',facts:{measure:1,direction:'widens'}}]
    }),
    summary:(args,ctx)=>nativeCall(async()=>{
      const {source,services}=await own(env,ctx,args)
      return {target:{id:source},items:['Accept events from '+source+' for '+services.join(', ')+' only with a new key','The old key stops working at once']}
    }),
    run:rotate,effectPolicy:effect('oncall.integrations.rotate_source',rotate),
  }]
}
