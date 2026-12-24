import type {Bindings} from '../auth.server'
import {directPolicies} from '../schedule-coordination/direct'
import {fail} from '../family/response-operations/domain'
import {policyServices,validatePolicy,type EscalationPolicy} from '../family/response-operations/escalation'
import {reach} from '../family/response-operations/on-call-notifications/reach'
import {canSignIn} from '../family/response-operations/on-call-notifications/ways-in'
import {alertReach} from '../paging/alert-reach'
import {emailChoice} from './email-choice-tool'
import {pagingConfiguration} from './incident-list'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {pagingSnapshot,putPolicy,type PagingSnapshot} from '../paging-store'
import {requireTeamCoverage} from '../teams/model'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,peopleFacts,standard,string} from './read-tools'

type Args=Record<string,unknown>
const secs=(max:number)=>({type:'integer',minimum:1,maximum:max} as const)
const fields={service:string,scheduleId:string,revision:{type:'integer',minimum:0},secondStep:{const:'backup'},primaryWaitSeconds:secs(86400),backupWaitSeconds:secs(86400),
  thirdStep:{type:['string','null'],minLength:1,maxLength:100,description:'One person’s ID, paged when the backup has not answered within the backup wait. Their step lasts as long again. Omit to keep the saved person, null to have none.'},retrySeconds:{...secs(3600),description:'Saved with the policy only. Oncall sends a page mail that did not go out again at its own times until somebody answers.'},
  maxAttempts:{type:'integer',minimum:1,maximum:10,description:'Saved with the policy only, like retrySeconds.'},acceptUnreachable:{type:'array',items:string,maxItems:40,uniqueItems:true}} as const

async function load(env:Bindings,ctx:ToolContext,scope:string,run=false) {
  const access=run?await policyExecutionAccess(env,ctx,scope):await nativeAccess(env,ctx,scope,undefined,true)
  const snapshot=await pagingSnapshot(env.DB)
  if(snapshot.workspace.revision!==access.state.revision)throw new ToolRefusal('revision_conflict')
  access.state=snapshot.workspace
  return {access,snapshot}
}
/** The same checks as POST /api/paging/policies, then who each level would reach. */
async function propose(env:Bindings,ctx:ToolContext,args:Args,run=false) {
  const {access,snapshot}=await load(env,ctx,'policies:write',run),{state}=access,s:PagingSnapshot=snapshot
  const service=String(args.service)
  if(!state.services.some(x=>x.id===service))throw new ToolRefusal('not_found')
  requireTeamCoverage(state,access.member,service)
  const old=s.archive.policies.find(x=>policyServices(x).includes(service))
  if(args.revision!==(old?.revision??0))throw new ToolRefusal('revision_conflict')
  const schedule=s.archive.schedules.find(x=>x.id===args.scheduleId)
  if(!schedule)throw new ToolRefusal('not_found')
  const {acceptUnreachable:_a,...rest}=args as any
  const policy=validatePolicy({service:rest.service,scheduleId:rest.scheduleId,primaryWaitSeconds:rest.primaryWaitSeconds,backupWaitSeconds:rest.backupWaitSeconds,retrySeconds:rest.retrySeconds,maxAttempts:rest.maxAttempts,
    ...(old?.id?{id:old.id}:{}),...(old?.services?{service:old.service,services:old.services}:{}),secondStep:'backup',thirdStep:rest.thirdStep===undefined?old?.thirdStep:rest.thirdStep,revision:(old?.revision??0)+1},schedule)
  if(policy.thirdStep&&!state.members.some(m=>m.id===policy.thirdStep&&!m.erased))throw new ToolRefusal('not_found')
  if(policyServices(policy).length>1&&access.member.role!=='admin')fail('Only an administrator can change shared coverage',403)
  if(directPolicies(state).some(p=>p.active&&p.data.services.some(id=>policyServices(policy).includes(id))))throw new ToolRefusal('native_request_invalid','Pause direct escalation before attaching a rota policy',{reason:'Pause direct escalation for this service before attaching a rota policy'})
  if(s.archive.policies.some(p=>p!==old&&policyServices(p).some(id=>policyServices(policy).includes(id))))throw new ToolRefusal('native_request_invalid','A service already references another policy',{reason:'Another escalation policy already covers this service'})
  const levels=await levelsOf(env,state,schedule,policy),accepted=(args.acceptUnreachable as string[]|undefined)??[]
  // Refuse before any approval is asked: a policy nobody can be paged by is not saved silently.
  const blocked=[...new Map(levels.flatMap(l=>l.people).filter(p=>!p.ok&&!accepted.includes(p.member)).map(p=>[p.member,p])).values()]
  if(blocked.length)throw new ToolRefusal('responder_unreachable','Someone on this policy could not be paged: '+blocked.map(b=>b.member+' ('+b.reason+')').join('; ')+'. Name them in acceptUnreachable to save anyway.',{unreachable:blocked,next:'For a held email rule, ask the person with '+emailChoice+', then save again once they opt in. Or name them in acceptUnreachable to save coverage without paging them.'})
  return {access,snapshot:s,policy,old,levels,accepted:levels.flatMap(l=>l.people).filter(p=>!p.ok).map(p=>p.member)}
}
async function levelsOf(env:Bindings,state:any,schedule:any,policy:EscalationPolicy) {
  const out=[] as {level:number;role:string;people:(Awaited<ReturnType<typeof reach>>&{signIn:boolean})[]}[]
  const steps=[['primary',schedule.primary.members],['backup',schedule.backup.members],...(policy.thirdStep?[['responder',[policy.thirdStep]]]:[])] as [string,string[]][]
  for(const [i,[role,members]] of steps.entries())
    out.push({level:i+1,role,people:await Promise.all([...new Set(members)].map(async id=>({...await reach(env.DB,env,state,id),signIn:await canSignIn(env.DB,env,state,id)})))})
  return out
}
const lockedOut=(p:{ok:boolean;signIn:boolean})=>p.ok&&!p.signIn?', but has no way to sign in and answer':''
const wayIn='a Responder confirms their mailbox after '+emailChoice+', or an administrator sets a password in Settings → Team'
const name=(state:any,id:string)=>state.members.find((m:any)=>m.id===id)?.name??id

