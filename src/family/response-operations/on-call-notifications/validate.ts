import {boundary,totalSteps,validateTiming,type DirectTiming} from './direct.ts';
import {currentRecord,epochKeys,recordBase,runs} from './epoch.ts';
import {problemQuiets,quietEnd} from '../../../quiet/model.ts';
import {assignedText,onCallActor,pageChannel} from './model.ts';
import {joinedId,joinedKind} from '../../../orchestration/outage.ts';
import {validatePolicy} from '../escalation.ts';
import {heldByWindow,openingEvent} from '../imported-window.ts';
import {fail,type Alert,type Entry,type Event,type Incident,type State} from '../domain.ts';
import {validateNotificationRules} from './rules.ts';

const iso = (ms:number) => new Date(ms).toISOString();
const date = (v:any) => typeof v==='string'&&Number.isFinite(Date.parse(v));
const shape = (v:any,keys:readonly string[]) => !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const runKeys = ['id','paging','automatic','label','state','policy','urgency','incident','assignee','startedAt','secondStepAt','endsAt','step','endedAt','outcome','records'];

/** The entry names its run as it stood when written, before or after an urgency raise, in that epoch's own incident. */
export function validOnCallEntry(state:State,incident:Incident,entry:Entry) {
  if(entry.actor===onCallActor&&entry.kind===joinedKind)return state.alerts.some(a=>joinedId(a)===entry.id&&a.service===incident.service);
  if(entry.actor!==onCallActor||entry.kind!=='on-call-assigned'||!entry.id.startsWith('on-call-assigned:'))return false;
  const run = state.alerts.find(a=>a.onCall?.id===entry.id.slice(17))?.onCall;
  if(!run)return false;
  return runs(run).flatMap(run=>[run,...run.raise?.prior?[{...run,...run.raise.prior}]:[]]).some(h=>h.incident===incident.id&&(entry.text===assignedText(h,null)||h.assignee!==null&&entry.text===assignedText(h,h.assignee)||entry.text===assignedText(h,null,true)||h.assignee!==null&&entry.text===assignedText(h,h.assignee,true)));
}

/** A run is one epoch from its first admission, or a high epoch from the raising trigger with the closed earlier epoch kept beside it. */
export function validateOnCall(state:State,alert:Alert) {
  const run:any = alert.onCall;if(run===undefined)return;
  const opened = openingEvent(state,alert);
  const after = run&&typeof run==='object'&&Object.hasOwn(run,'after') ? run.after : undefined;
  const quiet = after&&problemQuiets(state,alert).find(q=>q.id===after.quiet);
  if(after!==undefined) {
    if(!shape(after,['quiet','edge','prior'])||!quiet||!['start','end'].includes(after.edge)||after.prior!==null&&after.prior?.state==='running')fail('Invalid on-call run after a quiet');
    if(after.prior!==null)validateOnCall(state,{...alert,onCall:after.prior});
  }
  const keys = after===undefined ? runKeys : [...runKeys,'after'];
  const admitted = state.events.find(e=>e.id===alert.events[0]);
  // A run opened by a quiet starts at that moment instead of the alert's first event, and one opened by the end of
  // maintenance at the sweep that found it over.
  const opening = (startedAt:any) => opened&&quiet ? {...opened,acceptedAt:after.edge==='start'?quiet.at:quietEnd(quiet)}
    : opened&&admitted&&heldByWindow(admitted)&&date(startedAt)&&Date.parse(startedAt)>Date.parse(admitted.acceptedAt) ? {...opened,acceptedAt:startedAt} : opened;
  const raise = run&&typeof run==='object'&&Object.hasOwn(run,'raise') ? run.raise : undefined;
  if(raise===undefined)return validateEpoch(state,alert,run,keys,opening(run?.startedAt),run?.records);
  const event = state.events.find(e=>e.id===raise?.event);
  if(!shape(raise,['event','prior'])||!event||event.intent!=='trigger'||event.id===alert.events[0]||!alert.events.includes(event.id)||run.urgency!=='high'||!Array.isArray(run.records)||
    raise.prior!==null&&(!shape(raise.prior,epochKeys)||raise.prior.urgency!=='low'||!['stopped','completed'].includes(raise.prior.state)))fail('Invalid on-call urgency raise');
  const current = (r:any) => typeof r?.id==='string'&&currentRecord(run,r);
  const earlier = run.records.filter((r:any)=>!current(r));
  validateEpoch(state,alert,run,[...keys,'raise'],event,run.records.filter(current));
  if(raise.prior===null){if(earlier.length)fail('Invalid on-call urgency raise');return;}
  const header = {...run,...raise.prior};delete header.raise;
  validateEpoch(state,alert,header,keys,opening(header.startedAt),earlier);
}

