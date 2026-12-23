import {boundary,totalSteps} from './direct.ts'
import {firstAnswer} from './answer.ts';
import {currentRecord,epochOf,handedOver} from './epoch.ts';
import {isUnsent,recordOutcome} from './unsent.ts';
import {fail,type State} from '../domain.ts';

// Stored run outcomes end with the claim "no sender, paging OFF", written before Oncall had a sender and kept as
// recorded. The sender and its pages are read from the page delivery log instead.
const senderClaim = /;\s*(recorded only; )?no sender(, paging OFF)?$/;
const outcome = (text:string) => text.replace(senderClaim,'');
/** Viewer-or-above read of on-call assignment and notification records. What was texted is added by the API from oc_page_deliveries. */
export function onCallNotifications(state:State,query:{incident?:string;alert?:string},at=Date.now()) {
  const person = (id:string|null|undefined) => {
    if(!id)return null;
    const m = state.members.find(row=>row.id===id);
    return {id,name:m?.erased?'Erased member':m?.name??id};
  };
  if(query.incident!==undefined&&!state.incidents.some(i=>i.id===query.incident))fail('Unknown incident',404);
  if(query.alert!==undefined&&!state.alerts.some(a=>a.id===query.alert))fail('Unknown alert',404);
  const runs = state.alerts.filter(a=>a.onCall&&(query.alert===undefined||a.id===query.alert)&&(query.incident===undefined||
    a.onCall.incident===query.incident||state.incidents.some(i=>i.id===query.incident&&i.alerts.includes(a.id))))
    .map(a=>{
      const run = a.onCall!, incident = state.incidents.find(i=>i.id===run.incident) ?? state.incidents.find(i=>i.alerts.includes(a.id));
      const answered=run.state==='stopped'&&['Stopped: incident acknowledged','Stopped: alert acknowledged'].includes(run.outcome);
      const answer=answered?firstAnswer(a,state.incidents.filter(i=>i.id===incident?.id||i.alerts.includes(a.id))):undefined;
      // Records from before an urgency raise come first and are read against their own epoch.
      const records=[...run.records].sort((x,y)=>Number(currentRecord(run,x))-Number(currentRecord(run,y))||x.step-y.step||x.dueAt.localeCompare(y.dueAt));
      return {alert:a.id,service:a.service,incident:incident?.id??null,assignedTo:person(a.coordination?.assignee??incident?.assignee??a.owner??run.assignee),assignedOnCall:person(run.assignee),
        status:answered?'answered' as const:run.state==='running'?'running' as const:'closed' as const,
        state:run.state,step:run.step,policy:run.policy,urgency:run.urgency,startedAt:run.startedAt,secondStepAt:run.secondStepAt,endsAt:run.endsAt,
        endedAt:run.endedAt,outcome:outcome(run.outcome),
        answeredBy:answer?person(answer.actor):null,answeredAt:answer?.at??null,
        raise:run.raise?{event:run.raise.event,prior:run.raise.prior&&{...run.raise.prior,outcome:outcome(run.raise.prior.outcome)}}:null,
        records:records.map((r,index)=>{
          const epoch=epochOf(run,r),direct=epoch.policy.secondStep==='direct'?epoch.policy:null;
          const stepEndsAt=direct?new Date(boundary(epoch.startedAt,direct,r.step)).toISOString():r.step===1?epoch.secondStepAt:epoch.endsAt;
          const next=records.slice(index+1).find(next=>next.step===r.step&&!handedOver(run,next)&&currentRecord(run,next)===currentRecord(run,r)&&next.dueAt<stepEndsAt);
          return {id:r.id,step:r.step,person:person(r.member),contact:r.contact,rule:r.rule,dueAt:r.dueAt,recordedAt:r.recordedAt,
            status:answered?'answered' as const:epoch.state!=='running'||r.state==='stopped'?'closed' as const:r.state==='pending'&&Date.parse(r.dueAt)>at?'waiting' as const:isUnsent(r)?'unsent' as const:'due' as const,
            next:next?'rule' as const:(direct?r.step<totalSteps(direct):r.step===1&&epoch.policy.secondStep!=='none')?'step' as const:'end' as const,
            waitSeconds:Math.max(0,(Date.parse(next?.dueAt??stepEndsAt)-Date.parse(r.dueAt))/1000),
            ...(handedOver(run,r)?{handover:true}:{}),state:r.state,unsent:isUnsent(r),outcome:outcome(recordOutcome(r))};
        })};
    }).sort((x,y)=>y.startedAt.localeCompare(x.startedAt));
  return {runs};
}
