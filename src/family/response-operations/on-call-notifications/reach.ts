import type {Bindings} from '../../../auth.server'
import {ownerAddress,pagingMailMode} from '../../../mail.server.mjs'
import type {State} from '../domain.ts'
import {activeOwner} from './eligibility'
import {notificationRulesRecord,type NotificationRules} from './rules'

export type Reach={member:string;ok:boolean;reason:string}
const roles=['admin','responder']

/** Whether the engine could deliver a high-urgency page to this person today. Mirrors model.ts:47-49, email.ts:46-52, eligibility.ts:50. */
export async function reach(db:D1Database,env:Bindings,state:State,id:string):Promise<Reach> {
  const no=(reason:string)=>({member:id,ok:false,reason})
  const m=state.members.find(x=>x.id===id)
  if(!m||!m.active||m.erased||m.machine||!roles.includes(m.role))return no('not an active responder or administrator')
  const row=notificationRulesRecord(state,id),data=row?.active?row.data as NotificationRules:{contacts:[],rules:[]}
  const high=data.rules.filter(r=>r.urgency==='high')
  const live=high.filter(r=>r.enabled!==false)
  if(!live.length)return no(high.length?'held: only the person can turn their rules on':'no high-urgency notification rule')
  const mode=pagingMailMode(env),owner=await db.prepare(activeOwner).bind(ownerAddress(env)??'').first<{member_id:string}>()
  const isOwner=owner?.member_id===id
  let why='no deliverable channel'
  for(const r of live) {
    const c=data.contacts.find(x=>x.id===r.contact)
    if(!c)continue
    if(c.type==='phone'){why='phone is recorded only: no sender exists';continue}
    if(c.type==='sms'){if(isOwner)return {member:id,ok:true,reason:'text to the owner'};why='text is for the installation owner only';continue}
    if(!mode){why='no mail sender configured';continue}
    if(mode==='owner'&&!(isOwner&&c.address.trim().toLowerCase()===ownerAddress(env))){why='owner-only mail: not sent to anyone else';continue}
    if(mode==='owner'&&env.MAIL_PROVIDER!=='rer'){why='owner-only mail is verified only through the Business relay';continue}
    if(env.MAIL_PROVIDER==='rer'&&!isOwner){why='the Business relay delivers only to the owner';continue}
    return {member:id,ok:true,reason:'email'}
  }
  return no(why)
}
