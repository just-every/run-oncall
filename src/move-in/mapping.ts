import {emailSettings} from './email-settings'
import {addressRanges} from './address-match'
import {pagerdutyContacts,pagerdutyEvidence} from './pagerduty-mapping'
import {mappingPayload,importedContacts,opsFamily} from './vendor-formats'
import { compare, crossesOffsetChange } from './equivalence';
import type { ImportMapping, SourceRecord, MappingResult } from '../modules/import-kit/src/types'
import { validateSchedule } from '../family/response-operations/schedules'
import { mailbox, mapSchedule, type Mapped } from './rotations'
import type { Vendor } from './source'
import {pagerdutyLeaves} from './pagerduty-source'

// Existing saved records keep their mapping version when review details change.
export const MOVE_IN_MAPPING_VERSION='oncall-move-in-3'
type MappingRecord=Pick<SourceRecord,'kind'|'sourceId'|'payload'|'location'>
// Parser bindings are private working metadata, never extra provider fields or
// rotation rules. The original record and field pointers remain in custody.
const withoutBindings=(value:any):any=>Array.isArray(value)?value.map(withoutBindings):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>!key.startsWith('_pd')).map(([key,child])=>[key,withoutBindings(child)])):value
function payload(vendor:Vendor,kind:string,raw:any) {
 const value=vendor==='pagerduty'?withoutBindings(raw):raw
 if(vendor==='pagerduty'&&kind==='users') {
  if(raw._pdContacts)value.contact_methods=raw._pdContacts.map(withoutBindings)
  if(raw._pdNotifications)value.notification_rules=raw._pdNotifications.map(withoutBindings)
 }
 return mappingPayload(vendor,kind,value)
}

/** Field decisions live in the ordinary saved plan, alongside object decisions.
 * Extra properties survive the shared kit unchanged; Business diagnostics also
 * carry the full pointer and the disposition/reason/receiving-place sentence. */
