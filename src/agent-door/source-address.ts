import type {Bindings} from '../auth.server'
import type {State} from '../family/response-operations/domain'
import {addressProviders,type AddressProvider} from '../intake/address'
import {intakeSourceIdentity,type IntakeSource} from '../intake/model'
import {retireKeys} from '../intake/revoke'
import {snsConfiguration} from '../intake/sns-config'
import {uncheckedBinding} from '../move-in/check-state'
import {ToolRefusal,type ToolContext} from '../modules/agent-door/index'
import {routingScope} from '../routing/definition'
import {agentOpener,keyFingerprint,openedText} from '../routing/key-opener'
import {awaitingConfirmation,newRouting,routedKeyCustody,storeRoutedKey} from '../routing/routed-key'
import {requireNewSubjectIdentity} from '../subject-erasure-identity'
import {nativeActor,nativeAudit,persistNative,type NativeAccess} from './native'

type Args=Record<string,unknown>
type RoutedSource=IntakeSource&{provider:AddressProvider;routing:NonNullable<IntakeSource['routing']>}
export const provider={enum:[...addressProviders],description:'The service that will send. Oncall then makes the address and its key. Leave out for a sender you write yourself.'}
export const aws={type:'object' as const,additionalProperties:false,required:['account','region','topic'],description:'Only with provider sns: the one SNS topic this address accepts.',
  properties:{account:{type:'string' as const,pattern:'^[0-9]{12}$'},region:{type:'string' as const,minLength:1,maxLength:30},topic:{type:'string' as const,minLength:1,maxLength:256,description:'The topic ARN.'}}}
export const name={type:'string',minLength:1,maxLength:200,description:'Only with provider: what Settings, Routing calls this address.'} as const

/** One argument that depends on another, said the way the door says a schema problem. */
export function wrongArgument(field:string,reason:'missing'|'invalid',expected:string):never {
  const problem={field,reason,expected}
  throw new ToolRefusal('invalid_arguments',`${field} ${reason==='missing'?'is missing; it ':''}must be ${expected}.`,{field,reason,problems:[problem]})
}
export const taken=(reason:string)=>new ToolRefusal('revision_conflict',reason,{reason})
const newKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('')

/** What the call saves about an address it made. The key is never in it: the door keeps every answer to give it again. */
const unshown=(source:RoutedSource,digest:string)=>({id:source.id,name:source.name,provider:source.provider,service:source.service,
  key:keyFingerprint(digest),address:null,next:'The address is ready and has not been shown yet. Repeat this same call with the same idempotency_key to see it once.'})
const push=(state:State,access:NativeAccess,ctx:ToolContext,kind:string,text:string)=>{
  const actor=nativeActor(access,ctx)
  state.audit.push({id:crypto.randomUUID(),at:new Date(ctx.now()).toISOString(),actor:actor.id,kind,text,metadata:{agent:actor.agent}})
}

/** The address an agent asks for, checked against the same rules as Add routed key in Settings. */
export async function planAddress(env:Bindings,ctx:ToolContext,access:NativeAccess,args:Args,service:{id:string;name:string}) {
  const {state,member}=access,id=String(args.id),kind=args.provider as AddressProvider
  if(args.credential!==undefined)wrongArgument('credential','invalid','left out with provider: Oncall makes the key and shows you the address once')
  if(!/^[A-Za-z0-9_-]{1,80}$/.test(id))wrongArgument('id','invalid','at most 80 letters, numbers, hyphens or underscores for an address')
  if(kind==='sns'&&args.aws===undefined)wrongArgument('aws','missing','the AWS account, region and topic ARN this address accepts')
  if(kind!=='sns'&&args.aws!==undefined)wrongArgument('aws','invalid','left out: only provider sns takes it')
  await requireNewSubjectIdentity(state,'intake',id)
  if(state.intakeSources?.some(row=>row.id===id)||state.events.some(row=>row.source===id)||await env.DB.prepare('SELECT 1 FROM sources WHERE id IN (?,?)').bind(id,intakeSourceIdentity(id)).first())
    throw taken('This source ID is in use or was used before; choose a new ID')
  const at=new Date(ctx.now()).toISOString(),scope=routingScope(state,[service.id])
  const source:RoutedSource={id,name:args.name===undefined?kind+' · '+service.name:String(args.name).trim()||wrongArgument('name','invalid','a name a person will recognise'),
    provider:kind,service:service.id,active:true,revision:1,createdBy:member.id,updatedAt:at,
    // Every event goes to this one service, whose own rules and escalation decide who is paged.
    routing:newRouting(scope,member.id,member.id,at,[],service.id),...(kind==='sns'?{sns:awaitingConfirmation(snsConfiguration(args.aws))}:{})}
  access.guard.sql+=' AND NOT EXISTS('+uncheckedBinding('intakeSource')+') AND NOT EXISTS(SELECT 1 FROM sources WHERE id IN (?,?))'+
    ' AND NOT EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=?) AND NOT EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=?)'
  access.guard.values.push(id,id,intakeSourceIdentity(id),id,id)
  return source
}
/** Save a new key for this address. Its text stays sealed until the answer that shows it. */
async function saveKey(env:Bindings,ctx:ToolContext,access:NativeAccess,source:RoutedSource) {
  const key=await routedKeyCustody(env,newKey())
  push(access.state,access,ctx,'routing-key',openedText(source.provider,source.id,source.revision,source.routing.versions.at(-1)!.version,key.digest))
  nativeAudit(env,ctx,'routing-key',source.id)
  await persistNative(env,access,token=>[storeRoutedKey(env.DB,source.id,key,false,token)])
  return unshown(source,key.digest)
}
export async function openAddress(env:Bindings,ctx:ToolContext,access:NativeAccess,source:RoutedSource) {
  ;(access.state.intakeSources??=[]).push(source)
  return saveKey(env,ctx,access,source)
}

/** An open address and the agent whose key it still holds, or null when the ID is not an open address. */
export async function heldAddress(env:Bindings,state:State,id:string) {
  const source=state.intakeSources?.find(row=>row.id===id&&row.active&&row.routing) as RoutedSource|undefined
  const held=source&&await env.DB.prepare('SELECT key_digest AS digest FROM oc_intake_credentials WHERE source=?').bind(id).first<{digest:string}>()
  return held?{source,digest:held.digest,opener:agentOpener(state,id,held.digest)?.agent.agent??null}:null
}
export type HeldAddress=NonNullable<Awaited<ReturnType<typeof heldAddress>>>
/** The change commits only while the address still holds the key that was checked. */
export function guardAddress(access:NativeAccess,held:HeldAddress) {
  access.guard.sql+=' AND EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=? AND key_digest=?)'
  access.guard.values.push(held.source.id,held.digest)
}
export async function rotateAddress(env:Bindings,ctx:ToolContext,access:NativeAccess,{source}:HeldAddress) {
  source.revision++;source.updatedAt=new Date(ctx.now()).toISOString()
  if(source.sns)source.sns=awaitingConfirmation(source.sns)
  return saveKey(env,ctx,access,source)
}
export async function revokeAddress(env:Bindings,ctx:ToolContext,access:NativeAccess,{source}:HeldAddress) {
  source.active=false;source.revision++;source.updatedAt=new Date(ctx.now()).toISOString()
  push(access.state,access,ctx,'intake-source-revoked',`Revoked integration ${source.id}; revision ${source.revision}. Its alerts and incidents stay as they are.`)
  nativeAudit(env,ctx,'intake-source-revoked',source.id)
  await persistNative(env,access,token=>retireKeys(env.DB,source.id,token))
}
