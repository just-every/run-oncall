import type { Bindings } from '../auth.server'
import { notificationRulesView, writeNotificationRules, type Contact, type NotificationRule } from '../family/response-operations/on-call-notifications/rules'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative, type NativeAccess } from './native'
import { policyExecutionAccess } from './policy-access'
import { input, peopleFacts, standard, string } from './read-tools'

const read='policies:read',write='policies:write'
const contact=input({id:string,label:string,type:{enum:['sms','email','phone']},address:{type:'string',maxLength:320},
  countryCode:{anyOf:[{type:'null'},{type:'integer',minimum:1,maximum:999}]}},['id','label','type','address','countryCode'])
const rule=input({id:string,contact:string,delayMinutes:{type:'integer',minimum:0,maximum:1440},
  urgency:{enum:['high','low']}},['id','contact','delayMinutes','urgency'])
type Args=Record<string,unknown>

function current(access:NativeAccess,args:Args) {
  const person=access.state.members.find(m=>m.id===args.member && m.active && !m.erased && ['admin','responder'].includes(m.role))
  if (!person) throw new ToolRefusal('not_found')
  return notificationRulesView(access.state,person.id)
}
function view(row:ReturnType<typeof current>) {
  return {...row,contacts:row.contacts.map(({id,label,type})=>({id,label,type}))}
}

export function notificationTools(env:Bindings):ToolDefinition[] {
  const base={clauses:['OC-027','OC-038'],untrusted:true,outputSchema:{type:'object' as const}}
  const load=async(args:Args,ctx:ToolContext,scope=write)=>current(await nativeAccess(env,ctx,scope,undefined,true),args)
  return [{
    ...base,name:'oncall.policies.read_notifications',title:'Read member notification rules',
    description:'Read current contact IDs, labels, channels, enabled and held rules and revision. Contact addresses are omitted.',
    scope:read,readOnly:true,classes:['standard','sensitive'],inputSchema:input({member:string},['member']),
    classify:async(args,ctx)=>{await load(args,ctx,read);return [...standard,...peopleFacts]},
    run:async(args,ctx)=>{
      const access=await policyExecutionAccess(env,ctx,read)
      if (!await env.DB.prepare('SELECT 1 WHERE '+access.guard.sql+' AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)').bind(...access.guard.values,access.state.revision).first())
        throw new ToolRefusal('revision_conflict')
      return {result:view(current(access,args))}
    },
  },{
    ...base,name:'oncall.policies.add_notifications',title:'Add member notification rules',
    description:'Append explicit contacts and enabled rules for an active responder or admin. Existing contacts and held rules are preserved. Use the current revision and company texting decision. Does not send a test or change the paging policy.',
    scope:write,readOnly:false,classes:['standard','sensitive','live'],revisionType:'integer',
    inputSchema:input({member:string,revision:{type:'integer',minimum:0},texting:{type:'boolean'},
      contacts:{type:'array',items:contact,maxItems:20},rules:{type:'array',items:rule,minItems:1,maxItems:40}},
      ['member','revision','texting','contacts','rules']),
    target:async(args,ctx)=>({kind:'member',id:(await load(args,ctx)).member}),
    revision:async(args,ctx)=>(await load(args,ctx)).revision,
    classify:async(args,ctx)=>[...standard,...peopleFacts,{class:'live',facts:{measure:1,service:(await load(args,ctx)).member}}],
    summary:async(args,ctx)=>({target:{id:(await load(args,ctx)).member},items:[
      'Append notification rules at revision '+args.revision,'Texting '+(args.texting?'allowed':'off'),
      JSON.stringify(args.contacts),JSON.stringify(args.rules)]}),
    run:(args,ctx)=>nativeCall(async()=>{
      const access=await policyExecutionAccess(env,ctx,write),row=current(access,args)
      if (row.revision!==args.revision || row.revision && !row.active) throw new ToolRefusal('revision_conflict')
      const contacts=[...row.contacts,...args.contacts as Contact[]]
      const additions=args.rules as NotificationRule[]
      for (const item of additions) {
        const destination=contacts.find(c=>c.id===item.contact)
        if (!destination || destination.type==='sms' && args.texting!==true) throw new ToolRefusal('invalid_arguments')
        if (row.rules.some(r=>r.enabled===false && row.contacts.some(c=>c.id===r.contact && c.type===destination.type &&
            c.address===destination.address && c.countryCode===destination.countryCode))) throw new ToolRefusal('native_authority_required')
      }
      // Apply the native administrator's append under the current sponsor
      // fence. The durable action and audit belong to the actual agent.
      const stored=writeNotificationRules(access.state,access.member,row.member,
        {revision:row.revision,contacts,rules:[...row.rules,...additions]},new Date(ctx.now()).toISOString())
      const audit=access.state.audit.at(-1)!,actor=nativeActor(access,ctx)
      audit.actor=actor.id
      audit.metadata={agent:actor.agent}
      nativeAudit(env,ctx,'notification-rules',row.member)
      await persistNative(env,access)
      return {result:view(stored)}
    }),
  }]
}
