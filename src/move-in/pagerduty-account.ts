import { Fault, fail, text, validateArchive, type Incident, type Member, type Role, type State } from '../family/response-operations/domain'
import { notificationRulesView, writeNotificationRules, type Contact, type NotificationRule } from '../family/response-operations/on-call-notifications/rules'
import { validatePolicy, type EscalationPolicy } from '../family/response-operations/escalation'
import { scheduleServices, type Schedule } from '../family/response-operations/schedules'
import { derivedStatus } from '../business-status/model'
import type { SourceRecord } from '../modules/import-kit/src/types'
import { parentKinds, pagerdutyWrapper } from './pagerduty-source'
import { mailbox } from './rotations'
import { adoptCoverage, nativeId } from './pagerduty-coverage'
import {directSource,directPolicy,mixedSource} from './direct-policy'
import type {DirectPolicy} from '../schedule-coordination/direct'
import { sourceStanding, type PersonLinks } from './pagerduty-people'

const incidentStates=new Map<string,Incident['state']>([['triggered','declared'],['acknowledged','acknowledged'],['resolved','resolved']])
const contactTypes=new Map<string,Contact['type']>([['email_contact_method','email'],['sms_contact_method','sms'],['phone_contact_method','phone']])
// PagerDuty API role names: limited_user is Responder, user is Manager, read_only_user is Full Stakeholder.
export const roles = new Map<string,Role>([['owner','admin'],['admin','admin'],['user','responder'],['limited_user','responder'],['observer','viewer'],['read_only_user','viewer']])
// Named PagerDuty roles with no equivalent. Each stays an inactive viewer: an Oncall role is workspace-wide, so taking either would widen access.
const scopedRoles = new Map([
  ['restricted_access','Restricted Access is limited to the teams and objects it is granted. Inactive viewer profile.'],
  ['read_only_limited_user','Limited Stakeholder sees only internal status pages and its own profile. Inactive viewer profile.'],
])
type Difference = {kind:string;id:string;field:string;reason:string}
type Source = {kind:string;id:string;data:Record<string,any>}
// Read original envelope fields so this check also protects plans saved by
// older versions of the file door. Bound lists were checked per parent.
function requireCompleteUnboundLists(records:SourceRecord[]) {
  const fields=new Map(records.flatMap(row=>((row.payload as Source['data'])._pdEnvelope??[]) as [string,unknown][]))
  if([...fields.keys()].some(pointer=>pointer==='/_bindings'||pointer.startsWith('/_bindings/')))return
  const sequences=new Map<string,{kind:string;pages:{index:number;pending:boolean;offset:unknown;limit:unknown;total:unknown;count:number}[]}>()
  for(const pointer of fields.keys()) {
    const marker=/^(\/([^/]+)(?:\/(\d+))?)\/(more|next_cursor)$/.exec(pointer)
    if(!marker)continue
    const [,path,kind,index]=marker
    if(marker[4]==='next_cursor' && fields.has(path+'/more'))continue
    const start=path+'/'+pagerdutyWrapper(kind)+'/'
    const items=records.filter(row=>row.kind===kind && row.location.pointer?.startsWith(start))
    const pending=fields.get(path+'/more')===true || fields.get(path+'/next_cursor')!=null
    const parentKind=parentKinds[kind]
    const parents=new Set(items.map(row=>{
      const v=row.payload as Source['data']
      return v._parent?.id??v.schedule_id??v.incident?.id??v.service?.id
    }).filter(Boolean))
    const owner=fields.get(path+'/schedule_id')??fields.get(path+'/scheduleId')??(parents.size===1?[...parents][0]:undefined)
    // An unbound response can only establish its own completeness. A later
    // page for an unknown (or different) parent cannot finish its sequence.
    const key=JSON.stringify([kind,parentKind?owner??path:null])
    const sequence=sequences.get(key)??{kind,pages:[]}
    sequence.pages.push({index:Number(index??0),pending,offset:fields.get(path+'/offset'),
      limit:fields.get(path+'/limit'),total:fields.get(path+'/total'),count:items.length})
    sequences.set(key,sequence)
  }
  for(const {kind,pages} of sequences.values()) {
    pages.sort((a,b)=>a.index-b.index)
    const count=pages.reduce((sum,page)=>sum+page.count,0)
    if(pages.some((page,i)=>page.pending!==(i<pages.length-1) ||
      page.offset!==undefined && page.offset!==(i?Number(pages[i-1].offset)+Number(pages[i-1].limit):0) ||
      page.pending && page.limit!==undefined && page.count!==page.limit || page.total!=null && page.total!==count))
      fail(`Incomplete PagerDuty ${kind} pagination. Save the remaining list pages with their parent bindings before adopting workspace records.`)
  }
}
export function accountProposal(records:SourceRecord[], state:State, existing:Schedule[], actor:Member, at:string, peopleLinks:PersonLinks) {
  const rows:Source[]=records.map(row=>({kind:row.kind,id:row.sourceId,data:row.payload as Source['data']}))
  requireCompleteUnboundLists(records)
  const of=(kind:string)=>rows.filter(row=>row.kind===kind)
  const differences:Difference[]=[], applied:Record<string,number>=Object.create(null)
  const note=(r:Source,field:string,reason:string)=>differences.push({kind:r.kind,id:r.id,field,reason})
  const processed=new Set<Source>()
  function carry(r:Source,fields:string[]) {
    processed.add(r)
    applied[r.kind]=(applied[r.kind]??0)+1
    for(const key of Object.keys(r.data)) if(!key.startsWith('_pd') && !['_parent','_service','type',...fields].includes(key))
      note(r,key,'Retained in the saved import. No corresponding workspace field.')
  }
  function retain(r:Source,reason:string) { processed.add(r);note(r,'*',reason) }
  // A member name doubles as a local login name. Never take over a namesake.
  function add<T extends {id:string}>(list:T[],item:T) {
    if(list.some(other=>other.id===item.id)) fail('Existing native ID '+item.id+'; workspace adoption would overwrite a record',409)
    list.push(item)
    return item
  }
  const users=of('users'),members=new Map<string,Member>()
  let createdUsers=0
  const standing = sourceStanding(records)
  for(const r of of('audit_records')) if(r.data.action==='delete' && r.data.root_resource?.type==='user_reference') {
    if(users.some(user=>user.id===r.data.root_resource.id)) carry(r,['id','action','root_resource'])
    else retain(r,'Deletion history for a former user. No REST profile remains to adopt.')
  }
  if(!users.length) fail('Include full PagerDuty user details before adopting a workspace')
  const emails=new Set<string>()
  for(const r of users) {
    if(typeof r.data.id!=='string' || !r.data.id.trim()) fail('User at '+r.id+' is missing a stable PagerDuty ID')
    const email=mailbox(r.data.email)
    if(emails.has(email)) fail('Duplicate PagerDuty mailbox at user '+r.id+'. Separate the source identities before adoption.')
    emails.add(email)
    const u=r.data,role=roles.get(u.role),name=text(u.name,'PagerDuty user name',100)
    const linked = state.members.find(m=>m.id===peopleLinks[r.id])
    const {eligible,confirmed,permitted,current} = standing.get(r.id)!
    if(linked && !current) fail('PagerDuty user '+r.id+' is deleted, deactivated or has not accepted an invitation, so it cannot be linked to Oncall member '+linked.id+'. Remove its person link.')
    if(linked) {
      members.set(r.id,linked)
      carry(r,['id','name','role','invitation_sent','teams','contact_methods','notification_rules'])
      continue
    }
    const available = !state.members.some(m=>m.name===name)
    const directory = u._pdActivity?.state
    if(!permitted) note(r,'activity','Source activity is '+directory+'. Profile and subscriptions remain inactive.')
    const member=add(state.members,{id:nativeId(r.id),name:available?name:name.slice(0,96-r.id.length)+' ('+r.id+')',
      role:role??'viewer',active:!!role && eligible && confirmed && permitted})
    if(state.members.filter(m=>m.name===member.name).length>1) fail('Conflicting workspace name for '+r.id,409)
    if(!available) note(r,'name','Duplicate display name. Appended the stable source ID.')
    if(!role) note(r,'role',scopedRoles.get(u.role)??'Role scope has no safe equivalent. Inactive viewer profile.')
    if(!confirmed) note(r,'invitation_sent','Outstanding or unknown invitation status. Profile remains inactive.')
    createdUsers++
    members.set(r.id,member);carry(r,['id','name','role','invitation_sent','teams','contact_methods','notification_rules'])
  }
  applied.users=createdUsers
  const memberIds = new Map([...members].map(([source,member])=>[source,member.id]))
  const memberId = (source:string) => memberIds.get(source) ?? nativeId(source)
  for(const r of of('scim_users')) {
    if(users.some(u=>u.data._pdActivity?.provisioningId===r.id)) carry(r,['id','userName','active'])
    else retain(r,'Directory user has no unique REST identity. No access or subscription was granted.')
  }
  for(const r of of('teams')) {
    if(r.data.default_role!=='manager') fail('Team '+r.id+' is private or its visibility is unknown. Oncall requires an explicitly public team.')
    const roster=rows.filter(row=>row.kind==='members'||row.kind==='team_members').filter(m=>m.data._pdParent?.id===r.id)
    const rosterIds=roster.map(m=>m.data.user.id)
    if(new Set(rosterIds).size!==rosterIds.length) fail('Duplicate team membership for '+r.id)
    const userTeams=users.filter(u=>u.data.teams?.some((t:any)=>t.id===r.id)).map(u=>u.id)
    // Response-level bindings (including empty lists) are retained with their parent.
    const hasRoster=roster.length>0 || (r.data._pdEnvelope??[]).some(([key,value]:[string,unknown])=>
      key.endsWith('/pointer') && typeof value==='string' && /^\/(?:members|team_members)(?:\/\d+)?$/.test(value))
    if(hasRoster && users.some(u=>Array.isArray(u.data.teams) && rosterIds.includes(u.id)!==userTeams.includes(u.id)))
      fail('Conflicting team membership for '+r.id)
    const current=hasRoster?rosterIds:userTeams
    for(const m of roster) carry(m,['user','role'])
    add(state.teams??=[],{id:nativeId(r.id),name:r.data.name,visibility:'public',revision:1,active:true,
      members:current.map(memberId),managers:roster.filter(m=>m.data.role==='manager'&&members.get(m.data.user.id)?.active&&['admin','responder'].includes(members.get(m.data.user.id)!.role)).map(m=>memberId(m.data.user.id))})
    carry(r,['id','name','default_role'])
  }
  for(const u of users) {
    const person=members.get(u.id)!,contacts:Contact[]=[],rules:NotificationRule[]=[],eligible=new Set<string>()
    const belongs=(r:Source)=>r.data._pdParent ? r.data._pdParent.id===u.id : u.data[r.kind]?.some((ref:any)=>ref.id===r.id)
    for(const key of ['contact_methods','notification_rules']) {
      for(const detail of u.data[key]??[]) {
        if(of(key).some(r=>r.id===detail.id && belongs(r))) continue
        if(typeof detail.id!=='string' || detail.type?.endsWith('_reference')) {
          note(u,key,'Missing '+key+' detail '+String(detail.id??'(no ID)')+'. Original reference retained.');continue
        }
        // Legacy saved user details can contain the complete inline objects.
        rows.push({kind:key,id:detail.id,data:{...detail,_pdParent:{id:u.id}}})
      }
    }
    for(const r of of('contact_methods').filter(belongs)) {
      const c=r.data,type=contactTypes.get(c.type)
      if(!type){retain(r,'Contact channel is unavailable in Oncall');continue}
      contacts.push({id:r.id,type,label:c.label,address:c.address,countryCode:type==='email'?null:c.country_code})
      if(c.enabled===true && c.blacklisted!==true && person.active) eligible.add(r.id)
      else note(r,'enabled','Stored contact only. Inactive, blacklisted or unconfirmed destinations receive no rule.')
      carry(r,['id','label','address','country_code','enabled','blacklisted'])
    }
    for(const r of of('notification_rules').filter(belongs)) {
      const n=r.data
      if(n.type!=='assignment_notification_rule' || !eligible.has(n.contact_method?.id)){retain(r,'Unsupported rule or inactive contact/person. Rule stays in the journal.');continue}
      rules.push({id:r.id,contact:n.contact_method.id,delayMinutes:n.start_delay_in_minutes,urgency:n.urgency,enabled:false})
      carry(r,['id','contact_method','start_delay_in_minutes','urgency'])
      note(r,'enabled','Held until the member turns them on.')
    }
    if(contacts.length || rules.length) {
      const saved=notificationRulesView(state,person.id)
      const currentRules=saved.active?saved.rules:saved.rules.map(rule=>({...rule,enabled:false}))
      writeNotificationRules(state,actor,person.id,{revision:saved.revision,
        contacts:[...saved.contacts,...contacts],rules:[...currentRules,...rules]},at)
    }
  }

  const services=of('services'), policies=of('escalation_policies'), schedules:Schedule[]=[], escalations:EscalationPolicy[]=[]
  for(const r of services) {
    const s=r.data
    if(s.teams?.length>1) note(r,'teams','Oncall has one owning team. Left unassigned.')
    add(state.services,{id:nativeId(r.id),name:s.name,environment:'PagerDuty',owner:'',team:s.teams?.length===1?nativeId(s.teams[0].id):null,runbook:[],pager:''})
    carry(r,['id','name','teams','escalation_policy','integrations'])
  }
  for(const r of of('schedules')) {
    const targets=policies.filter(p=>p.data.escalation_rules?.some((step:any)=>step.targets?.some((t:any)=>t.type==='schedule_reference'&&t.id===r.id)))
    const serviceIds=services.filter(s=>targets.some(p=>p.id===s.data.escalation_policy?.id)).map(s=>nativeId(s.id))
    const parentOf=(o:Source)=>o.data._pdParent?.id??o.data.schedule_id??o.data._parent?.id
    const allOverrides=of('overrides'),one=of('schedules').length===1
    if(!one && allOverrides.some(o=>!parentOf(o))){retain(r,'Unbound override could change this schedule. Include its schedule ID.');continue}
    const overrides=allOverrides.filter(o=>(parentOf(o)??(one?r.id:undefined))===r.id)
    let schedule:Schedule
    try { schedule=adoptCoverage(r.data,overrides.map(o=>o.data),serviceIds,state,memberIds) }
    catch(e){if(!(e instanceof Fault)) throw e;retain(r,e.message);continue}
    if(existing.some(s=>s.id===schedule.id || scheduleServices(s).some(id=>serviceIds.includes(id)))) fail('Existing native rota for '+r.id,409)
    if(!r.data.final_schedule?.rendered_schedule_entries?.length) note(r,'final_schedule','No source coverage window supplied. Layer rules adopted without an incumbent comparison.')
    schedules.push(schedule);carry(r,['id','name','time_zone','schedule_layers','final_schedule'])
    for(const o of overrides) carry(o,['id','user','start','end','schedule_id'])
  }
  const direct:DirectPolicy[]=[]
  for(const r of policies) {
    if(mixedSource(r.data)) {
      const covered=services.filter(s=>s.data.escalation_policy?.id===r.id), ids=covered.map(s=>nativeId(s.id))
      const names=covered.map(s=>s.data.name).join(', ')||'its services'
      const rota=schedules.some(s=>scheduleServices(s).some(id=>ids.includes(id)))
      retain(r,`“${r.data.name||r.id}” pages a rota and a named person. An Oncall policy pages one rota, so this policy did not come in. `+
        `Until you set one, ${rota?`an alert on ${names} pages only whoever is on the rota, once`:`no imported rota covers ${names}`}. `+
        `By hand: under On call, ${rota?'edit that rota':'create a rota'}, choose Different backup order and add the person as backup, who is then paged second. Then set the waits for ${names} under Paging policy on the rota’s page.`)
      continue
    }
    if(directSource(r.data)) {
      const policy=directPolicy(r,services,policies,memberIds,state,actor.id,at)
      direct.push(add(state.scheduleRecords??=[],policy) as DirectPolicy)
      carry(r,['id','services','escalation_rules','num_loops'])
      note(r,'escalation_rules','Direct escalation remains paused. Review each assignment before enabling it.')
      continue
    }
    const steps=r.data.escalation_rules, serviceIds=services.filter(s=>s.data.escalation_policy?.id===r.id).map(s=>nativeId(s.id))
    const rota=schedules.find(s=>s.id===nativeId(steps?.[0]?.targets?.[0]?.id))
    if(!rota || !serviceIds.length || !Array.isArray(steps) || ![1,2].includes(steps.length) || r.data.num_loops!==0 ||
      steps.some(s=>s.targets?.length!==1 || s.targets[0].type!=='schedule_reference' || nativeId(s.targets[0].id)!==rota.id ||
        s.escalation_rule_assignment_strategy || !Number.isSafeInteger(s.escalation_delay_in_minutes) || s.escalation_delay_in_minutes<1 || s.escalation_delay_in_minutes>1440)){
      retain(r,'Native policies require one or two positive delays to the same rota, without loops or assignment strategies');continue
    }
    escalations.push(validatePolicy({id:nativeId(r.id),service:serviceIds[0],services:serviceIds,revision:1,scheduleId:rota.id,
      primaryWaitSeconds:steps[0].escalation_delay_in_minutes*60,backupWaitSeconds:(steps[1]??steps[0]).escalation_delay_in_minutes*60,
      secondStep:steps.length===2?'primary':'none',maxAttempts:1,retrySeconds:10},rota))
    if(steps.some(s=>s.id)) note(r,'escalation_rules[].id','Native delays belong to the policy. Per-step IDs stay in the saved record.')
    carry(r,['id','escalation_rules','num_loops'])
  }
  for(const r of of('maintenance_windows')) {
    const m=r.data,owner=members.get(m.created_by?.id),serviceIds=(m.services??[]).map((s:any)=>nativeId(s.id))
    if(!owner?.active || !['admin','responder'].includes(owner.role) || !serviceIds.length ||
      serviceIds.some((id:string)=>state.policies.some(p=>p.service===id&&p.severity==='*'))) {
      retain(r,'Needs an active queue owner and a free all-severity suppression selector on each service');continue
    }
    for(const service of serviceIds) add(state.policies,{id:nativeId(r.id)+':'+service,version:1,service,severity:'*',action:'suppress',owner:owner.id,
      reason:m.description,suppressionWindow:{start:new Date(m.start_time).toISOString(),end:new Date(m.end_time).toISOString()}})
    carry(r,['id','description','start_time','end_time','services','created_by'])
  }
  for(const r of of('incidents')) {
    const i=r.data,stage=incidentStates.get(i.status)
    if(!stage) {retain(r,'Unknown incident status');continue}
    if(stage==='resolved' && !i.html_url) {retain(r,'Resolved incident lacks a source evidence link required by Oncall');continue}
    const assigned=(i.assignments??[]).map((a:any)=>members.get(a.assignee?.id)?.id)
    if(assigned.some((id:unknown)=>!id)) fail('Unknown incident assignee on '+r.id)
    if(i.assignments?.some((a:any)=>a.at)) note(r,'assignments[].at','Native responders retain identity. Individual assignment times stay in the saved record.')
    if(assigned.length>1) note(r,'assignments','Multiple assignees carried as responders. Single assignee left empty.')
    const incident:Incident={id:nativeId(r.id),service:nativeId(i.service?.id),title:i.title,state:stage,urgency:i.urgency,severity:'info',
      commander:null,assignee:assigned.length===1?assigned[0]:null,responders:assigned,revision:1,createdAt:i.created_at,
      timeline:[],alerts:[],actions:[],runbook:[],review:'',recovery:stage==='resolved'?i.html_url:''}
    for(const log of of('log_entries').filter(l=>(l.data._pdParent?.id??l.data.incident?.id)===r.id)) {
      const l=log.data, author=l.agent?.type==='user_reference'&&members.get(l.agent.id)
      if(!author){retain(log,'Source actor has no matching workspace profile. Original attribution retained in the journal.');continue}
      incident.timeline.push({id:nativeId(log.id),actor:author.id,at:l.created_at,kind:l.type,text:l.note??l.channel?.summary??l.summary??l.type})
      carry(log,['id','agent','created_at','incident','note','summary','contexts'])
      if(l.contexts) note(log,'contexts','External context URLs retained as references only. Attachment bytes were not supplied.')
    }
    if(stage==='resolved')note(r,'html_url','Source incident link used as recovery evidence. Link contents are not copied.')
    incident.timeline.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
    add(state.incidents,incident);carry(r,['id','title','status','urgency','service','assignments','created_at',...(stage==='resolved'?['html_url']:[])])
  }
  for(const r of of('business_services')) {
    const v=r.data,team=state.teams?.find(t=>t.id===nativeId(v.team?.id)),owners=users.filter(u=>u.data.email===v.point_of_contact || u.data.name===v.point_of_contact)
    const owner=owners.length===1?members.get(owners[0].id):null
    const links=of('relationships').filter(l=>l.data.dependent_service?.id===r.id && l.data.dependent_service.type==='business_service_reference')
    if(!owner?.active || !['admin','responder'].includes(owner.role) || !team || !links.length || links.some(l=>l.data.supporting_service?.type!=='technical_service_reference')){
      retain(r,'Requires an unambiguous communications owner, owning team and exported technical dependencies');continue
    }
    const subs=of('subscribers').filter(s=>s.data._pdParent?.id===r.id)
    const service=add(state.businessServices??=[],{id:nativeId(r.id),name:v.name,owningTeam:team.name,communicationsOwner:owner.id,
      supporting:links.map(l=>nativeId(l.data.supporting_service.id)),audience:[] as string[],highUrgencyImpact:false,active:true,revision:1,
      derived:'operational',impactRevision:0,override:null,subscriptions:[],notices:[]} as NonNullable<State['businessServices']>[number])
    for(const s of subs) {
      const person=members.get(s.data.subscriber_id)
      if(s.data.subscriber_type!=='user'||!person){retain(s,'Group or missing subscriber cannot be expanded into individual consent');continue}
      if(person.active) service.audience.push(person.id)
      service.subscriptions.push({member:person.id,active:person.active,channel:'email',by:actor.id,at})
      note(s,'subscriber_type',person.active?'Subscribed without confirmation. Source has no channel; native email is record only.':'Inactive person. Subscription retained inactive.')
      carry(s,['subscriber_id','subscriber_type'])
    }
    service.derived=derivedStatus(state,service)
    for(const link of links) carry(link,['id','supporting_service','dependent_service'])
    carry(r,['id','name','team','point_of_contact'])
  }
  for(const r of rows) if(!processed.has(r)) retain(r,r.kind==='integrations'?'Integration definition stays in Move in. Original credentials and inbound endpoints do not transfer.':'No equivalent workspace record or its parent could not be adopted. Source retained in the journal.')
  validateArchive(state)
  return {schedules,escalations,memberIds,receipt:{applied,differences,...(direct.length?{directPolicies:direct}:{}),source:records.length}}
}