function validateEpoch(state:State,alert:Alert,run:any,keys:readonly string[],start:Event|undefined,records:any) {
  const direct:DirectTiming|undefined=run?.policy?.secondStep==='direct'?run.policy:undefined;
  if(direct)validateTiming(run,direct);
  const member = (id:any) => id===null||state.members.some(m=>m.id===id);
  const named = !direct&&!!run?.policy&&typeof run.policy==='object'&&Object.hasOwn(run.policy,'thirdStep');
  if(named&&(typeof run.policy.thirdStep!=='string'||!member(run.policy.thirdStep)||run.policy.revision===0))fail('Invalid third step in an on-call run');
  const early = named&&Object.hasOwn(run.policy,'thirdWaitSeconds');
  if(early&&(!Number.isSafeInteger(run.policy.thirdWaitSeconds)||run.policy.thirdWaitSeconds<1||run.step<2))fail('Invalid third step in an on-call run');
  if(!shape(run,keys)||run.id!=='on-call:'+alert.id||
    run.paging!=='off'||run.automatic!==false||run.label!=='no sender'||!['running','stopped','completed'].includes(run.state)||
    !run.policy||run.policy.service!==alert.service||!direct&&(!shape(run.policy,['service','revision','scheduleId','secondStep','primaryWaitSeconds','backupWaitSeconds','retrySeconds','maxAttempts',...(named?['thirdStep']:[]),...(early?['thirdWaitSeconds']:[])])||typeof run.policy.scheduleId!=='string'||
    !['backup','primary','none'].includes(run.policy.secondStep)||[run.policy.primaryWaitSeconds,run.policy.backupWaitSeconds,run.policy.retrySeconds,run.policy.maxAttempts].some(n=>!Number.isSafeInteger(n)||n<1))||
    !['high','low'].includes(run.urgency)||run.incident!==null&&!state.incidents.some(i=>i.id===run.incident)||!member(run.assignee)||
    ![run.startedAt,run.secondStepAt,run.endsAt].every(date)||!direct&&(![1,2,...(named?[3]:[])].includes(run.step)||Date.parse(run.secondStepAt)!==boundary(run.startedAt,run.policy,1)||
    Date.parse(run.endsAt)!==boundary(run.startedAt,run.policy,Math.max(run.step,2)))||
    (run.state==='running'?run.endedAt!==null:!date(run.endedAt))||typeof run.outcome!=='string'||run.outcome.length>1000||
    !Array.isArray(run.records)||records.length>(direct?totalSteps(direct)*20*40:200)||new Set(run.records.map((r:any)=>r?.id)).size!==run.records.length)fail('Invalid on-call notification run');
  if(run.policy.revision===0) {
    if(run.policy.secondStep!=='none'||run.policy.primaryWaitSeconds>86_460||run.policy.scheduleId!==''||
      run.policy.backupWaitSeconds!==1||run.policy.retrySeconds!==1||run.policy.maxAttempts!==1||
      records.some((record:any)=>!pageChannel(record?.contact??null)&&!state.members.some(m=>m.id===record?.member&&m.erased)))
      fail('Invalid notification run without an escalation policy');
  } else if(!direct){const {thirdWaitSeconds:_,...saved}=run.policy;validatePolicy(saved);}
  if(!start||run.startedAt!==start.acceptedAt||run.incident!==null&&!state.incidents.some(i=>i.id===run.incident&&i.service===alert.service)||run.state==='completed'&&(run.step!==totalSteps(run.policy)||Date.parse(run.endedAt)<Date.parse(run.endsAt)))fail('Invalid on-call run provenance');
  for(const r of records) {
    if(run.policy.secondStep==='none'&&r.step===2)fail('Single-step policy cannot record a second step');
    if(!shape(r,['id','step','member','contact','rule','dueAt','recordedAt','state','sender','outcome'])||typeof r.id!=='string'||!r.id.startsWith(recordBase(run)+':')||r.id.length>400||
      !Number.isSafeInteger(r.step)||r.step<1||r.step>run.step||!member(r.member)||r.sender!=='none'||!date(r.dueAt)||typeof r.outcome!=='string'||r.outcome.length>1000||
      !['pending','recorded','stopped'].includes(r.state)||(r.state==='recorded')!==date(r.recordedAt)||r.state!=='recorded'&&r.recordedAt!==null||r.state==='pending'&&run.state!=='running'||
      r.member===null&&(r.contact!==null||r.rule!==null)||r.rule!==null&&r.contact!==null&&r.rule.contact!==r.contact.id)fail('Invalid on-call notification record');
    if((r.contact===null)!==(r.rule===null))fail('Incomplete notification contact/rule snapshot');
    const from=boundary(run.startedAt,run.policy,r.step-1),until=boundary(run.startedAt,run.policy,r.step);
    if(r.rule!==null&&(r.rule.urgency!==run.urgency||r.dueAt!==iso(from+r.rule.delayMinutes*60000)))fail('Invalid notification rule due time');
    if(r.recordedAt!==null&&(Date.parse(r.recordedAt)<Date.parse(r.dueAt)||Date.parse(r.dueAt)>=until))fail('Invalid notification recording time');
    if(r.contact!==null)validateNotificationRules({contacts:[r.contact],rules:[r.rule]});
  }
}