function fieldDecisions(record:MappingRecord,result:MappingResult,emails:Map<string,string>,schedule?:Mapped) {
 const raw=record.payload as any,clean=withoutBindings(raw)
 const base=record.location.pointer??''
 const leaves=raw._pdFields?[...raw._pdFields.map((pointer:string)=>{
  const suffix=pointer.slice(base.length),path=suffix?suffix.slice(1).split('/').map(part=>part.replaceAll('~1','/').replaceAll('~0','~')):[]
  const original=path.length?path.reduce((value:any,key:string)=>value[key],raw):raw._pdRootEmpty?{}:clean
  return {pointer,path,original}
 }),...(raw._pdEnvelope??[]).map(([pointer,original]:any[])=>({pointer,path:null,original}))]:pagerdutyLeaves(clean,base)
 const target=result.effects[0],held='Import journal',parent=raw._pdParent
 // Use the selected rotation's native validity to find its original layer.
 // A converted historical layer has a finite end, while the primary in a
 // multi-layer conversion is open. A single converted layer may be finite.
 const validity=schedule?.schedule
 const primary=validity&&target&&Array.isArray(clean.schedule_layers)?clean.schedule_layers.findIndex((layer:any)=>
  Date.parse(layer.start)===Date.parse(validity.validFrom)&&
  (layer.end?Date.parse(layer.end):null)===(validity.validUntil?Date.parse(validity.validUntil):null)):undefined
 return leaves.map((leaf:any)=>{
  const path=leaf.path as string[]|null,field=path?.join('.')??'',first=path?.[0]
  let disposition='retained-only',reason='No native mapping.',receiving=held
  const mapped=(place:string,why='Paused; no access or send authority.')=>{disposition='mapped';receiving=place;reason=why}
  if(path===null){reason='Export provenance only.'}
  else if(result.rejection){disposition='refused';reason='Whole object refused; see its rejection.'}
  else if(record.kind==='users'&&target) {
   if(['id','name','email'].includes(first!))mapped(`Paused user.${first==='id'?'sourceId':first}`)
  } else if(record.kind==='contact_methods'&&parent) {
   const contact=pagerdutyContacts({contact_methods:[clean]}),number=contact.contacts[0]?.number
   if(number&&['country_code','address'].includes(first!)){disposition='lossy';receiving=`Paused user ${emails.get(parent.id)??parent.id}.contacts`;reason='Country code and national digits form unverified E.164; incumbent verification, enabled state and two-route coverage do not transfer.'}
   else reason=number?'Contact metadata/verification does not transfer.':'Contact cannot convert; see its parent person’s contact difference.'
  } else if(record.kind==='overrides') {
   if(['id','start','end'].includes(first!)||field==='user.id')mapped(`Paused schedule ${parent?.id??clean.schedule_id??clean._parent?.id??'named in the export'}.overrides`)
  } else if(record.kind==='schedules'&&target) {
   if(['id','name','time_zone'].includes(first!))mapped(`Paused schedule.${({id:'id',name:'name',time_zone:'timezone'} as Record<string,string>)[first!]}`)
   else if(first==='schedule_layers'&&path) {
    const [,index]=path,layerField=path.slice(2).join('.')
    if(Number(index)===primary) {
     if(['start','end','rotation_virtual_start','rotation_turn_length_seconds'].includes(layerField)||/^users\.\d+\.user\.id$/.test(layerField))
      mapped('Paused schedule.primary / validity','The complete accepted layer is converted; no partial rotation or backup coverage is inferred.')
    } else if(index!==undefined&&schedule?.history.length) {
     const layer=clean.schedule_layers[Number(index)]
     const historyReason='Ended layer history only. No rotation or member coverage is carried forward.'
     const historyLabel=layer.name!=null?'name':layer.id!=null?'id':undefined
     if(['start','end'].includes(layerField)||layerField===historyLabel)
      mapped('Paused schedule history',historyReason)
     else reason=historyReason
    }
   }
   else if(first==='final_schedule')reason='Saved coverage comparison evidence, scoped only to the supplied window; no live delivery proof.'
  } else if(record.kind==='escalation_policies'&&target) {
   if(first==='id'||first==='name')mapped(`Paused policy.${first==='id'?'sourceId':'name'}`)
   else if(/^escalation_rules\.\d+\.(?:escalation_delay_in_minutes|targets\.\d+\.id)$/.test(field)) {
    mapped('Paused policy.steps')
    if(leaf.original===0&&field.endsWith('escalation_delay_in_minutes')){disposition='lossy';reason='Immediate first notification becomes one minute in the paused policy; this is not equivalent.'}
   }
  } else if(record.kind==='integrations'&&target) {
   if(['id','type'].includes(first!))mapped(`Inactive integration.${first==='id'?'sourceId':'kind'}`)
   else if(field==='service.id')mapped('Inactive integration.serviceSource')
   else if(target.value&&typeof target.value==='object'&&!Array.isArray(target.value)&&(target.value as any).emailSettings&&['email_incident_creation','email_filter_mode','email_parsing_fallback','email_parsers','email_filters'].includes(first!)) {
    mapped('Inactive integration.emailSettings')
    const difference=(result.unmapped??[]).find(note=>note.field===field||note.field===first||field.startsWith(note.field+'.'))
    if(difference){disposition='lossy';reason=difference.reason}
   }
  }
  if(disposition==='retained-only'&&path!==null) {
   const difference=(result.unmapped??[]).find(note=>note.field===field||note.field===first||field.startsWith(note.field+'.'))
   if(difference)reason=`Not converted; see “${difference.field}” difference.`
  }
  return {field:leaf.pointer,sourceId:record.sourceId,kind:record.kind,disposition,receiving,original:leaf.original,reason:`${disposition}: ${reason} Receiving place: ${receiving}.`}
 })
}
export function mapping(vendor:Vendor,source:{records:MappingRecord[]},now:number):ImportMapping {
 // Base counts identical repeats, but dependent records (e.g. overrides)
 // must see each source identity once to avoid publishing it twice.
 if(vendor==='opsgenie') {
  const seen=new Set<string>()
  source={records:source.records.filter(row=>{
   const key=JSON.stringify([row.kind,row.sourceId])
   if(seen.has(key))return false
   seen.add(key)
   return true
  })}
 }
 source={records:source.records.map(row=>({...row,payload:payload(vendor,row.kind,row.payload)}))}
 const emails=new Map<string,string>()
 for(const row of source.records.filter(r=>r.kind==='users')) {
  const user=row.payload as any
  try {const email=mailbox(user.email??user.username);emails.set(String(user.id),email);emails.set(email,email)}catch{}
 }
 const scheduleRows=source.records.filter(r=>r.kind==='schedules')
 const schedules=new Map<string,Mapped>(),errors=new Map<string,string>()
 // A schedule keeps every reason it is refused: an override's own refusal is added beside the schedule's, never in its place.
 const refuse=(id:string,why:string)=>errors.set(id,errors.has(id)?`${errors.get(id)}; ${why}`:why)
 for(const row of scheduleRows) {
  try {schedules.set(row.sourceId,mapSchedule(vendor,row.payload,emails,now))}catch(e){refuse(row.sourceId,(e as Error).message)}
 }
 const rawRotation=new Map<string,any>(scheduleRows.map(r=>[r.sourceId,((r.payload as any).rotations??[])[0]]))
 const scheduleName=(id:string)=>(scheduleRows.find(r=>r.sourceId===id)?.payload as any)?.name??id
 // A saved override list names no schedule unless the file adds it beside the list; then it belongs to the bundle's only schedule, and with several it is unknown.
 const parentOf=(input:any)=>{const id=input.scheduleId??input.schedule_id??input._parent?.id;return id!==undefined?String(id):scheduleRows.length===1?scheduleRows[0].sourceId:undefined}
 const overrideErrors=new Map<string,string>(),place=(record:MappingRecord)=>record.location.pointer??record.sourceId
 for(const row of source.records.filter(r=>r.kind==='overrides')) {
  const input=row.payload as any,alias=input.alias??input.id,id=parentOf(input)
  if(id===undefined) {
   overrideErrors.set(place(row),`it names no schedule and the export holds ${scheduleRows.length} schedules; save the overrides list with ${opsFamily(vendor)?'scheduleId':'schedule_id'} beside it`)
   // Any of them may be the schedule it changes, so none can claim its coverage during the override.
   for(const other of scheduleRows)refuse(other.sourceId,`Override ${alias} names no schedule, so coverage during it is unknown`)
   continue
  }
  try {
   const allowed=['id','alias','scheduleId','schedule_id','_parent','user','participants','rotations','startDate','endDate','start','end','type','self']
   const unknown=Object.keys(input).filter(k=>!allowed.includes(k));if(unknown.length)throw Error(`unknown fields ${unknown.join(', ')}`)
   const refs=opsFamily(vendor)?input.user??input.participants?.[0]:input.user
   if(opsFamily(vendor)&&input.participants&&input.participants.length!==1)throw Error('multiple override participants')
   if(refs?.type&&!['user','user_reference'].includes(refs.type))throw Error(`override recipient ${refs.type} cannot map (teams and escalations are unsupported)`)
   // An Opsgenie override may name the rotations it covers; Oncall maps exactly one, so it must be that one.
   const named=(input.rotations??[]) as any[],own=rawRotation.get(id)
   if(named.some(r=>r.id!=null?r.id!==own?.id:!r.name||r.name!==own?.name))throw Error(`override covers rotation ${named.map(r=>r.name??r.id).join(', ')}, which is not the one rotation mapped`)
   const member=refs?.username?mailbox(refs.username):emails.get(String(refs?.id))
   if(!member||!emails.has(member))throw Error(`override user ${refs?.username??refs?.id??'(none)'} is not among the exported users; Oncall never invents a responder`)
   const override={id:String(alias),role:'primary',start:new Date(input.startDate??input.start).toISOString(),end:new Date(input.endDate??input.end).toISOString(),member}
   const mapped=schedules.get(id)
   if(!mapped){overrideErrors.set(place(row),scheduleRows.some(r=>r.sourceId===id)?`its schedule ${scheduleName(id)} is refused: ${errors.get(id)}`:`schedule ${id} is not in the export`);continue}
   mapped.schedule=validateSchedule({...mapped.schedule,overrides:[...mapped.schedule.overrides,override]})
  }catch(e){overrideErrors.set(place(row),(e as Error).message);refuse(id,`Override ${alias}: ${(e as Error).message}`)}
 }
 const equivalence=new Map<string,any>()
 for(const row of source.records.filter(r=>r.kind==='schedules')) {
  if(errors.has(row.sourceId))continue
  const raw=row.payload as any, timeline=opsFamily(vendor)?source.records.find(r=>r.kind==='timelines'&&String((r.payload as any)._parent?.id)===row.sourceId)?.payload:raw.final_schedule
  try {
   const mapped=schedules.get(row.sourceId)!,result=compare(mapped.schedule,vendor,timeline,emails)
   if(mapped.zone) {
    const refuse=(why:string)=>{throw Error(`${mapped.zone!.layer}: fixed-second turns in ${mapped.zone!.zone} need incumbent DST equivalence evidence; calendar-day conversion refused (${why})`)}
    if(result.status==='not-supplied')refuse('no final timeline supplied')
    if(result.status==='differences')refuse(`timeline differs: ${result.differences.slice(0,3).join('; ')}`)
    if(!crossesOffsetChange(mapped.zone.zone,result.from!,result.to!))refuse(`the supplied timeline ${result.from} to ${result.to} has no UTC-offset change in ${mapped.zone.zone}`)
   }
   equivalence.set(row.sourceId,result)
  }catch(e){errors.set(row.sourceId,`Timeline equivalence: ${(e as Error).message}`)}
 }
 const effect=(kind:string,id:string,value:any):MappingResult=>({effects:[{targetKind:kind,targetId:id,value:{...value,paused:true,paging:false,login:false}}]})
 const adapter:ImportMapping={version:MOVE_IN_MAPPING_VERSION,map(record){
  const value=payload(vendor,record.kind,record.payload),label=value?.fullName??value?.name??value?.summary??value?.username??value?.email??(record.kind==='overrides'?value?.alias:undefined)??record.sourceId
  try {
   if(record.kind==='users') {
    const email=mailbox(value.email??value.username)
    const result=effect('user',email,{id:email,name:value.fullName??value.name??email,email,sourceId:record.sourceId,...(vendor==='pagerduty'?{contacts:pagerdutyContacts(value).contacts}:['splunk','jsm','betterstack'].includes(vendor)?{contacts:importedContacts(value)}:{})})
    const represented=['id','email','username','name','fullName']
    if(vendor==='opsgenie') {
     const profile=Object.fromEntries(['blocked','verified','role','timeZone','locale','createdAt']
      .filter(field=>value[field]!==undefined).map(field=>[field,value[field]]))
     // These describe the incumbent account, never an Oncall authentication
     // decision. The kit disallows active flags on effects.
     const {verified,...fields}=profile
     Object.assign(result.effects[0].value as object,{opsgenieProfile:{...fields,...typeof verified==='boolean'?{emailVerification:verified?'verified':'unverified'}:{}}})
     represented.push(...Object.keys(fields),...(typeof verified==='boolean'?['verified']:[]))
    }
    result.unmapped=Object.keys(value).filter(k=>!represented.includes(k)).flatMap(field=>Array.isArray(value[field])?value[field].map((rule:any,i:number)=>({field:field+'.'+i,reason:`User ${label} rule ${rule.name??rule.id??i}: retained only; no delivery or access is activated`})): [{field,reason:`User ${label}: profile/contact/notification rule is retained only; no delivery or access is activated`}])
    if(['splunk','jsm','betterstack'].includes(vendor))for(const contact of importedContacts(value))result.unmapped!.push({field:'phone_numbers',reason:`Contact ${contact.number}: E.164 retained, unverified; number is unlisted for paging until a maintained country list and verification establish coverage; does not meet two-route coverage. No paging route is created.`})
    if(vendor==='opsgenie')result.unmapped!.push({field:'workspace membership',reason:'The Opsgenie person is available as a paused profile. The export does not grant an active Oncall workspace membership, sign-in or paging.'})
    if(vendor==='pagerduty')result.unmapped!.push(...pagerdutyContacts(value).unmapped)
    return result
   }
   if(record.kind==='integrations') {
    // Keep personal labels in erasable journal custody, not in a new native identity.
    const id=record.sourceId,kind=value.type??value.kind??'unknown'
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id)||typeof kind!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(kind))throw Error('integration identifier or kind cannot be represented safely; original retained for resolution')
    const email=emailSettings(vendor,value)
    if(email)return {...effect('integration',`${vendor}:${id}`,{sourceId:id,vendor,kind,provider:'email',active:false,emailSettings:email,...(vendor==='pagerduty'&&(value._service??value.service)?{serviceSource:{namespace:vendor,kind:'services',sourceId:String((value._service??value.service).id)}}:{})}),unmapped:email.differences.map(d=>({field:d.field,reason:`Integration ${label} (${id}): ${d.reason}`,original:d.original}))}
    const provider=vendor==='splunk'&&kind==='REST'?'splunk':(vendor==='jsm'||vendor==='opsgenie')&&kind==='API'?'opsgenie':vendor==='pagerduty'&&['generic_events_api_inbound_integration','events_api_v1_inbound_integration','events_api_v2_inbound_integration'].includes(kind)?'pagerduty':null
    if(vendor==='pagerduty'&&!provider)return {effects:[],rejection:kind==='email_inbound_integration'
     ?`Integration ${label} (${id}, ${kind}): email receiving modes and rules are not imported; recreate and review the email receiving mode. Original retained; no delivery is activated.`
     :`Integration ${label} (${id}, ${kind}): vendor-hosted or unsupported integration; recreate it as the matching Oncall source or use the generic webhook and change its URL. Original retained; no endpoint is activated.`}
    return {...effect('integration',`${vendor}:${id}`,{sourceId:id,vendor,kind,provider,active:false,incumbentKey:'not supplied',...(vendor==='pagerduty'&&value._service?{serviceSource:{namespace:vendor,kind:'services',sourceId:String(value._service.id)}}:{})}),unmapped:[{field:'integration',reason:`Inactive ${kind} integration ${id}; incumbent key: not supplied. No endpoint or send authority is activated. Original settings and labels remain in the journal.`}]}
   }
   if(record.kind==='integration_actions'&&vendor==='opsgenie')return {effects:[],unmapped:[{field:'integration_actions',reason:'Saved actions are reviewed with their parent email integration; originals remain in import custody.'}]}
   if(vendor==='pagerduty'&&['contact_methods','notification_rules'].includes(record.kind))return {effects:[],unmapped:[{field:record.kind,reason:record.kind==='contact_methods'?'Separate contact details are reviewed with their exported parent person. Only supported E.164 values become unverified paused contacts; no verification or delivery authority transfers.':'Notification rules stay source evidence only; recreate high/low urgency rules after verifying native destinations. No delivery is activated.'}]}
   if(record.kind==='schedules') {
    if(errors.has(record.sourceId))throw Error(errors.get(record.sourceId))
    const mapped=schedules.get(record.sourceId);if(!mapped)throw Error('missing rotation definitions')
    return {...effect('schedule',mapped.schedule.id,{schedule:mapped.schedule,sourceId:record.sourceId,equivalence:equivalence.get(record.sourceId),...mapped.history.length?{history:mapped.history}:{}}),unmapped:[...mapped.unmapped]}
   }
   if(record.kind==='timelines')return {effects:[],unmapped:[{field:'timeline',reason:'Retained final timeline is compared with every model/source boundary; no delivery is inferred.'}]}
   if(record.kind==='overrides') {
    const id=parentOf(value)
    if(overrideErrors.has(place(record)))throw Error(overrideErrors.get(place(record)))
    if(errors.has(id!))throw Error(`its schedule ${scheduleName(id!)} is refused: ${errors.get(id!)}`)
    return {effects:[],unmapped:[{field:'override',reason:`${label}: represented in the complete paused schedule; retained here as source evidence`}]}
   }
   if(['escalations','escalation_policies'].includes(record.kind)&&['opsgenie','pagerduty','jsm'].includes(vendor)) {
    const steps=value.rules??value.escalation_rules
    if(!Array.isArray(steps)||!steps.length||steps.length>2)throw Error(`Policy ${label}: missing or more than two steps`)
    if((value.repeat?.count??value.num_loops??0)!==0||value.repeatEnabled)throw Error(`Policy ${label}: repeats are unsupported`)
    const differences:{field:string;reason:string}[]=[]
    const normalized=steps.map((step:any,index:number)=>{
     if(step.condition&&step.condition!=='if-not-acked')throw Error(`Policy ${label} step ${index+1}: notification condition ${step.condition}`)
     if(step.timeRestriction||step.restrictions?.length)throw Error(`Policy ${label} step ${index+1}: time restrictions`)
     const targets=step.targets??[step.recipient]
     if(targets.length!==1||!targets[0])throw Error(`Policy ${label} step ${index+1}: simultaneous or missing recipients`)
     const target=targets[0],scheduleId=target.id
     if(!['schedule','schedule_reference'].includes(target.type)||!schedules.has(scheduleId)||errors.has(scheduleId))throw Error(`Policy ${label} step ${index+1}: direct user, nested or unmapped schedule ${scheduleId}`)
     const minutes=step.escalation_delay_in_minutes??step.delay?.timeAmount
     if(step.delay&&step.delay.timeUnit!=='minutes')throw Error(`Policy ${label} step ${index+1}: unsupported delay unit`)
     if(!Number.isSafeInteger(minutes)||minutes<0||(minutes===0&&index!==0))throw Error(`Policy ${label} step ${index+1}: delay must be a whole number of at least 1 minute after the first step`)
     if(minutes===0)differences.push({field:'rules.0.delay',reason:`Policy ${label}: immediate first notification (0 minutes) is mapped to 1 minute in the paused policy. This changes timing; it is not equivalent. The original remains in the journal. No policy is activated and paging stays OFF.`})
     const allowed=['id','condition','recipient','targets','delay','escalation_delay_in_minutes','notifyType','timeRestriction','restrictions']
     const unknown=Object.keys(step).filter(k=>!allowed.includes(k));if(unknown.length)throw Error(`Policy ${label} step ${index+1}: unmapped rules ${unknown.join(', ')}`)
     if(step.notifyType&&step.notifyType!=='default')throw Error(`Policy ${label} step ${index+1}: notifyType ${step.notifyType}`)
     return {scheduleId:`${vendor}:${scheduleId}`,delayMinutes:Math.max(1,minutes),condition:'if-not-acked'}
    })
    const result=effect('policy',`${vendor}:${record.sourceId}`,{name:label,steps:normalized,sourceId:record.sourceId,...(vendor==='pagerduty'?{serviceSources:source.records.filter(row=>row.kind==='services'&&String((row.payload as any).escalation_policy?.id)===record.sourceId).map(row=>({namespace:vendor,sourceId:row.sourceId,name:(row.payload as any).name??row.sourceId,policyId:`${vendor}:${record.sourceId}`}))}:{})})
    result.unmapped=[...differences,...Object.keys(value).filter(k=>!['id','name','rules','escalation_rules','num_loops','repeat','repeatEnabled'].includes(k)).map(field=>({field,reason:`Policy ${label}: metadata is retained only, not an active rule`}))]
    return result
   }
   if(vendor==='opsgenie') {
    const why:Record<string,string>={
     teams:'team role and membership are retained without granting workspace or team access',
     team_members:'team membership is retained as source evidence; no Oncall team permission is granted',
     services:'service ownership and settings need a native Oncall service binding',
     alerts:'Opsgenie alert history does not create a live Oncall alert or start paging',
     incidents:'Opsgenie incident history does not create a live Oncall incident or customer update',
     incident_logs:'incident log events, including deletion, stay in the journal without reconstructing missing incident records',
     incident_notes:'original text, author and timestamp stay in the journal; there is no native imported timeline entry',
     alert_attachments:'the list response contains attachment metadata only; no binary file was supplied or downloaded',
    }
    if(why[record.kind])return {effects:[],rejection:`${record.kind} ${label} (${record.sourceId}): ${why[record.kind]}. Original retained in the journal.`}
   }
   if(vendor==='pagerduty'){const evidence=pagerdutyEvidence(record.kind,record.sourceId,value);if(evidence)return evidence}
   return {effects:[],rejection:`${record.kind} ${label}: unsupported object; original retained in the provenance journal for resolution (teams, services, finite calendar events, historical incidents/timelines, repeat settings, routes and rules are not activated)`}
  }catch(error){return {effects:[],rejection:`${record.kind} ${label}: ${(error as Error).message}`}}
 }}
 // Related foreign user references remain erasable even when the object itself cannot be converted.
 return {version:adapter.version,map(record){
  const result=adapter.map(record)
  if(['pagerduty','splunk','jsm','betterstack'].includes(vendor)) {
   const related=new Set<string>()
   const visit=(value:unknown):void=>{if(typeof value==='string'){if(emails.has(value))related.add(emails.get(value)!);if(vendor==='pagerduty'&&value.includes('@'))for(const email of new Set(emails.values()))if(addressRanges(value,email).length)related.add(email)}else if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')Object.values(value).forEach(visit)}
   visit(record.payload)
   if(related.size)(result.unmapped??=[]).push({field:'related-users',reason:`Retained source references: ${[...related].join(', ')}. No login or paging authority is granted.`})
  }
  if(vendor==='pagerduty')(result.unmapped??=[]).push(...fieldDecisions(record,result,emails,record.kind==='schedules'?schedules.get(record.sourceId):undefined))
  return result
 }}
}
