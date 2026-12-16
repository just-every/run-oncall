import { fail, type State } from '../family/response-operations/domain.ts'

// A reviewed receiver keeps its own lifecycle: only an explicit authorized
// activation makes a prepared route live, and cancellation or retirement ends it.
export const receiverMarker=(id:string)=>'pd-receiver:'+id
export const isReceiver=(state:State,id:string)=>state.audit.some(a=>a.id===receiverMarker(id)&&a.kind==='routing-key')
const pending='NOT EXISTS(SELECT 1 FROM oc_receiver_stages WHERE source=?)'

/** Generic native key and rule changes never act on a pending preparation. */
export async function refusePendingReceiver(db:D1Database,guard:{sql:string;values:(string|number|null)[]},id:string) {
  if(await db.prepare('SELECT 1 FROM oc_receiver_stages WHERE source=?').bind(id).first())
    fail('This receiver is prepared and inactive. Activate it through its reviewed request or cancel it.',409)
  return {sql:`(${guard.sql}) AND ${pending}`,values:[...guard.values,id]}
}
