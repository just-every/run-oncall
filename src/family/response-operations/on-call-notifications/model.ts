import {directPolicies} from '../../../schedule-coordination/direct.ts'
import {boundary,currentDirect,enterLevel,totalSteps,validateTiming,type DirectTiming} from './direct.ts'
import {coverage,scheduleServices,type Schedule} from '../schedules.ts';
import {servicePolicy,validatePolicy,type EscalationPolicy} from '../escalation.ts';
import {fail,updateAdmissionDecision,type Alert,type Entry,type Event,type Incident,type State} from '../domain.ts';
import {memberNotificationRules,validateNotificationRules,type Contact,type NotificationRule} from './rules.ts';

/** The alert retains the recipients, rules and times held for each step of its notification run. */
export const onCallActor = 'system:on-call';
export type OnCallRecord = {
  id:string; step:number; member:string|null; contact:Contact|null; rule:NotificationRule|null;
  dueAt:string; recordedAt:string|null; state:'pending'|'recorded'|'stopped'; sender:'none'; outcome:string;
};
export type OnCallRun = {
  id:string; paging:'off'; automatic:false; label:'no sender'; state:'running'|'stopped'|'completed';
  policy:DirectTiming|{retrySeconds:number;maxAttempts:number;service:string;revision:number;scheduleId:string;secondStep:'backup'|'primary'|'none';primaryWaitSeconds:number;backupWaitSeconds:number};
  urgency:'high'|'low'; incident:string|null; assignee:string|null;
  startedAt:string; secondStepAt:string; endsAt:string; step:number; endedAt:string|null; outcome:string; records:OnCallRecord[];
};
const iso = (ms:number) => new Date(ms).toISOString();

// Admission is synchronous and workspace-only; the intake write that commits it reads the paging archive.
const pendingStarts = new WeakMap<State,Set<string>>();
export function markOnCallStart(state:State,alert:Alert) {
  let ids = pendingStarts.get(state);
  if(!ids)pendingStarts.set(state,ids=new Set());
  ids.add(alert.id);
}
/** Called by intake writers before their workspace write; a no-op unless this request opened a generation. */
export async function beginOnCall(db:D1Database,state:State,channels:()=>EnabledChannels) {
  const ids = pendingStarts.get(state);
  if(!ids?.size)return {sql:'1=1',values:[] as number[]};
  const [control,policies,schedules] = await db.batch<{data:string;revision:number}>([db.prepare('SELECT revision FROM paging_control WHERE id=1'),db.prepare('SELECT data FROM paging_policies ORDER BY rowid'),db.prepare('SELECT data FROM paging_schedules ORDER BY rowid')]);
  const revision=control.results[0]?.revision;
  if(!Number.isSafeInteger(revision))fail('Scheduling storage unavailable',503);
  startOnCall(state,policies.results.map(r=>JSON.parse(r.data)),schedules.results.map(r=>JSON.parse(r.data)),Date.now(),channels());
  return {sql:'EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)',values:[revision]};
}

