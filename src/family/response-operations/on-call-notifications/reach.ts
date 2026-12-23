import type {Bindings} from '../../../auth.server'
import {ownerAddress,pagingMailMode} from '../../../mail.server.mjs'
import type {Schedule} from '../schedules.ts'
import type {State} from '../domain.ts'
import {directPolicies} from '../../../schedule-coordination/direct.ts'
import {businessRefusal,mailbox,relayAllows} from './business-email'
import {textRelay} from '../../../paging/text-relay'
import {verifiedOwner} from './email'
import {activeOwner} from './eligibility'
import {cannotCall,noMailSender,noTextSender} from './unsent'
import {notificationRulesKind,notificationRulesRecord,type NotificationRules} from './rules'

export type Reach={member:string;ok:boolean;reason:string}
const roles=['admin','responder']

const ownerMember=async(db:D1Database,env:Bindings)=>(await db.prepare(activeOwner).bind(ownerAddress(env)??'').first<{member_id:string}>())?.member_id??null

/** Whether the engine could deliver a page of this urgency to this person today, by any of their rules or by one named rule.
 * `ask` is false for a caller that must contact nobody: the mail relay then gives no answer of its own. */
export async function reach(db:D1Database,env:Bindings,state:State,id:string,urgency:'high'|'low'='high',{ask=true,rule,owner:known}:{ask?:boolean;rule?:string;owner?:string|null}={}):Promise<Reach> {
  const no=(reason:string)=>({member:id,ok:false,reason})
  const m=state.members.find(x=>x.id===id)
  if(!m||!m.active||m.erased||m.machine||!roles.includes(m.role))return no('not an active responder or administrator')
  const row=notificationRulesRecord(state,id),data=row?.active?row.data as NotificationRules:{contacts:[],rules:[]}
  const high=data.rules.filter(r=>r.urgency===urgency&&(!rule||r.id===rule))
  const live=high.filter(r=>r.enabled!==false)
  if(!live.length)return no(high.length?'held: only the person can turn their rules on':`no ${urgency}-urgency notification rule`)
  const mode=pagingMailMode(env),owner=known===undefined?await ownerMember(db,env):known
  const isOwner=owner===id
  let why='no deliverable channel'
  for(const r of live) {
    const c=data.contacts.find(x=>x.id===r.contact)
    if(!c)continue
    if(c.type==='phone'){why=cannotCall;continue}
    if(c.type==='sms'){if(isOwner&&textRelay(env))return {member:id,ok:true,reason:'text to the owner'};why=isOwner?noTextSender:'text is for the installation owner only; add an email rule';continue}
    if(!mode){why=noMailSender;continue}
    if(mode==='owner'&&!(isOwner&&c.address.trim().toLowerCase()===ownerAddress(env))){why='owner-only mail: not sent to anyone else';continue}
    if(mode==='owner'&&!(await verifiedOwner(db,env))?.verified){why='owner mailbox verification required';continue}
    if(mode==='team'){
      const address=mailbox(c.address)
      if(!address){why='invalid email address';continue}
      const refusal=await businessRefusal(db,env,id,address,r.id,row!.revision)
      if(refusal){why=refusal;continue}
      if(ask&&!await relayAllows(env,address)){why='Business email permission unavailable';continue}
    }
    return {member:id,ok:true,reason:'email'}
  }
  return no(why)
}

/** Why each of a person's live rules cannot send today, or null when it can. `set` asks about rules that are not saved yet. */
export async function ruleDelivery(db:D1Database,env:Bindings,state:State,id:string,set?:NotificationRules) {
  const row=notificationRulesRecord(state,id),data=set??(row?.active?row.data as NotificationRules:null)
  if(!data)return {}
  const asked=set?{...state,scheduleRecords:[...(state.scheduleRecords??[]).filter(r=>r!==row),{...row,id:'notification-rules:'+id,kind:notificationRulesKind,member:id,active:true,revision:row?.revision??0,at:row?.at??'',data:set}]}:state
  const owner=await ownerMember(db,env)
  return Object.fromEntries(await Promise.all(data.rules.filter(r=>r.enabled!==false).map(async r=>{
    const known=await reach(db,env,asked as State,id,r.urgency,{ask:false,rule:r.id,owner})
    return [r.id,known.ok?null:known.reason] as const
  })))
}

/** People a new high-urgency alert may need who cannot be paged today: everyone on a rota or a direct escalation, and everyone who saved a rule for it. */
export async function unreachable(db:D1Database,env:Bindings,state:State,schedules:Schedule[],now:number) {
  const named=JSON.stringify([schedules.filter(s=>!s.validUntil||Date.parse(s.validUntil)>now),directPolicies(state).filter(p=>p.active)])
  const owner=await ownerMember(db,env)
  const people=state.members.filter(m=>m.active&&!m.erased&&!m.machine&&roles.includes(m.role)).map(m=>{
    const row=notificationRulesRecord(state,m.id)
    return {m,onRota:named.includes(JSON.stringify(m.id)),saved:!!(row?.data as NotificationRules|undefined)?.rules.some(r=>r.urgency==='high')}
  }).filter(p=>p.onRota||p.saved)
  const answers=await Promise.all(people.map(async p=>({name:p.m.name,onRota:p.onRota,...await reach(db,env,state,p.m.id,'high',{ask:false,owner})})))
  return answers.filter(p=>!p.ok).map(({ok:_,...p})=>p)
}
