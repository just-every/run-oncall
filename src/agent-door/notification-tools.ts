import type { Bindings } from '../auth.server'
import {notificationRulesView,validateNotificationRules,type Contact,type NotificationRule} from '../family/response-operations/on-call-notifications/rules'
import {ruleDelivery} from '../family/response-operations/on-call-notifications/reach'
import {collisions} from '../family/response-operations/on-call-notifications/destinations'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative,type NativeAccess} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,peopleFacts,standard,string} from './read-tools'
import {additions,append,committed,outstanding,receipt,removal,subtract} from './notification-additions'
import {emailChoice} from './email-choice-tool'
import {confirmable} from '../family/response-operations/on-call-notifications/ways-in'
import {reviewUndo,reviewUndoAvailable} from './notification-review'

const read='policies:read',write='policies:write'
const contact=input({id:string,label:string,type:{enum:['sms','email','phone']},address:{type:'string',maxLength:320},
  countryCode:{anyOf:[{type:'null'},{type:'integer',minimum:1,maximum:999}]}},['id','label','type','address','countryCode'])
const rule=input({id:string,contact:string,delayMinutes:{type:'integer',minimum:0,maximum:1440},
  urgency:{enum:['high','low']},enabled:{type:'boolean'}},['id','contact','delayMinutes','urgency'])
const revision={type:'integer',minimum:0}
const proposal={revision,texting:{type:'boolean'},contacts:{type:'array',items:contact,maxItems:20},
  rules:{type:'array',items:rule,minItems:1,maxItems:40}}
type Args=Record<string,unknown>

function current(access:NativeAccess,args:Args) {
  const person=access.state.members.find(m=>m.id===args.member && m.active && !m.erased && ['admin','responder'].includes(m.role))
  if(!person)throw new ToolRefusal('not_found')
  return notificationRulesView(access.state,person.id)
}
function view(row:ReturnType<typeof current>) {
  return {...row,contacts:row.contacts.map(({id,label,type})=>({id,label,type}))}
}
// Approval text names the effective destination and on/off state of every rule,
// and reads current state, so a changed dependency changes the summary digest.
const destination=(c?:Contact)=>!c?'missing contact':c.type==='email'?'email '+c.address:
  c.type==='sms'&&!c.address?'text to the owner relay':(c.type==='sms'?'text ':'phone ')+'+'+c.countryCode+' '+c.address
const ruleText=(r:NotificationRule,contacts:Contact[])=>'Rule '+r.id+': '+(r.enabled===false?'OFF until turned on':'ON once saved')+
  ' · '+r.urgency+' urgency · after '+r.delayMinutes+' min · '+destination(contacts.find(c=>c.id===r.contact))+' (contact '+r.contact+')'
const memberName=(access:NativeAccess,id:string)=>access.state.members.find(m=>m.id===id)?.name??id
function plan(env:Bindings,row:ReturnType<typeof current>,args:Args) {
  if(row.revision!==args.revision || row.revision && !row.active)throw new ToolRefusal('revision_conflict')
  const delta={contacts:args.contacts as Contact[],rules:args.rules as NotificationRule[]}
  const contacts=[...row.contacts,...delta.contacts]
  for(const item of delta.rules) {
    const destination=contacts.find(c=>c.id===item.contact)
    if(env.MAIL_PROVIDER==='rer' && destination?.type==='email' && item.enabled!==false)
      throw new ToolRefusal('native_authority_required','Stage Business email rules with enabled false. The recipient must opt in.')
    if(!destination || destination.type==='sms' && args.texting!==true)throw new ToolRefusal('invalid_arguments')
  }
  const all=validateNotificationRules({contacts,rules:[...row.rules,...delta.rules]})
  return {all,delta,conflicts:collisions(row,all,false)}
}

/** For each rule this call would add: null when it can send today, otherwise what stands in the way. */
async function proposedDelivery(env:Bindings,access:NativeAccess,member:string,{all,delta}:ReturnType<typeof plan>) {
  const every=await ruleDelivery(env.DB,env,access.state,member,all)
  return Object.fromEntries(delta.rules.flatMap(r=>r.id in every?[[r.id,every[r.id]]]:[]))
}

