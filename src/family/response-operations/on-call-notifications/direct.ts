import {available,directPolicies,type DirectPolicy} from '../../../schedule-coordination/direct.ts'
import {fail,type State,type Alert} from '../domain.ts'
import type {OnCallRun,OnCallRecord} from './model.ts'
import {stepBase} from './epoch.ts'
import {outageOf,outages} from '../../../orchestration/outage.ts'

export type DirectTiming={
  service:string;revision:number;scheduleId:'';secondStep:'direct'
  id:string;waits:number[];repeatCount:number
}
/** The saved rota escalation a run follows. `thirdStep` is there only when the policy names somebody, and
 * `thirdWaitSeconds` only when the second step ended early, so that the third keeps its own time. */
export type RotaTiming={
  service:string;revision:number;scheduleId:string;secondStep:'backup'|'primary'|'none'
  primaryWaitSeconds:number;backupWaitSeconds:number;retrySeconds:number;maxAttempts:number;thirdStep?:string;thirdWaitSeconds?:number
}
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0)
const rotaWaits=(policy:RotaTiming)=>[policy.primaryWaitSeconds,...(policy.secondStep==='none'?[]:[policy.backupWaitSeconds]),...(policy.thirdStep?[policy.thirdWaitSeconds??policy.backupWaitSeconds]:[])]
export const totalSteps=(policy:DirectTiming|RotaTiming)=>policy.secondStep==='direct'?policy.waits.length*(1+policy.repeatCount):rotaWaits(policy).length
/** When a step ends and the next begins. Boundary 0 is the start. */
export function boundary(start:string,policy:DirectTiming|RotaTiming,step:number) {
  if(policy.secondStep!=='direct')return Date.parse(start)+1000*sum(rotaWaits(policy).slice(0,step))
  const n=policy.waits.length
  return Date.parse(start)+60000*(Math.floor(step/n)*sum(policy.waits)+sum(policy.waits.slice(0,step%n)))
}
/** The waits of a direct escalation with each of its repeats, so that one can change alone. Null when a run cannot hold as many. */
export function writtenOut({waits,repeatCount}:DirectTiming):number[]|null {
  const all=Array(1+repeatCount).fill(waits).flat() as number[]
  return all.length>20?null:all
}
export function validateTiming(run:OnCallRun,policy:DirectTiming){
  if(Object.keys(policy).sort().join()!=='id,repeatCount,revision,scheduleId,secondStep,service,waits'||
    typeof policy.id!=='string'||!policy.id||policy.scheduleId!==''||!Number.isSafeInteger(policy.revision)||policy.revision<1||
    !Number.isSafeInteger(policy.repeatCount)||policy.repeatCount<0||policy.repeatCount>9||
    !Array.isArray(policy.waits)||!policy.waits.length||policy.waits.length>20||policy.waits.some(n=>!Number.isSafeInteger(n)||n<1||n>1440)||
    !Number.isSafeInteger(run.step)||run.step<1||run.step>totalSteps(policy)||
    Date.parse(run.secondStepAt)!==boundary(run.startedAt,policy,1)||Date.parse(run.endsAt)!==boundary(run.startedAt,policy,run.step))
    fail('Invalid direct escalation timing')
}

export function currentDirect(state:State,policy:DirectTiming){
  return directPolicies(state).find(r=>r.active&&r.id===policy.id&&r.revision===policy.revision&&r.data.services.includes(policy.service))
}

// The cursor advances in the same revision-fenced workspace write as the
// assigned alert, including on later steps shared by several services.
export function enterLevel(state:State,alert:Alert,run:OnCallRun,row:DirectPolicy,from:number,now:number,
  records:(state:State,run:OnCallRun,step:number,member:string|null,from:number,at:number)=>OnCallRecord[]){
  const level=row.data.levels[(run.step-1)%row.data.levels.length]
  const ring=level.strategy==='round_robin'
  if(!level.strategy&&level.targets.length!==1)fail('Unconfirmed direct assignment')
  // One outage is one turn: its next alert goes to the person already asked at this step.
  const asked=ring?outageOf(outages(state),alert)?.filter(down=>down.alert!==alert).flatMap(({alert:{onCall:other}})=>
    other?.state==='running'&&other.policy.secondStep==='direct'&&other.policy.id===row.id&&other.policy.revision===row.revision
      ?other.records.filter(r=>r.step===run.step).map(r=>r.member):[]).at(0):undefined
  const again=level.targets.find(t=>t.member===asked&&available(state,t.member))
  const chosen=ring?[again??level.targets[level.cursor]]:level.targets
  if(ring&&!again)level.cursor=(level.cursor+1)%level.targets.length
  const targets=chosen.map(t=>t.member)
  const eligible=targets.filter(id=>available(state,id))
  const incident=state.incidents.find(i=>i.id===run.incident)
  if(run.step===1&&targets.length===1&&eligible.length){
    run.assignee=eligible[0]
    alert.owner??=run.assignee
    if(alert.obligation)alert.obligation.target={kind:'user',id:run.assignee}
  }
  if(incident&&incident.state==='declared'&&!incident.commander){
    if(!incident.assignee&&run.step===1&&run.assignee)incident.assignee=run.assignee
    else incident.responders=[...new Set([...(incident.responders??[]),...eligible])]
    incident.revision++
  }
  run.outcome='Direct escalation step '+run.step
  for(const [position,member] of targets.entries()){
    // Member rule IDs are local to a single member. Include both the absolute
    // step and target position to distinguish concurrent rules and repeats.
    const rows=eligible.includes(member)?records(state,run,run.step,member,from,now):[{
      id:'',member,step:run.step,contact:null,rule:null,dueAt:new Date(from).toISOString(),
      recordedAt:new Date(now).toISOString(),state:'recorded' as const,sender:'none' as const,outcome:'Responder unavailable'
    }]
    for(const r of rows){
      r.id=stepBase(alert,run,run.step)+position+':'+(r.rule?.id??'')
      if(row.data.texting===false&&r.contact?.type==='sms'){
        r.state='stopped'
        r.outcome='Texting disabled for this policy'
      }
      run.records.push(r)
    }
  }
}