function stepRecords(state:State,run:OnCallRun,step:number,member:string|null,from:number,at:number):OnCallRecord[] {
  const base = {step,member,contact:null,rule:null,dueAt:iso(from),recordedAt:iso(at),state:'recorded' as const,sender:'none' as const};
  if(member===null)return [{id:`${run.id}:${step}:no-one-on-call`,...base,outcome:`No one on call at step ${step}; operator action required`}];
  const {contacts,rules} = memberNotificationRules(state,member);
  const matching = rules.filter(rule=>rule.urgency===run.urgency&&(run.policy.revision!==0||contacts.some(contact=>contact.id===rule.contact&&pageChannel(contact))));
  if(!matching.length)return [{id:`${run.id}:${step}:${member}:no-rule`,...base,outcome:`No ${run.urgency}-urgency notification rule for this person`}];
  return matching.map(rule=>{
    const contact=structuredClone(contacts.find(c=>c.id===rule.contact)!);
    // A saved SMS number has no sending role and need not follow each alert.
    if(contact.type==='sms'){contact.address='';contact.countryCode=null;}
    return {id:`${run.id}:${step}:${rule.id}`,step,member,contact,rule:structuredClone(rule),
      dueAt:iso(from+rule.delayMinutes*60000),recordedAt:null,state:'pending',sender:'none',outcome:'Awaiting due time'};
  });
}
export type DuePage = {alert: Alert; run: OnCallRun; record: OnCallRecord};
type EnabledChannels = {email:boolean;text:boolean};
function pageChannel(contact: Contact | null) {
  return contact?.type==='email' ? 'email' : contact?.type==='sms' ? 'text' : null;
}
function recordDue(alert:Alert,run:OnCallRun,at:number,limit:number,options:{due:DuePage[]}|{defer:EnabledChannels}) {
  for(const record of run.records) {
    const recordedAt=Math.min(at,limit);
    if(record.state!=='pending'||Date.parse(record.dueAt)>recordedAt)continue;
    const channel=pageChannel(record.contact);
    if(channel) {
      // Admission leaves configured delivery channels pending for the scheduled sender.
      if('defer' in options && options.defer[channel])continue;
      if('due' in options)options.due.push({alert,run,record});
    }
    record.state='recorded';record.recordedAt=iso(recordedAt);record.outcome='Notification recorded';
  }
}
function end(run:OnCallRun,state:'stopped'|'completed',at:number,outcome:string) {
  for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome=outcome;}
  run.state=state;run.endedAt=iso(at);run.outcome=outcome;
}
const linkedIncidents = (state:State,alert:Alert) => state.incidents.filter(i=>i.alerts.includes(alert.id));
const assignedText = (run:OnCallRun,name:string|null,legacy=false) => name
  ? `Assigned the selected responder for escalation policy ${run.policy.service} revision ${run.policy.revision} (rota ${run.policy.scheduleId}) at ${run.startedAt}; notifications recorded${legacy?' only; no sender, paging OFF':''}.`
  : `No one on call for escalation policy ${run.policy.service} revision ${run.policy.revision} (rota ${run.policy.scheduleId}) at ${run.startedAt}; left unassigned, operator action required${legacy?'; paging OFF':''}.`;

export function unmatchedRotaPrimary(state:State, service:string, schedules:Schedule[], at:number) {
  let staffed: {schedule:Schedule;primary:string}|undefined;
  for(const schedule of schedules) {
    if(!scheduleServices(schedule).includes(service))continue;
    const primary = coverage(schedule,state.members,at).primary;
    if(primary===null)continue;
    if(staffed&&staffed.primary!==primary)return;
    staffed??={schedule,primary};
  }
  return staffed;
}

function assignRotaPrimary(state:State,alert:Alert,first:Event,schedules:Schedule[]) {
  if(alert.owner!==null||alert.coordination||first.decision.policy!==null||first.decision.action!=='unmatched')return;
  const staffed=unmatchedRotaPrimary(state,first.service,schedules,Date.parse(first.acceptedAt));
  if(!staffed)return;

  const {schedule,primary} = staffed;
  const decision = {...first.decision,action:'route' as const,owner:primary,
    reason:`Assigned to the primary on call at admission from ${schedule.name} (rota revision ${schedule.revision}).`};
  alert.owner = primary;
  updateAdmissionDecision(first,decision);
  for(const receipt of state.intakeReceipts??[]) {
    if(receipt.routing?.serviceDecision?.event===first.id)receipt.routing.serviceDecision = {event:first.id,...decision};
  }
}

// Without a saved escalation policy the assignee's email and text rules have one step.
function rulePolicy(state:State,service:string,member:string|null,urgency:OnCallRun['urgency'],channels:EnabledChannels):Exclude<OnCallRun['policy'],DirectTiming>|undefined {
  if(!member)return;
  const {contacts,rules} = memberNotificationRules(state,member);
  const delays = rules.filter(rule=>{
    const channel=pageChannel(contacts.find(contact=>contact.id===rule.contact)??null);
    return rule.urgency===urgency&&channel!==null&&channels[channel];
  }).map(rule=>rule.delayMinutes);
  if(!delays.length)return;
  return {service,scheduleId:'',revision:0,secondStep:'none',primaryWaitSeconds:(Math.max(...delays)+1)*60,backupWaitSeconds:1,retrySeconds:1,maxAttempts:1};
}

