import type {Bindings} from '../auth.server'
import {ToolRefusal,type ToolContext} from '../modules/agent-door/index'
import {monitorKey,monitorSource,openMonitorAddress} from '../paging/monitor-address'
import {keyFingerprint} from '../routing/key-opener'
import type {WriteGuard} from '../workspace-write'
import {nativeAccess} from './native'

type Unshown={id:typeof monitorSource;key:string|null;address:null;next:string}

/** What the door keeps about the address for a monitor outside Oncall. Its key is part of the address, so neither is here. */
export async function readMonitorAddress(env:Bindings,ctx:ToolContext):Promise<Unshown> {
  const access=await nativeAccess(env,ctx,'integrations:read',undefined,true)
  // It answers for every service, so it is for a caller who may read them all.
  if(!access.state.services.every(row=>access.services.includes(row.id)))throw new ToolRefusal('not_found')
  const held=await monitorKey(env.DB)
  return {id:monitorSource,key:held&&keyFingerprint(held.digest),address:null,next:held
    ?'The address is not in this answer, because it was renewed or your access changed meanwhile. Read it again.'
    :'There is no address yet. An administrator makes it with Show address in Settings → Readiness.'}
}

export const isMonitorAddress=(value:unknown):value is Unshown=>
  !!value&&typeof value==='object'&&(value as Unshown).id===monitorSource&&(value as Unshown).address===null&&typeof (value as Unshown).key==='string'

/** The address joins the finished answer on its way out, only while it still has the key that was read. */
export async function showMonitorAddress(env:Bindings,saved:Unshown,guard:WriteGuard) {
  const held=await monitorKey(env.DB)
  if(!held||keyFingerprint(held.digest)!==saved.key)return saved
  const address=await openMonitorAddress(env,env.AUTH_ORIGIN,guard,held.digest)
  return address?{...saved,address,next:'Let a monitor that does not page through Oncall request this address every minute and alarm unless the answer contains pages-ok. Keep it private. Anyone with it can see late or unanswered pages. A clear check cannot prove anyone can be reached.'}:saved
}
