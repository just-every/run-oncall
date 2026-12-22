import type {Bindings} from '../auth.server'
import {text,type Member} from '../family/response-operations/domain'
import {writeNotificationRules} from '../family/response-operations/on-call-notifications/rules'
import {reach} from '../family/response-operations/on-call-notifications/reach'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {emailChoice} from './email-choice-tool'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,string} from './read-tools'

type Args=Record<string,unknown>
const norm=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()
const mailbox=(s:string)=>s.trim().toLowerCase()
const identity={type:'string',minLength:1,maxLength:100,pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]*$'} as const
const agreement=input({confirmed:{const:true},evidence:{type:'string',minLength:8,maxLength:300}},['confirmed','evidence'])

/** Every refusal is decided from current native state, so classify, summary and run agree. */
async function plan(env:Bindings,ctx:ToolContext,args:Args,run=false) {
  const access=run?await policyExecutionAccess(env,ctx,'access:write'):await nativeAccess(env,ctx,'access:write',undefined,true)
  const {state}=access,name=text(args.name,'name',100),email=mailbox(String(args.email))
  if(state.members.some(m=>m.id===args.id))throw new ToolRefusal('revision_conflict','A member with this ID exists')
  if(state.members.some(m=>norm(m.name)===norm(name)))throw new ToolRefusal('duplicate_name','Another person already has this name')
  if((state.scheduleRecords??[]).some(r=>r.kind==='notification-rules'&&(r.data.contacts??[]).some((c:any)=>c.type==='email'&&mailbox(c.address)===email)))
    throw new ToolRefusal('duplicate_destination','This address already belongs to another person')
  return {access,name,email}
}

/** A person to be paged: a responder with no password, one email destination, and the sponsor's record that the person agreed. */
export function responderCreateTool(env:Bindings):ToolDefinition {
  return {
    name:'oncall.responders.create',title:'Add a person to be paged',
    description:'Create a Responder with no password (none is created or accepted) with one email address and one immediate high-urgency page rule. Requires the sponsor’s record that this person agreed to be paged, with where they said so. Responder only; never an administrator. Text and phone channels, and anyone who has not agreed, stay with the owner. Business email stays off until the person opts in through their own mailbox. From then on the private link in each page mail signs that person in once, as a Responder, so they can acknowledge.',
    scope:'access:write',readOnly:false,classes:['access','sensitive'],clauses:['OC-003','OC-041','OC-053'],untrusted:true,
    inputSchema:input({id:identity,name:string,email:{type:'string',maxLength:320,pattern:'^[^\\s@]+@[^\\s@]+$'},agreement,revision:{const:0}},['id','name','email','agreement','revision']),
    outputSchema:{type:'object'},revisionType:'integer',revision:async()=>0,
    classify:(args,ctx,completed)=>nativeCall(async()=>{if(completed)return [...completed];await plan(env,ctx,args);return [{class:'access',facts:{measure:1,direction:'widens'}},{class:'sensitive',facts:{measure:1,kind:'on-call contact'}}]}),
    authority:(args,ctx)=>nativeCall(async()=>{await nativeAccess(env,ctx,'access:write',undefined,true);return {subject:String(args.id),widens:true}}),
    target:(args)=>({kind:'member',id:String(args.id)}),
    summary:(args,ctx)=>nativeCall(async()=>{const {name,email}=await plan(env,ctx,args);return {target:{id:String(args.id),name},role:'responder',items:[
      'New Responder with no password. After they opt in, the link in a page mail signs them in as a Responder','Page by email at '+email+', immediately, high urgency',
      'Agreed to be paged, per '+(args.agreement as any).evidence,'Business email requires a separate opt-in by the recipient']}}),
    run:(args,ctx)=>nativeCall(async()=>{
      const {access,name,email}=await plan(env,ctx,args,true),{state}=access,at=new Date(ctx.now()).toISOString()
      const sponsor=access.member,actor=nativeActor(access,ctx)
      const member:Member={id:String(args.id),name,role:'responder',active:true}
      const evidence=(args.agreement as any).evidence as string
      state.members.push(member)
      writeNotificationRules(state,sponsor,member.id,{revision:0,contacts:[{id:'email-1',type:'email',label:'Email',address:email,countryCode:null}],
        rules:[{id:'page-1',contact:'email-1',delayMinutes:0,urgency:'high',...env.MAIL_PROVIDER==='rer'?{enabled:false}:{}}]},at)
      const audit=state.audit.at(-1)!;audit.actor=actor.id;audit.metadata={agent:actor.agent}
      // The sponsor's attestation lives in the audit log: a member field would be rejected by archive validation, copied into alert routing snapshots and survive erasure.
      state.audit.push({id:crypto.randomUUID(),at,actor:actor.id,kind:'member',text:'Added '+name+' ('+member.id+') as a Responder with no sign-in. Sponsor '+sponsor.name+' ('+sponsor.id+') attests that they agreed to be paged by email at '+email+': '+evidence,metadata:{agent:actor.agent}})
      nativeAudit(env,ctx,'member',member.id)
      await persistNative(env,access)
      const verdict=await reach(env.DB,env,state,member.id)
      const resource='oncall://members/'+encodeURIComponent(member.id)
      ctx.emit('responders.created',resource,{member:member.id})
      return {result:{id:member.id,name,role:'responder',active:true,signIn:false,agreement:{attested:true,evidence,sponsor:sponsor.id,agent:ctx.agent.id,at,email},reach:verdict,...env.MAIL_PROVIDER==='rer'?{next:{tool:emailChoice,arguments:{member:member.id,rule:'page-1',revision:1}}}:{},ignored:'Only id, name, email and agreement are read. A call that carries any other argument (role, password, phone, text, link) is refused by name and creates nobody.'},resources:[{uri:resource,name}]}
    }),
  }
}