export function rotaPolicyTools(env:Bindings):ToolDefinition[] {
  const base={clauses:['OC-027','OC-038'],untrusted:true,outputSchema:{type:'object' as const}}
  return [{
    ...base,name:'oncall.policies.save_rota',title:'Save a rota escalation that pages',scope:'policies:write',readOnly:false,classes:['standard','sensitive','live'],
    description:'Attach primary-then-backup escalation to a service: the primary on call is paged, and the backup after the primary wait. thirdStep names one more person, paged when the backup does not answer either. Needs an existing rota (schedules.create) for that service. Refused when a person on any level could not be reached by the installation’s mail sender; list their IDs in acceptUnreachable to save anyway. Returns who each level reaches. signIn false marks a person who cannot sign in to answer a page: '+wayIn+'.',
    inputSchema:input(fields,['service','scheduleId','revision','secondStep','primaryWaitSeconds','backupWaitSeconds','retrySeconds','maxAttempts']),
    revisionType:'integer',revision:(args,ctx)=>nativeCall(async()=>(await propose(env,ctx,args)).old?.revision??0),
    target:args=>({kind:'service',id:String(args.service)}),
    classify:(args,ctx,completed)=>nativeCall(async()=>{if(completed)return [...completed];await propose(env,ctx,args);return [...standard,...peopleFacts,{class:'live',facts:{measure:1,service:String(args.service)}}]}),
    summary:(args,ctx)=>nativeCall(async()=>{const p=await propose(env,ctx,args),st=p.access.state
      return {target:{id:String(args.service)},items:['Page the primary on call, then the backup after '+args.primaryWaitSeconds+' s'+(p.policy.thirdStep?', then '+name(st,p.policy.thirdStep)+' after '+args.backupWaitSeconds+' s more':p.old?.thirdStep?', and no longer '+name(st,p.old.thirdStep)+' after them':'')+'; a page mail that did not go out is sent again until somebody answers',
        ...p.levels.flatMap(l=>l.people.map(x=>'Level '+l.level+' '+l.role+': '+name(st,x.member)+' — '+(x.ok?'reachable ('+x.reason+')'+lockedOut(x):'NOT reachable: '+x.reason))),
        ...(p.accepted.length?['Saved although the sponsor accepts these cannot be paged today: '+p.accepted.map(id=>name(st,id)).join(', ')]:[])]}}),
    run:(args,ctx)=>nativeCall(async()=>{
      const p=await propose(env,ctx,args,true)
      const {access,snapshot,policy}=p,at=new Date(ctx.now()).toISOString(),actor=nativeActor(access,ctx)
      access.state.audit.push({id:crypto.randomUUID(),at,actor:actor.id,kind:'paging-policy',text:'Saved escalation for '+policy.service+' revision '+policy.revision+' on rota '+policy.scheduleId+'. Cannot be paged today but accepted by the sponsor: '+(p.accepted.join(', ')||'none'),metadata:{agent:actor.agent}})
      access.guard={sql:access.guard.sql+' AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)',values:[...access.guard.values,snapshot.revision]}
      nativeAudit(env,ctx,'agent-policy-save',policy.service)
      await persistNative(env,access,token=>[env.DB.prepare('UPDATE paging_control SET revision=revision+1,write_token=? WHERE id=1 AND revision=? AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)').bind(token,snapshot.revision,token),putPolicy(env.DB,policy,token)])
      const uri='oncall://services/'+encodeURIComponent(policy.service);ctx.emit('policy.changed',uri,{service:policy.service,revision:policy.revision})
      return {result:{policy,levels:p.levels,accepted:p.accepted},resources:[{uri,name:'Escalation for '+policy.service}]}
    }),
  },{
    ...base,name:'oncall.policies.read_rota',title:'Read a service’s rota escalation and who it reaches',scope:'policies:read',readOnly:true,classes:['standard','sensitive'],
    description:'Read the saved primary-then-backup escalation for a service and the person named after them, if any, each level’s people, whether the installation can reach each one now, and signIn: whether they can sign in to answer. For signIn false, '+wayIn+'. With or without a saved escalation, now says who a new critical, warning or info alert would page, how and when, and paging says whether the installation can page at all.',
    inputSchema:input({service:string},['service']),
    classify:async(args,ctx)=>{await nativeAccess(env,ctx,'policies:read',undefined,true);return [...standard,...peopleFacts]},
    // Something saved while the first look was under way does not refuse a read: it looks once more.
    run:(args,ctx)=>nativeCall(()=>readRota(env,ctx,String(args.service)).catch(error=>{
      if(error instanceof ToolRefusal&&error.code==='revision_conflict')return readRota(env,ctx,String(args.service))
      throw error
    })),
  }]
}
async function readRota(env:Bindings,ctx:ToolContext,service:string) {
  const {access,snapshot}=await load(env,ctx,'policies:read',true)
  if(!access.state.services.some(x=>x.id===service))throw new ToolRefusal('not_found')
  const policy=snapshot.archive.policies.find(x=>policyServices(x).includes(service))??null
  const levels=policy?await levelsOf(env,access.state,snapshot.archive.schedules.find(x=>x.id===policy.scheduleId)!,policy):[]
  const now=await alertReach(env,snapshot,service,ctx.now())
  // A relay round trip may cross a rule edit, revoked sponsor or rota change.
  if(!await env.DB.prepare('SELECT 1 WHERE '+access.guard.sql+
    ' AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?) AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)')
    .bind(...access.guard.values,access.state.revision,snapshot.revision).first())throw new ToolRefusal('revision_conflict')
  return {result:{policy,levels:levels.map(l=>({...l,people:l.people.map(x=>({...x,name:name(access.state,x.member)}))})),...pagingConfiguration(env),now}}
}
