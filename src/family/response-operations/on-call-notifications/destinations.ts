import type {NotificationRules, NotificationRule, Contact} from './rules'
import {fail} from '../domain.ts'

function route(c:Contact) {
  // Only the installation owner's confirmed relay can receive an SMS.
  if (c.type==='sms') return 'sms'
  return c.type==='email' ? 'email:'+c.address.trim().toLowerCase() : 'phone:+'+c.countryCode+c.address
}
const routes=({contacts,rules}:NotificationRules)=>{
  const destinations=new Map(contacts.map(c=>[c.id,route(c)]))
  return rules.map(rule=>({rule,key:destinations.get(rule.contact)!}))
}
const same=(a:NotificationRule,b:NotificationRule)=>a.urgency===b.urgency && a.delayMinutes===b.delayMinutes
export function collisions(before:NotificationRules,after:NotificationRules,member:boolean) {
  const old=routes(before), next=routes(after)
  return next.flatMap(({rule,key},i)=>{
    const prior=old.find(r=>r.rule.id===rule.id && r.key===key && same(rule,r.rule))
    if (prior && (prior.rule.enabled!==false)===(rule.enabled!==false)) return []
    const held=[...old,...next].find(r=>r.key===key && r.rule.enabled===false)
    if(rule.enabled!==false && held && !(member && rule.enabled===true))
      return [{rule:rule.id,conflict:held.rule.id,reason:'held_destination'}]
    const duplicate=next.find((r,j)=>j!==i && r.key===key && same(rule,r.rule))
    return duplicate?[{rule:rule.id,conflict:duplicate.rule.id,reason:'duplicate_destination'}]:[]
  })
}
export function checkDestinations(before:NotificationRules,after:NotificationRules,member:boolean) {
  const problem=collisions(before,after,member)[0]
  if(problem)fail('Notification rule '+problem.rule+' conflicts with '+problem.conflict,
    problem.reason==='held_destination'?403:409)
}