export function startOnCall(state:State,policies:EscalationPolicy[],schedules:Schedule[],now:number,channels:EnabledChannels) {
  const ids = pendingStarts.get(state);
  pendingStarts.delete(state);
  for(const id of ids??[]) {
    const alert = state.alerts.find(a=>a.id===id);
    if(!alert||alert.onCall||alert.state!=='active'||alert.suppressed||alert.service===null)continue;
    const saved = servicePolicy(policies,alert.service), first = state.events.find(e=>e.id===alert.events[0]);
    if(!first)continue;
    const t0 = Date.parse(first.acceptedAt), urgency = alert.urgency??'high';
    const direct=directPolicies(state).find(p=>p.active&&p.data.services.includes(alert.service!));
    if(direct&&!saved&&!alert.coordination?.assignee&&!alert.owner){
      const {levels,repeatCount}=direct.data;
      const deadline=iso(t0+levels[0].delayMinutes*60000);
      const run:OnCallRun={id:'on-call:'+alert.id,paging:'off',automatic:false,label:'no sender',state:'running',
        policy:{id:direct.id,revision:direct.revision,service:alert.service,scheduleId:'',secondStep:'direct',waits:levels.map(l=>l.delayMinutes),repeatCount},
        urgency,incident:linkedIncidents(state,alert).find(i=>!i.mergedInto)?.id??null,assignee:null,
        startedAt:iso(t0),secondStepAt:deadline,endsAt:deadline,step:1,endedAt:null,outcome:'',records:[]};
      enterLevel(state,alert,run,direct,t0,now,stepRecords);
      recordDue(alert,run,now,Date.parse(deadline)-1,{defer:channels});
      alert.onCall=run;
      continue;
    }
    if(!saved)assignRotaPrimary(state,alert,first,schedules);
    const schedule = saved ? schedules.find(s=>s.id===saved.scheduleId) : undefined;
    const target = alert.coordination?.assignee ?? alert.owner ?? (schedule ? coverage(schedule,state.members,t0).primary : null);
    const policy = saved ? {...saved,secondStep:saved.secondStep??'backup'} : rulePolicy(state,alert.service,target,urgency,channels);
    if(!policy)continue;
    const {revision,scheduleId,secondStep,primaryWaitSeconds,backupWaitSeconds,retrySeconds,maxAttempts} = policy;
    const incident = linkedIncidents(state,alert).find(i=>!i.mergedInto) ?? null;
    const run:OnCallRun = {id:'on-call:'+alert.id,paging:'off',automatic:false,label:'no sender',state:'running',
      policy:{service:alert.service,revision,scheduleId,secondStep,primaryWaitSeconds,backupWaitSeconds,retrySeconds,maxAttempts},
      urgency,incident:incident?.id??null,assignee:target,startedAt:iso(t0),
      secondStepAt:iso(t0+primaryWaitSeconds*1000),endsAt:iso(t0+(primaryWaitSeconds+(secondStep==='none'?0:backupWaitSeconds))*1000),
      step:1,endedAt:null,outcome:'Step 1 recorded',records:[]};
    run.records = stepRecords(state,run,1,target,t0,now);
    recordDue(alert,run,now,Date.parse(run.secondStepAt)-1,{defer:channels});
    alert.onCall = run;
    if(target){alert.owner??=target;if(alert.obligation)alert.obligation.target={kind:'user',id:target};}
    if(incident&&incident.state==='declared'&&!incident.assignee&&!incident.commander) {
      if(target){incident.assignee=target;run.assignee=target;}
      incident.revision++;
      incident.timeline.push({id:'on-call-assigned:'+run.id,at:iso(now),actor:onCallActor,kind:'on-call-assigned',text:assignedText(run,target&&(state.members.find(m=>m.id===target)?.name??target))});
    }
  }
}
export function stopReason(state:State,alert:Alert):string|null {
  const policy=alert.onCall?.policy;
  if(policy?.secondStep==='direct'&&!currentDirect(state,policy))return 'Direct policy paused or changed';
  if(alert.state==='recovered')return 'Stopped by source recovery';
  const incidents = linkedIncidents(state,alert);
  if(incidents.some(i=>i.state==='resolved'))return 'Stopped: incident resolved';
  if(incidents.some(i=>i.state!=='declared'))return 'Stopped: incident acknowledged';
  if(alert.coordination?.state==='acknowledged')return 'Stopped: alert acknowledged';
  if(alert.coordination?.state==='closed')return 'Stopped: alert closed';
  return null;
}
/** Every workspace write: acknowledgment, resolution or recovery ends later records (records already due stay recorded). */
export function stopOnCall(state:State,now:number) {
  for(const alert of state.alerts) {
    const run = alert.onCall;if(run?.state!=='running')continue;
    const reason = stopReason(state,alert);if(!reason)continue;
    end(run,'stopped',now,reason);
  }
}
/** Record due rules and hand page attempts to the scheduled sender. */
export function advanceOnCall(state:State,schedules:Schedule[],now:number) {
  stopOnCall(state,now);
  const due:DuePage[] = [];
  for(const alert of state.alerts) {
    const run = alert.onCall;if(run?.state!=='running')continue;
    if(run.policy.secondStep==='direct'){
      const row=currentDirect(state,run.policy)!;
      // endsAt is the current level boundary used by the existing due index.
      while(now>=Date.parse(run.endsAt)){
        const next=Date.parse(run.endsAt);
        if(run.step===totalSteps(run.policy)){end(run,'completed',now,'Direct escalation completed');break;}
        for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome='Level wait ended';}
        run.step++;
        run.endsAt=iso(boundary(run.startedAt,run.policy,run.step));
        enterLevel(state,alert,run,row,next,now,stepRecords);
      }
      if(run.state==='running')recordDue(alert,run,now,Date.parse(run.endsAt)-1,{due});
      continue;
    }
    const second = Date.parse(run.secondStepAt), ends = Date.parse(run.endsAt);
    if(run.policy.secondStep==='none'&&now>=ends){recordDue(alert,run,now,ends-1,{due});end(run,'completed',now,'Escalation ended after step 1; no repeat');continue;}
    if(run.step===1&&now>=second&&run.policy.secondStep!=='none') {
      recordDue(alert,run,now,second-1,{due});
      for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome='Step 1 wait ended';}
      const schedule = schedules.find(s=>s.id===run.policy.scheduleId), held = schedule ? coverage(schedule,state.members,second) : null;
      run.records.push(...stepRecords(state,run,2,held?.[run.policy.secondStep]??null,second,now));
      run.step = 2;run.outcome = `Step 2 (${run.policy.secondStep} on call) recorded`;
    }
    recordDue(alert,run,now,ends-1,{due});
    if(now>=ends)end(run,'completed',now,'Escalation ended after step 2; no repeat');
  }
  return due;
}
export function holdOnCall(state:State) {
  for(const alert of state.alerts)if(alert.onCall?.state==='running')end(alert.onCall,'stopped',Date.now(),'Restored inactive; will not resume');
}
export function eraseOnCallMember(alert:Alert,id:string) {
  for(const r of alert.onCall?.records??[])if(r.member===id){r.contact=null;r.rule=null;if(r.state==='pending'){r.state='stopped';r.outcome='Recipient erased';}}
}
export function validOnCallEntry(state:State,incident:Incident,entry:Entry) {
  if(entry.actor!==onCallActor||entry.kind!=='on-call-assigned'||!entry.id.startsWith('on-call-assigned:'))return false;
  const run = state.alerts.find(a=>a.onCall?.id===entry.id.slice(17))?.onCall;
  return !!run&&run.incident===incident.id&&(entry.text===assignedText(run,null)||run.assignee!==null&&entry.text===assignedText(run,run.assignee)||entry.text===assignedText(run,null,true)||run.assignee!==null&&entry.text===assignedText(run,run.assignee,true));
}

