import type {Bindings} from '../auth.server'
import type {IntakeSource} from '../intake/model'
import {agentOpener,keyCloser,lastReceived} from '../routing/key-opener'
import type {NativeAccess} from './native'

type Who={kind:'agent';id:string;name:string;you:boolean}|{kind:'person'}

/** What an agent may know about a compatible or routed key: who opened it, whether it is used and who closed it. Never the key. */
export async function addressReader(env:Bindings,{state}:NativeAccess,me:string) {
  const [held,used]=await Promise.all([
    env.DB.prepare('SELECT source,key_digest AS digest FROM oc_intake_credentials').all<{source:string;digest:string}>(),
    env.DB.prepare("SELECT key_id AS id,MAX(at) AS at FROM oc_key_rate_usage WHERE key_id>='intake:' AND key_id<'intake;' GROUP BY key_id").all<{id:string;at:number}>()])
  const digests=new Map(held.results.map(row=>[row.source,row.digest])),requests=new Map(used.results.map(row=>[row.id,row.at]))
  const who=(agent:{id:string;name:string}|undefined):Who=>agent?{kind:'agent',id:agent.id,name:agent.name,you:agent.id===me}:{kind:'person'}
  return (source:IntakeSource)=>{
    // A greeting or a refused message uses the key and leaves no receipt, so the last request counts too.
    const received=lastReceived(state,source.id),times=[received?Date.parse(received):0,requests.get('intake:'+source.id)??0],last=Math.max(...times)
    return {id:'intake:'+source.id,service:source.service,active:source.active,provider:source.provider,
      openedBy:who(agentOpener(state,source.id,source.active?digests.get(source.id)??'':undefined)?.agent.agent),
      lastUsed:last?new Date(last).toISOString():null,
      ...(source.sns?{subscription:source.sns.status}:{}),...(source.active?{}:{closedBy:who(keyCloser(state,source.id)?.metadata?.agent?.agent)})}
  }
}
