import type {Bindings} from '../../../auth.server'
import {ownerAddress,pagingMailMode} from '../../../mail.server.mjs'
import type {State} from '../domain.ts'
import {businessRefusal,mailbox,relayAllows} from './business-email'
import {textRelay} from '../../../paging/text-relay'
import {verifiedOwner} from './email'
import {activeOwner} from './eligibility'
import {notificationRulesRecord,type NotificationRules} from './rules'

export type Reach={member:string;ok:boolean;reason:string}
const roles=['admin','responder']

/** Whether the engine could deliver a page of this urgency to this person today, by any of their rules or by one named rule.
 * `ask` is false for a caller that must contact nobody: the mail relay then gives no answer of its own. */
export async function reach(db:D1Database,env:Bindings,state:State,id:string,urgency:'high'|'low'='high',{ask=true,rule}:{ask?:boolean;rule?:string}={}):Promise<Reach> {
  const no=(reason:string)=>({member:id,ok:false,reason})
  const m=state.members.find(x=>x.id===id)
  if(!m||!m.active||m.erased||m.machine||!roles.includes(m.role))return no('not an active responder or administrator')
  const row=notificationRulesRecord(state,id),data=row?.active?row.data as NotificationRules:{contacts:[],rules:[]}
  const high=data.rules.filter(r=>r.urgency===urgency&&(!rule||r.id===rule))
  const live=high.filter(r=>r.enabled!==false)
  if(!live.length)return no(high.length?'held: only the person can turn their rules on':`no ${urgency}-urgency notification rule`)
  const mode=pagingMailMode(env),owner=await db.prepare(activeOwner).bind(ownerAddress(env)??'').first<{member_id:string}>()
  const isOwner=owner?.member_id===id
  let why='no deliverable channel'
  for(const r of live) {
    const c=data.contacts.find(x=>x.id===r.contact)
    if(!c)continue
    if(c.type==='phone'){why='phone is recorded only: no sender exists';continue}
    if(c.type==='sms'){if(isOwner&&textRelay(env))return {member:id,ok:true,reason:'text to the owner'};why='text is for the installation owner only';continue}
    if(!mode){why='no mail sender configured';continue}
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