const date = (v:any) => typeof v==='string'&&Number.isFinite(Date.parse(v));
const shape = (v:any,keys:string[]) => !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function validateOnCall(state:State,alert:Alert) {
  const run:any = alert.onCall;if(run===undefined)return;
  const direct:DirectTiming|undefined=run?.policy?.secondStep==='direct'?run.policy:undefined;
  if(direct)validateTiming(run,direct);
  const member = (id:any) => id===null||state.members.some(m=>m.id===id);
  if(!shape(run,['id','paging','automatic','label','state','policy','urgency','incident','assignee','startedAt','secondStepAt','endsAt','step','endedAt','outcome','records'])||run.id!=='on-call:'+alert.id||
    run.paging!=='off'||run.automatic!==false||run.label!=='no sender'||!['running','stopped','completed'].includes(run.state)||
    !run.policy||run.policy.service!==alert.service||!direct&&(!shape(run.policy,['service','revision','scheduleId','secondStep','primaryWaitSeconds','backupWaitSeconds','retrySeconds','maxAttempts'])||typeof run.policy.scheduleId!=='string'||
    !['backup','primary','none'].includes(run.policy.secondStep)||[run.policy.primaryWaitSeconds,run.policy.backupWaitSeconds,run.policy.retrySeconds,run.policy.maxAttempts].some(n=>!Number.isSafeInteger(n)||n<1))||
    !['high','low'].includes(run.urgency)||run.incident!==null&&!state.incidents.some(i=>i.id===run.incident)||!member(run.assignee)||
    ![run.startedAt,run.secondStepAt,run.endsAt].every(date)||!direct&&(Date.parse(run.secondStepAt)!==Date.parse(run.startedAt)+run.policy.primaryWaitSeconds*1000||
    Date.parse(run.endsAt)!==Date.parse(run.secondStepAt)+(run.policy.secondStep==='none'?0:run.policy.backupWaitSeconds)*1000||![1,2].includes(run.step))||
    (run.state==='running'?run.endedAt!==null:!date(run.endedAt))||typeof run.outcome!=='string'||run.outcome.length>1000||
    !Array.isArray(run.records)||run.records.length>(direct?totalSteps(direct)*20*40:200)||new Set(run.records.map((r:any)=>r?.id)).size!==run.records.length)fail('Invalid on-call notification run');
  if(run.policy.revision===0) {
    if(run.policy.secondStep!=='none'||run.policy.primaryWaitSeconds>86_460||run.policy.scheduleId!==''||
      run.policy.backupWaitSeconds!==1||run.policy.retrySeconds!==1||run.policy.maxAttempts!==1||
      run.records.some((record:any)=>!pageChannel(record?.contact??null)&&!state.members.some(m=>m.id===record?.member&&m.erased)))
      fail('Invalid notification run without an escalation policy');
  } else if(!direct)validatePolicy(run.policy);
  const first=state.events.find(e=>e.id===alert.events[0]);
  if(!first||run.startedAt!==first.acceptedAt||run.incident!==null&&!state.incidents.some(i=>i.id===run.incident&&i.service===alert.service)||run.state==='completed'&&(run.step!==(direct?totalSteps(direct):run.policy.secondStep==='none'?1:2)||Date.parse(run.endedAt)<Date.parse(run.endsAt)))fail('Invalid on-call run provenance');
  for(const r of run.records) {
    if(run.policy.secondStep==='none'&&r.step===2)fail('Single-step policy cannot record a second step');
    if(!shape(r,['id','step','member','contact','rule','dueAt','recordedAt','state','sender','outcome'])||typeof r.id!=='string'||!r.id.startsWith(run.id+':')||r.id.length>400||
      !Number.isSafeInteger(r.step)||r.step<1||r.step>run.step||!member(r.member)||r.sender!=='none'||!date(r.dueAt)||typeof r.outcome!=='string'||r.outcome.length>1000||
      !['pending','recorded','stopped'].includes(r.state)||(r.state==='recorded')!==date(r.recordedAt)||r.state!=='recorded'&&r.recordedAt!==null||r.state==='pending'&&run.state!=='running'||
      r.member===null&&(r.contact!==null||r.rule!==null)||r.rule!==null&&r.contact!==null&&r.rule.contact!==r.contact.id)fail('Invalid on-call notification record');
    if((r.contact===null)!==(r.rule===null))fail('Incomplete notification contact/rule snapshot');
    const from=direct?boundary(run.startedAt,direct,r.step-1):Date.parse(r.step===1?run.startedAt:run.secondStepAt);
    const until=direct?boundary(run.startedAt,direct,r.step):Date.parse(r.step===1?run.secondStepAt:run.endsAt);
    if(r.rule!==null&&(r.rule.urgency!==run.urgency||r.dueAt!==iso(from+r.rule.delayMinutes*60000)))fail('Invalid notification rule due time');
    if(r.recordedAt!==null&&(Date.parse(r.recordedAt)<Date.parse(r.dueAt)||Date.parse(r.dueAt)>=until))fail('Invalid notification recording time');
    if(r.contact!==null)validateNotificationRules({contacts:[r.contact],rules:[r.rule]});
  }
}