export function notificationTools(env:Bindings):ToolDefinition[] {
  const base={clauses:['OC-027','OC-038'],untrusted:true,outputSchema:{type:'object' as const}}
  const load=async(args:Args,ctx:ToolContext,scope=write)=>current(await nativeAccess(env,ctx,scope,undefined,true),args)
  const mutation:Pick<ToolDefinition,'scope'|'readOnly'|'classes'|'target'|'revisionType'|'revision'|'classify'>={
    scope:write,readOnly:false,classes:['standard','sensitive','live'],revisionType:'integer',
    target:async(args,ctx)=>({kind:'member',id:(await load(args,ctx)).member}),
    revision:async(args,ctx)=>(await load(args,ctx)).revision,
    classify:async(args,ctx)=>[...standard,...peopleFacts,{class:'live',facts:{measure:1,service:(await load(args,ctx)).member}}],
  }
  return [{
    ...base,name:'oncall.policies.read_notifications',title:'Read member notification rules',
    description:'Read rules, outstanding work and your unchanged additions. Optionally preview a revision-bound append and collisions. Addresses are omitted. delivery names, for each rule that is on, why it cannot send today, or null.',
    scope:read,readOnly:true,classes:['standard','sensitive'],inputSchema:input({member:string,preview:input(proposal,Object.keys(proposal))},['member']),
    classify:async(args,ctx)=>{await load(args,ctx,read);return [...standard,...peopleFacts]},
    run:(args,ctx)=>nativeCall(async()=>{
      const access=await policyExecutionAccess(env,ctx,read),row=current(access,args)
      const receipts=await additions(env,ctx,row.member),work=await outstanding(env,row.member)
      const preview=args.preview?plan(env,row,args.preview as Args):null
      if(!await env.DB.prepare('SELECT 1 WHERE '+access.guard.sql+' AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)').bind(...access.guard.values,access.state.revision).first())
        throw new ToolRefusal('revision_conflict')
      return {result:{...view(row),delivery:await ruleDelivery(env.DB,env,access.state,row.member),additions:receipts,outstanding:work,...preview?{preview:{revision:row.revision,
        rules:preview.delta.rules,contacts:preview.delta.contacts.map(c=>c.id),conflicts:preview.conflicts,
          delivery:await proposedDelivery(env,access,row.member,preview)}}:{}}}
    }),
  },{
    ...base,...mutation,name:'oncall.policies.add_notifications',title:'Add member notification rules',
    description:'Append rules at the current revision. Set enabled false on each rule to stage it. Business email must be staged for recipient opt-in. Other rules default to on. Any addition ends a teammate’s Business opt-in: their email pages stop until they accept again, and next in the answer says so. No test page is sent. delivery in the answer says which rules cannot send, such as a phone rule.',
    inputSchema:input({member:string,...proposal,enabled:false},['member',...Object.keys(proposal)]),
    summary:async(args,ctx)=>{
      const access=await nativeAccess(env,ctx,write,undefined,true),row=current(access,args)
      const planned=plan(env,row,args),{delta:{contacts:added,rules}}=planned
      const blocked=Object.entries(await proposedDelivery(env,access,row.member,planned)).filter(([,why])=>why)
      const contacts=[...row.contacts,...added]
      return {target:{id:row.member,name:memberName(access,row.member)},items:[
        'Adds '+rules.length+' rules at revision '+args.revision+' (current '+row.revision+'): '+rules.filter(r=>r.enabled===false).length+' OFF, '+rules.filter(r=>r.enabled!==false).length+' ON',
        ...env.MAIL_PROVIDER==='rer'?['If '+memberName(access,row.member)+' is a teammate who has opted in to email pages, those pages STOP until they accept again']:[],
        'Texting '+(args.texting?'allowed':'off'),
        ...rules.map(r=>ruleText(r,contacts)),
        ...added.filter(c=>!rules.some(r=>r.contact===c.id)).map(c=>'Contact '+c.id+' added unused: '+destination(c)),
        ...blocked.map(([id,why])=>'Rule '+id+' cannot send now: '+why),
        'Unchanged: '+row.rules.length+' existing rules ('+row.rules.filter(r=>r.enabled!==false).length+' ON)']}
    },
    committedResult:(args,ctx)=>committed(env,ctx,'oncall.policies.add_notifications',args),
    committedUndo:result=>({addition:(result as {addition:{id:string}}).addition.id}),
    run:(args,ctx)=>nativeCall(async()=>{
      const access=await policyExecutionAccess(env,ctx,write),row=current(access,args)
      const {delta,all,conflicts}=plan(env,row,args)
      if(conflicts.length)throw new ToolRefusal(conflicts.some(c=>c.reason==='held_destination')?'native_authority_required':'duplicate_destination',
        'Notification destinations conflict',{conflicts})
      const before=await ruleDelivery(env.DB,env,access.state,row.member)
      const {stored,addition}=await append(env,access,ctx,row.member,delta,all,
        done=>receipt(env,ctx,'oncall.policies.add_notifications',args,{...view(done.stored),addition:done.addition}))
      const delivery=await ruleDelivery(env.DB,env,access.state,row.member),off=Object.keys(delivery).filter(id=>before[id]===null&&delivery[id])
      const next=off.length?memberName(access,row.member)+' gets no page from '+off.join(', ')+' any more: this addition ended their opt-in. Ask them again now with '+emailChoice+', rule '+confirmable(access.state,row.member)?.rule+', revision '+stored.revision+'. One choice covers every high-urgency email rule for that contact.':null
      return {result:{...view(stored),addition,delivery,...next?{next}:{}},undo:{addition:addition.id}}
    }),
    undo:reviewUndo(env),undoAvailable:reviewUndoAvailable(env),
  },{
    ...base,...mutation,name:'oncall.policies.undo_notifications',title:'Remove one unchanged notification addition',
    description:'Use an addition ID from read_notifications and the current revision. Preserve later rules and shared contacts. Pending and attempted pages are not recalled. Read outstanding work again.',
    inputSchema:input({member:string,revision,addition:string},['member','revision','addition']),
    summary:async(args,ctx)=>{
      const access=await nativeAccess(env,ctx,write,undefined,true),row=current(access,args)
      const a=(await additions(env,ctx,row.member)).find(r=>r.id===args.addition),next=a&&removal(row,a)
      const head='Removes addition '+args.addition+' at revision '+args.revision+' (current '+row.revision+')'
      if(!next)return {target:{id:row.member,name:memberName(access,row.member)},items:[head,'This addition has changed or is not yours: nothing will be removed']}
      return {target:{id:row.member,name:memberName(access,row.member)},items:[head,
        ...next.removed.rules.map(r=>'Removes '+ruleText(r,row.contacts)),
        ...next.removed.contacts.map(c=>'Removes contact '+c.id+': '+destination(c)),
        ...next.kept.map(c=>'Keeps contact '+c.id+', used by later rules: '+destination(c)),
        'Unchanged: '+next.rules.length+' other rules ('+next.rules.filter(r=>r.enabled!==false).length+' ON)',
        'Pages already pending or attempted are not recalled']}
    },
    committedResult:(args,ctx)=>committed(env,ctx,'oncall.policies.undo_notifications',args),
    run:(args,ctx)=>nativeCall(async()=>{
      const access=await policyExecutionAccess(env,ctx,write),row=current(access,args)
      const a=(await additions(env,ctx,row.member)).find(r=>r.id===args.addition)
      if(!a || args.revision!==row.revision)throw new ToolRefusal('revision_conflict')
      const work=await outstanding(env,row.member)
      const stored=subtract(access,a,ctx.now())
      const audit=access.state.audit.at(-1)!,actor=nativeActor(access,ctx)
      audit.actor=actor.id
      audit.metadata={agent:actor.agent}
      nativeAudit(env,ctx,'notification-rules',row.member)
      const result={...view(stored),outstanding:work,recalled:false}
      const done=await receipt(env,ctx,'oncall.policies.undo_notifications',args,result)
      await persistNative(env,access,token=>[done(token)])
      return {result}
    }),
  }]
}
