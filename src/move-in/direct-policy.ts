import {fail,type State} from '../family/response-operations/domain'
import {available,sourceId,strategy,type DirectLevel,type DirectPolicy} from '../schedule-coordination/direct'
import {nativeId} from './pagerduty-coverage'

type Source={id:string;data:Record<string,any>}
export function directSource(policy:any){
  return Array.isArray(policy.escalation_rules)&&policy.escalation_rules.some((step:any)=>
    Array.isArray(step?.targets)&&step.targets.some((t:any)=>t?.type==='user_reference'||t?.type==='user'))
}

/** A policy that pages a rota as well as a person. Neither kind of Oncall policy can hold both. */
export const mixedSource=(policy:any)=>directSource(policy)&&policy.escalation_rules.some((step:any)=>
  Array.isArray(step?.targets)&&step.targets.some((t:any)=>t?.type==='schedule_reference'||t?.type==='schedule'))

// Both directions come from the same reviewed file. Never join on a label,
// an existing native ID, or a service claimed only by the policy.
export function directPolicy(r:Source,services:Source[],policies:Source[],members:Map<string,string>,state:State,actor:string,at:string):DirectPolicy {
  const p=r.data
  const invalid=(reason:string):never=>fail('Direct policy '+r.id+': '+reason)
  if(!sourceId(r.id)||r.id!==p.id||p.type!=='escalation_policy'||!Array.isArray(p.services)||!p.services.length)
    invalid('include policy and reciprocal service references')
  const ids=services.filter(s=>s.data.escalation_policy?.id===r.id)
  if(ids.length!==p.services.length||ids.some(s=>!sourceId(s.id)||s.data.id!==s.id||s.data.type!=='service'||
    s.data.escalation_policy.type!=='escalation_policy_reference'||
    p.services.filter((ref:any)=>ref?.type==='service_reference'&&ref.id===s.id).length!==1||
    policies.some(other=>other!==r&&Array.isArray(other.data.services)&&other.data.services.some((ref:any)=>ref?.id===s.id))))
    invalid('missing, duplicate or conflicting service references')
  if(!Number.isSafeInteger(p.num_loops)||p.num_loops<0||p.num_loops>9||p.repeatEnabled||p.repeat||p.rules)
    invalid('include an explicit supported repeat count')
  const levels:DirectLevel[]=p.escalation_rules.map((step:any)=>{
    if(!Array.isArray(step?.targets)||Object.keys(step).some(k=>!['id','targets','escalation_delay_in_minutes','escalation_rule_assignment_strategy'].includes(k)))
      invalid('unsupported rule fields')
    const choice=step.escalation_rule_assignment_strategy
    if(choice!==undefined&&!strategy(choice))invalid('unsupported assignment strategy')
    const targets=step.targets.map((t:any)=>{
      const member=members.get(t?.id)
      if(!member||!['user_reference','user'].includes(t.type)||!available(state,member))return invalid('each target needs one current, eligible exported user')
      return {sourceId:t.id,member}
    })
    return {sourceId:step.id??null,targets,delayMinutes:step.escalation_delay_in_minutes,sourceStrategy:choice??null,strategy:choice??null,cursor:0}
  })
  return {kind:'direct-escalation',id:nativeId(r.id),member:actor,revision:1,active:false,at,
    data:{sourceId:r.id,services:ids.map(s=>nativeId(s.id)),levels,repeatCount:p.num_loops}}
}
