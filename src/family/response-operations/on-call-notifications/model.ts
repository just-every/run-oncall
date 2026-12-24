import {available,directPolicies,type DirectPolicy} from '../../../schedule-coordination/direct.ts'
import {waitForLateRule,type Unheard} from './late-rule.ts'
import {boundary,currentDirect,enterLevel,totalSteps,writtenOut,type DirectTiming,type RotaTiming} from './direct.ts'
import {isShared,markAnswered,pagesAgainText,shareAnswers,wasReleased} from '../../../orchestration/outage.ts';
import {currentRecord,epochKeys,raisedText,runs,stepBase,toldId,type OnCallAfter,type OnCallEpoch,type OnCallRaise} from './epoch.ts';
import {liveQuiet,quietEnd,type Quiet} from '../../../quiet/model.ts';
import {coverage,scheduleServices,type Schedule} from '../schedules.ts';
import {servicePolicy,type EscalationPolicy} from '../escalation.ts';
import {fail,updateAdmissionDecision,type Alert,type Event,type State} from '../domain.ts';
import {isPageAlert} from '../../../manual-pages/page-alert.ts';
import {heldByWindow,openingEvent} from '../imported-window.ts';
import {isUnsent,unsentOutcome} from './unsent.ts';
import {memberNotificationRules,type Contact,type NotificationRule} from './rules.ts';

/** The alert retains the recipients, rules and times held for each step of its notification run. */
export const onCallActor = 'system:on-call';
export type OnCallRecord = {
  id:string; step:number; member:string|null; contact:Contact|null; rule:NotificationRule|null;
  dueAt:string; recordedAt:string|null; state:'pending'|'recorded'|'stopped'; sender:'none'; outcome:string;
};
export type OnCallRun = {
  id:string; paging:'off'; automatic:false; label:'no sender'; state:'running'|'stopped'|'completed';
  policy:DirectTiming|RotaTiming;
  urgency:'high'|'low'; incident:string|null; assignee:string|null;
  startedAt:string; secondStepAt:string; endsAt:string; step:number; endedAt:string|null; outcome:string; records:OnCallRecord[];
  /** Present when a later trigger in the generation raised the alert to high urgency and the run restarted at that event. */
  raise?:OnCallRaise;
  after?:OnCallAfter;
};
const iso = (ms:number) => new Date(ms).toISOString();

// Admission is synchronous and workspace-only; the intake write that commits it reads the paging archive.
// Each alert keeps the earliest admitting event of the request: an opening start already reads the raised urgency.
const pendingStarts = new WeakMap<State,Map<string,string>>();
export function markOnCallStart(state:State,alert:Alert,event:Event) {
  let ids = pendingStarts.get(state);
  if(!ids)pendingStarts.set(state,ids=new Map());
  if(!ids.has(alert.id))ids.set(alert.id,event.id);
}
// A quiet's start or end, decided in this request.
type QuietEdge = {quiet:Quiet;edge:OnCallAfter['edge']};
const pendingQuiets = new WeakMap<State,Map<string,QuietEdge>>();
export function markQuietEdge(state:State,alert:Alert,quiet:Quiet,edge:OnCallAfter['edge']) {
  let ids = pendingQuiets.get(state);
  if(!ids)pendingQuiets.set(state,ids=new Map());
  ids.set(alert.id,{quiet,edge});
}
/** Maintenance ended in this sweep with the alert still open. */
const pendingWindows = new WeakMap<State,Set<string>>();
export function markWindowEnd(state:State,alert:Alert) {
  let ids = pendingWindows.get(state);
  if(!ids)pendingWindows.set(state,ids=new Set());
  ids.add(alert.id);
}
/** Called by intake writers before their workspace write; a no-op unless this request opened a generation. */
export async function beginOnCall(db:D1Database,state:State,channels:()=>EnabledChannels) {
  if(!pendingStarts.get(state)?.size&&!pendingQuiets.get(state)?.size)return {sql:'1=1',values:[] as number[]};
  const [control,policies,schedules] = await db.batch<{data:string;revision:number}>([db.prepare('SELECT revision FROM paging_control WHERE id=1'),db.prepare('SELECT data FROM paging_policies ORDER BY rowid'),db.prepare('SELECT data FROM paging_schedules ORDER BY rowid')]);
  const revision=control.results[0]?.revision;
  if(!Number.isSafeInteger(revision))fail('Scheduling storage unavailable',503);
  startOnCall(state,policies.results.map(r=>JSON.parse(r.data)),schedules.results.map(r=>JSON.parse(r.data)),Date.now(),channels());
  return {sql:'EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)',values:[revision]};
}

export function stepRecords(state:State,run:OnCallRun,step:number,member:string|null,from:number,at:number):OnCallRecord[] {
  const base = {step,member,contact:null,rule:null,dueAt:iso(from),recordedAt:iso(at),state:'recorded' as const,sender:'none' as const},id = stepBase(state.alerts.find(alert=>'on-call:'+alert.id===run.id),run,step);
  if(member===null)return [{id:`${id}no-one-on-call`,...base,outcome:`No one on call at step ${step}; operator action required`}];
  const {contacts,rules} = memberNotificationRules(state,member);
  const matching = rules.filter(rule=>rule.urgency===run.urgency&&(run.policy.revision!==0||contacts.some(contact=>contact.id===rule.contact&&pageChannel(contact))));
  if(!matching.length)return [{id:`${id}${member}:no-rule`,...base,outcome:`No ${run.urgency}-urgency notification rule for this person`}];
  return matching.map(rule=>{
    const contact=structuredClone(contacts.find(c=>c.id===rule.contact)!);
    // A saved SMS number has no sending role and need not follow each alert.
    if(contact.type==='sms'){contact.address='';contact.countryCode=null;}
    return {id:id+rule.id,step,member,contact,rule:structuredClone(rule),
      dueAt:iso(from+rule.delayMinutes*60000),recordedAt:null,state:'pending',sender:'none',outcome:'Awaiting due time'};
  });
}
export type DuePage = {alert: Alert; run: OnCallRun; record: OnCallRecord};
export type EnabledChannels = {email:boolean;text:boolean};
export function pageChannel(contact: Contact | null) {
  return contact?.type==='email' ? 'email' : contact?.type==='sms' ? 'text' : null;
}
export const sends = ({contact}:OnCallRecord,channels:EnabledChannels) => {const channel = pageChannel(contact);return !!channel&&channels[channel];};
function recordDue(alert:Alert,run:OnCallRun,at:number,limit:number,options:{due:DuePage[];channels:EnabledChannels}|{defer:EnabledChannels}) {
  const channels = 'defer' in options ? options.defer : options.channels;
  for(const record of run.records) {
    const recordedAt=Math.min(at,limit);
    if(record.state!=='pending'||Date.parse(record.dueAt)>recordedAt)continue;
    const channel=pageChannel(record.contact);
    if(channel) {
      // Admission leaves configured delivery channels pending for the scheduled sender.
      if('defer' in options && channels[channel])continue;
      if('due' in options)options.due.push({alert,run,record});
    }
    record.state='recorded';record.recordedAt=iso(recordedAt);record.outcome=unsentOutcome(record.contact,channels)??'Notification recorded';
  }
}
/** After a standstill several rules and steps can ask the same person in one sweep. Only the last of those pages goes to each of
 * their contacts. */
function onceEach(due:DuePage[]):DuePage[] {
  const asks=({alert,record}:DuePage)=>JSON.stringify([alert.id,record.member,record.contact?.id]), last=new Map(due.map(page=>[asks(page),page]));
  return due.filter(page=>{
    if(last.get(asks(page))===page)return true;
    page.record.state='stopped';page.record.recordedAt=null;page.record.outcome='Another page to this address leaves now';
    return false;
  });
}
/** The run of an alert that joined an answered outage. It mails the person at work on it and pages nobody. */
export const tellingText = 'Told by mail; this outage was already answered';
export const telling = (run:OnCallRun) => run.outcome===tellingText;
function end(run:OnCallRun,state:'stopped'|'completed',at:number,outcome:string) {
  for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome=outcome;}
  run.state=state;run.endedAt=iso(at);if(!telling(run)||state==='stopped')run.outcome=outcome;
}
const linkedIncidents = (state:State,alert:Alert) => state.incidents.filter(i=>i.alerts.includes(alert.id));
// A run opens in the alert's first unmerged incident. A raise keeps the earlier epoch's incident while the alert is still
// linked to it, as after a merge; when a split has moved the alert away it opens in the alert's current incident instead.
const runIncident = (state:State,alert:Alert,raise?:OnCallRaise) => {
  const linked = linkedIncidents(state,alert);
  return linked.find(i=>i.id===raise?.prior?.incident) ?? linked.find(i=>!i.mergedInto) ?? null;
};
export const assignedText = (run:OnCallRun,name:string|null,legacy=false) => name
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

function assignRotaPrimary(state:State,alert:Alert,first:Event,schedules:Schedule[],t0:number) {
  // An alert that waited for maintenance to end goes to whoever is on call then. What was decided at its admission stands.
  const waited = heldByWindow(first);
  if(alert.owner!==null||alert.coordination||!waited&&(first.decision.policy!==null||first.decision.action!=='unmatched'))return;
  const staffed=unmatchedRotaPrimary(state,first.service,schedules,waited?t0:Date.parse(first.acceptedAt));
  if(!staffed)return;
  if(waited){alert.owner=staffed.primary;return;}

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
export function rulePolicy(state:State,service:string,member:string|null,urgency:OnCallRun['urgency'],channels:EnabledChannels):RotaTiming|undefined {
  if(!member)return;
  const {contacts,rules} = memberNotificationRules(state,member);
  const delays = rules.filter(rule=>{
    const channel=pageChannel(contacts.find(contact=>contact.id===rule.contact)??null);
    return rule.urgency===urgency&&channel!==null&&channels[channel];
  }).map(rule=>rule.delayMinutes);
  if(!delays.length)return;
  return {service,scheduleId:'',revision:0,secondStep:'none',primaryWaitSeconds:(Math.max(...delays)+1)*60,backupWaitSeconds:1,retrySeconds:1,maxAttempts:1};
}

export type Escalation = {direct:DirectPolicy} | {direct?:undefined;policy:RotaTiming;target:string|null};
// The saved configuration now. Only an opening admission may assign the rota primary.
export function chooseEscalation(state:State,alert:Alert,policies:EscalationPolicy[],schedules:Schedule[],t0:number,urgency:OnCallRun['urgency'],channels:EnabledChannels,first:Event|null):Escalation|undefined {
  const saved = servicePolicy(policies,alert.service!);
  const direct=directPolicies(state).find(p=>p.active&&p.data.services.includes(alert.service!));
  if(direct&&!saved&&!alert.coordination?.assignee&&!alert.owner)return {direct};
  if(!saved&&first)assignRotaPrimary(state,alert,first,schedules,t0);
  const schedule = saved ? schedules.find(s=>s.id===saved.scheduleId) : undefined;
  const target = alert.coordination?.assignee ?? alert.owner ?? (schedule ? coverage(schedule,state.members,t0).primary : null);
  const policy = saved ? {...saved,secondStep:saved.secondStep??'backup'} : rulePolicy(state,alert.service!,target,urgency,channels);
  return policy&&{policy,target};
}
// A raise keeps the run's saved or direct policy; configuration changes cannot rewrite it. A step that ended early because
// nobody could be told gets its saved wait back, because this run asks the step again: the wait saved now when that is longer.
function keptEscalation(state:State,alert:Alert,policy:OnCallRun['policy'],policies:EscalationPolicy[],schedules:Schedule[],t0:number):Escalation|undefined {
  if(policy.secondStep==='direct'){const direct=currentDirect(state,policy);return direct&&{direct};}
  const schedule = schedules.find(s=>s.id===policy.scheduleId), saved = servicePolicy(policies,alert.service!);
  const same = saved?.scheduleId===policy.scheduleId ? saved : undefined;
  const waits = same?.revision===policy.revision ? same : {...policy,primaryWaitSeconds:Math.max(policy.primaryWaitSeconds,same?.primaryWaitSeconds??0),
    backupWaitSeconds:policy.thirdWaitSeconds??policy.backupWaitSeconds};
  return {policy:{...waits,secondStep:policy.secondStep},target:alert.coordination?.assignee ?? alert.owner ?? (schedule ? coverage(schedule,state.members,t0).primary : null)};
}
export function openRun(state:State,alert:Alert,escalation:Escalation,schedules:Schedule[],t0:number,now:number,urgency:OnCallRun['urgency'],channels:EnabledChannels,origin:Pick<OnCallRun,'raise'|'after'>={}) {
  const {raise} = origin;
  const {direct} = escalation;
  if(direct){
    const {levels,repeatCount}=direct.data;
    const deadline=iso(t0+levels[0].delayMinutes*60000);
    const run:OnCallRun={id:'on-call:'+alert.id,paging:'off',automatic:false,label:'no sender',state:'running',
      policy:{id:direct.id,revision:direct.revision,service:alert.service!,scheduleId:'',secondStep:'direct',waits:levels.map(l=>l.delayMinutes),repeatCount},
      urgency,incident:runIncident(state,alert,raise)?.id??null,assignee:null,
      startedAt:iso(t0),secondStepAt:deadline,endsAt:deadline,step:1,endedAt:null,outcome:'',records:[],...origin};
    enterLevel(state,alert,run,direct,t0,now,stepRecords);
    recordDue(alert,run,now,Date.parse(deadline)-1,{defer:channels});
    endEmptyStep(state,run,schedules,now,channels);
    return alert.onCall=run;
  }
  const {policy,target} = escalation;
  const {revision,scheduleId,secondStep,primaryWaitSeconds,backupWaitSeconds,retrySeconds,maxAttempts,thirdStep} = policy;
  const incident = runIncident(state,alert,raise);
  const run:OnCallRun = {id:'on-call:'+alert.id,paging:'off',automatic:false,label:'no sender',state:'running',
    policy:{service:alert.service!,revision,scheduleId,secondStep,primaryWaitSeconds,backupWaitSeconds,retrySeconds,maxAttempts,...(thirdStep?{thirdStep}:{})},
    urgency,incident:incident?.id??null,assignee:target,startedAt:iso(t0),
    secondStepAt:iso(t0+primaryWaitSeconds*1000),endsAt:iso(t0+(primaryWaitSeconds+(secondStep==='none'?0:backupWaitSeconds))*1000),
    step:1,endedAt:null,outcome:'Step 1 recorded',records:[],...origin};
  run.records = stepRecords(state,run,1,target,t0,now);
  recordDue(alert,run,now,Date.parse(run.secondStepAt)-1,{defer:channels});
  endEmptyStep(state,run,schedules,now,channels);
  alert.onCall = run;
  if(target){alert.owner??=target;if(alert.obligation)alert.obligation.target={kind:'user',id:target};}
  const assigned = 'on-call-assigned:'+run.id;
  if(incident&&incident.state==='declared'&&!incident.assignee&&!incident.commander&&!incident.timeline.some(e=>e.id===assigned)) {
    if(target){incident.assignee=target;run.assignee=target;}
    incident.revision++;
    incident.timeline.push({id:assigned,at:iso(now),actor:onCallActor,kind:'on-call-assigned',text:assignedText(run,target&&(state.members.find(m=>m.id===target)?.name??target))});
  }
  return run;
}

/** A later trigger raised the alert to high urgency. An unanswered run restarts its high-urgency rules at that event. */
function raiseOnCall(state:State,alert:Alert,eventId:string,policies:EscalationPolicy[],schedules:Schedule[],now:number,channels:EnabledChannels) {
  const event = state.events.find(e=>e.id===eventId), prior = alert.onCall;
  // Stopped work and answered alerts stay as they are. A high run never repeats.
  if(!event||alert.urgency!=='high'||prior&&(prior.urgency==='high'||prior.state==='stopped'&&!wasReleased(state,alert))||endReason(state,alert)||answerReason(state,alert))return;
  const t0 = Date.parse(event.acceptedAt);
  const escalation = prior&&prior.policy.revision!==0 ? keptEscalation(state,alert,prior.policy,policies,schedules,t0)
    : chooseEscalation(state,alert,policies,schedules,t0,'high',channels,null);
  if(!escalation)return;
  let epoch:OnCallEpoch|null = null;
  if(prior) {
    // Earlier records, deliveries and outcomes stay; pending low-urgency records will not be due.
    for(const r of prior.records)if(r.state==='pending'){r.state='stopped';r.outcome=raisedText;}
    if(prior.state==='running'){prior.state='stopped';prior.endedAt=iso(now);prior.outcome=raisedText;}
    epoch = Object.fromEntries(epochKeys.map(key=>[key,prior[key]])) as OnCallEpoch;
  }
  const run = openRun(state,alert,escalation,schedules,t0,now,'high',channels,{raise:{event:event.id,prior:epoch},...(prior?.after?{after:prior.after}:{})});
  if(prior)run.records.unshift(...prior.records);
}

/** A quiet stops what is running. Lowering then uses the low-urgency rules; its end pages again if nobody has answered. */
function moveQuiet(state:State,alert:Alert,{quiet,edge}:QuietEdge,policies:EscalationPolicy[],schedules:Schedule[],now:number,channels:EnabledChannels) {
  const prior = alert.onCall, running = prior?.state==='running';
  if(running)end(prior,'stopped',now,edge==='start'?quietedText(quiet):'Stopped: the quiet time ended');
  if(edge==='start'&&(quiet.mode==='hold'||!running)||alert.state!=='active'||alert.suppressed||alert.service===null||stopReason(state,alert))return;
  const first = openingEvent(state,alert);if(!first)return;
  const t0 = Date.parse(edge==='start'?quiet.at:quietEnd(quiet)), urgency = alert.urgency??'high';
  // The person this escalation picked earlier may be off call by now.
  if(prior&&!alert.coordination?.assignee&&alert.owner===prior.assignee&&first.decision.owner!==alert.owner)alert.owner=null;
  const escalation = prior&&prior.policy.revision!==0&&keptEscalation(state,alert,prior.policy,policies,schedules,t0)||chooseEscalation(state,alert,policies,schedules,t0,urgency,channels,first);
  if(!escalation)return;
  if(alert.obligation?.target.kind==='user')alert.obligation.target={kind:'service',id:alert.service};
  openRun(state,alert,escalation,schedules,t0,now,urgency,channels,{after:{quiet:quiet.id,edge,prior:prior??null}});
}
export const quietedText = (quiet:Quiet) => `Stopped: ${quiet.mode==='hold'?'pages held':'lowered to low urgency'} until ${quiet.until}`;

export function startOnCall(state:State,policies:EscalationPolicy[],schedules:Schedule[],now:number,channels:EnabledChannels) {
  const ids = pendingStarts.get(state);
  pendingStarts.delete(state);
  const edges = pendingQuiets.get(state);
  pendingQuiets.delete(state);
  const windows = pendingWindows.get(state);
  pendingWindows.delete(state);
  for(const id of windows??[]) {
    const alert = state.alerts.find(a=>a.id===id), first = alert&&openingEvent(state,alert);
    // Already paged before or after the maintenance, answered, or held by a quiet time that has its own end.
    if(!alert||!first||!heldByWindow(first)||alert.onCall||stopReason(state,alert)||liveQuiet(state,alert,now)?.mode==='hold')continue;
    const urgency = alert.urgency??'high', escalation = chooseEscalation(state,alert,policies,schedules,now,urgency,channels,first);
    if(escalation)openRun(state,alert,escalation,schedules,now,now,urgency,channels);
  }
  for(const [id,edge] of edges??[]) {
    const alert = state.alerts.find(a=>a.id===id);
    if(alert)moveQuiet(state,alert,edge,policies,schedules,now,channels);
  }
  for(const [id,eventId] of ids??[]) {
    const alert = state.alerts.find(a=>a.id===id);
    if(!alert||alert.state!=='active'||alert.suppressed||alert.service===null)continue;
    const first = openingEvent(state,alert);
    if(!first||liveQuiet(state,alert,now)?.mode==='hold')continue;
    if(eventId!==first.id||alert.onCall&&eventId!==alert.events[0]){raiseOnCall(state,alert,eventId,policies,schedules,now,channels);continue;}
    if(alert.onCall)continue;
    const t0 = Date.parse(first.acceptedAt), urgency = alert.urgency??'high';
    const escalation = chooseEscalation(state,alert,policies,schedules,t0,urgency,channels,first);
    if(escalation)openRun(state,alert,escalation,schedules,t0,now,urgency,channels);
  }
}
export const directGoneText = 'Direct policy paused or changed';
/** The alert is over, or its policy no longer applies. */
function endReason(state:State,alert:Alert):string|null {
  const policy=alert.onCall?.policy;
  if(policy?.secondStep==='direct'&&!currentDirect(state,policy))return directGoneText;
  if(alert.state==='recovered')return isPageAlert(alert)?'Stopped: page closed':'Stopped by source recovery';
  if(linkedIncidents(state,alert).some(i=>i.state==='resolved'))return 'Stopped: incident resolved';
  if(alert.coordination?.state==='closed')return 'Stopped: alert closed';
  return null;
}
function answerReason(state:State,alert:Alert):string|null {
  if(linkedIncidents(state,alert).some(i=>i.state!=='declared'))return 'Stopped: incident acknowledged';
  return alert.coordination?.state==='acknowledged' ? 'Stopped: alert acknowledged' : null;
}
/** Telling the person at work is no page, so the answer it follows does not stop it. */
export function stopReason(state:State,alert:Alert):string|null {
  return endReason(state,alert) ?? (alert.onCall&&telling(alert.onCall) ? null : answerReason(state,alert));
}
/** How long the service gives its first person. An update that has waited as long for the mail service as a page waits for
 * an answer has failed: from then on somebody else would hear of the alert sooner. */
function firstWait(alert:Alert,run:OnCallRun):number {
  // An alert that paged again since it opened gave its first person their wait from then on.
  const again = alert.coordination?.history.findLast(entry=>isShared(entry)&&entry.text===pagesAgainText)?.at;
  const from = Math.max(Date.parse(run.startedAt),again?Date.parse(again):0),seconds = (Date.parse(run.secondStepAt)-from)/1000;
  return run.policy.revision===0||seconds<=0 ? 300 : seconds;
}
/** What a run without a saved escalation may keep of an earlier one: the pages its first step made. A rule whose time never came made none. */
export const firstPages = (run:OnCallRun) => run.records.filter(r=>!currentRecord(run,r)||r.step===1&&r.state==='recorded'&&pageChannel(r.contact));
/** One message for each address, however many reminders the rules hold. */
export const oncePerAddress = (records:OnCallRecord[]) => [...records].sort((a,b)=>a.dueAt.localeCompare(b.dueAt))
  .filter((r,index,all)=>all.findIndex(other=>other.member===r.member&&other.contact!.id===r.contact!.id)===index);
/** The run of an alert now only mails the person who answered its outage. False when that person has no email rule for it. */
export function tellOnCall(state:State,alert:Alert,member:string,now:number):boolean {
  const run = alert.onCall!,policy = rulePolicy(state,alert.service!,member,run.urgency,{email:true,text:false});
  if(!policy)return false;
  const from = Date.parse(run.startedAt);
  const told:OnCallRun = {...run,state:'running',endedAt:null,policy,assignee:member,step:1,outcome:tellingText,records:[]};
  const mails = oncePerAddress(stepRecords(state,told,1,member,from,now).filter(r=>pageChannel(r.contact)==='email'));
  told.records = [...firstPages(run),...mails.map(r=>({...r,id:toldId(told,r.rule!.id,now)}))];
  // Each address gets one mail, so a later reminder to it makes nobody wait.
  const last = Math.max(...mails.map(r=>Date.parse(r.dueAt)))-from;
  policy.primaryWaitSeconds = Math.min(86_460,Math.max(last/1000+60,Math.ceil((now-from)/1000+firstWait(alert,run))));
  told.secondStepAt = told.endsAt = iso(from+policy.primaryWaitSeconds*1000);
  alert.onCall = told;
  return true;
}
// An incident is acknowledged as a whole, in the request that this write belongs to.
const justNow = 10_000;
/** Every workspace write: acknowledgment, resolution or recovery ends later records (records already due stay recorded). */
export function stopOnCall(state:State,now:number) {
  for(const {alert,answer,given} of shareAnswers(state,now)) {
    const run = alert.onCall;
    if(!run||run.state==='stopped'||telling(run))continue;
    // An alert that nobody was paged for yet: the person who answered is told of it by mail.
    if(run.state==='running'&&!run.records.some(r=>r.state==='recorded'&&pageChannel(r.contact))&&tellOnCall(state,alert,answer.atWork,now))continue;
    // Its pages may not have gone out.
    if(given||now-answer.at<justNow)markAnswered(state,alert);
  }
  for(const alert of state.alerts) {
    const run = alert.onCall;if(run?.state!=='running')continue;
    const reason = stopReason(state,alert);if(!reason)continue;
    end(run,'stopped',now,reason);
  }
}
const stepOf = (run:OnCallRun) => run.records.filter(r=>r.step===run.step&&currentRecord(run,r));
/** A rule still to come in the step under way. One that falls after the step, or whose channel is off, tells nobody in it. */
const comes = (run:OnCallRun,record:OnCallRecord,channels:EnabledChannels) => record.state==='pending'&&sends(record,channels)&&
  Date.parse(record.dueAt)<boundary(run.startedAt,run.policy,run.step);
/** A page ended without being sent and nobody else was told in its step. Waiting any longer reaches nobody,
 * so the step's wait ends now and the next person is due. A rule still to come in the step keeps its time. */
export function endStepWait(state:State,{alert:id,record:recordId}:{alert:string;record:string},now:number,channels:EnabledChannels) {
  const run = state.alerts.find(alert=>alert.id===id)?.onCall;
  if(run?.state!=='running')return;
  const page = stepOf(run).find(r=>r.id===recordId);
  if(page&&!stepOf(run).some(r=>comes(run,r,channels))&&shortenStep(run,now))page.outcome = 'Nobody could be told; the next step began without waiting';
}
/** A step with nobody on call, no rule or no sender leaves no page to refuse, so its wait ends as it begins.
 * The end stays ahead of this sweep: one that has passed already would leave the due index. */
function endEmptyStep(state:State,run:OnCallRun,schedules:Schedule[],now:number,channels:EnabledChannels) {
  const step = stepOf(run);
  if(step.length&&step.every(r=>r.state==='recorded' ? !r.rule||isUnsent(r) : !comes(run,r,channels))&&!backupComes(state,run,schedules,now))shortenStep(run,now,1);
}
/** Nobody is backup yet, but somebody is by the time the step's saved wait ends. Going on now would never ask them. */
function backupComes(state:State,{policy,step,secondStepAt}:OnCallRun,schedules:Schedule[],now:number):boolean {
  const schedule = step===1&&policy.secondStep==='backup'&&!policy.thirdStep ? schedules.find(s=>s.id===policy.scheduleId) : undefined;
  return !!schedule&&coverage(schedule,state.members,now).backup===null&&coverage(schedule,state.members,Date.parse(secondStepAt)).backup!==null;
}
/** Ends the wait of the step under way. False when nobody follows it, or it is over as soon anyway. `ahead`: the step told nobody. */
function shortenStep(run:OnCallRun,now:number,ahead:0|1=0):boolean {
  const policy = run.policy, from = boundary(run.startedAt,policy,run.step-1);
  const last = Math.max(0,...stepOf(run).filter(r=>r.state==='recorded').map(r=>Date.parse(r.dueAt)-from));
  if(policy.secondStep==='direct') {
    // A repeat may ask somebody else at the same level, so only the wait of this one ends. A run too long to write out reuses the
    // wait in each repeat: only a page that was refused in the first pass ends it there.
    const all = writtenOut(policy),waits = all??policy.waits;
    const wait = Math.max(1,Math.floor((now-from)/60000)+ahead,last/60000+1);
    if(!all&&ahead||run.step>waits.length||run.step===totalSteps(policy)||wait>=waits[run.step-1])return false;
    waits[run.step-1] = wait;
    const timing = run.policy = {...policy,waits,repeatCount:all ? 0 : policy.repeatCount};
    run.secondStepAt = iso(boundary(run.startedAt,timing,1));run.endsAt = iso(boundary(run.startedAt,timing,run.step));
  } else {
    const wait = Math.max(1,Math.floor((now-from)/1000)+ahead,last/1000+1);
    const waits = run.step===1 ? 'primaryWaitSeconds' : 'backupWaitSeconds';
    // Asking the first person once more helps only when somebody else follows them.
    if(run.step===totalSteps(policy)||policy.secondStep==='primary'&&!policy.thirdStep||wait>=policy[waits])return false;
    if(run.step===2)policy.thirdWaitSeconds = policy.backupWaitSeconds;
    policy[waits] = wait;
    run.secondStepAt = iso(boundary(run.startedAt,policy,1));run.endsAt = iso(boundary(run.startedAt,policy,2));
  }
  return true;
}
/** Record due rules and hand page attempts to the scheduled sender. A rule for a channel that is off says so in its record. */
export function advanceOnCall(state:State,schedules:Schedule[],now:number,channels:EnabledChannels,unheard:Unheard=new Map()) {
  stopOnCall(state,now);
  const due:DuePage[] = [];
  const goesOn = (alert:Alert,run:OnCallRun) => {
    const waiting = unheard.get(alert.id);
    if(!waiting||!waitForLateRule(alert,run,waiting,channels,due.some(page=>page.alert===alert),now))return false;
    recordDue(alert,run,now,Date.parse(run.endsAt)-1,{due,channels});
    return true;
  };
  for(const alert of state.alerts) {
    const run = alert.onCall;if(run?.state!=='running')continue;
    if(run.policy.secondStep==='direct'){
      const row=currentDirect(state,run.policy)!;
      // endsAt is the current level boundary used by the existing due index.
      while(now>=Date.parse(run.endsAt)){
        const next=Date.parse(run.endsAt);
        // A level that came and went while the minute job stood still is caught up on, as a rota's is.
        recordDue(alert,run,now,next-1,{due,channels});
        if(run.step===totalSteps(run.policy)){if(goesOn(alert,run))break;end(run,'completed',now,'Direct escalation completed');break;}
        for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome='Level wait ended';}
        run.step++;
        run.endsAt=iso(boundary(run.startedAt,run.policy,run.step));
        enterLevel(state,alert,run,row,next,now,stepRecords);
      }
      if(run.state==='running')recordDue(alert,run,now,Date.parse(run.endsAt)-1,{due,channels});
      if(run.state==='running')endEmptyStep(state,run,schedules,now,channels);
      continue;
    }
    const second = Date.parse(run.secondStepAt), ends = Date.parse(run.endsAt);
    if(run.policy.secondStep==='none'&&now>=ends){recordDue(alert,run,now,ends-1,{due,channels});if(!goesOn(alert,run))end(run,'completed',now,'Escalation ended after step 1; nobody else is paged');continue;}
    if(run.step===1&&now>=second&&run.policy.secondStep!=='none') {
      recordDue(alert,run,now,second-1,{due,channels});
      for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome='Step 1 wait ended';}
      const schedule = schedules.find(s=>s.id===run.policy.scheduleId), held = schedule ? coverage(schedule,state.members,second) : null;
      run.records.push(...stepRecords(state,run,2,held?.[run.policy.secondStep]??null,second,now));
      run.step = 2;run.outcome = `Step 2 (${run.policy.secondStep} on call) recorded`;
    }
    recordDue(alert,run,now,ends-1,{due,channels});
    if(now<ends){endEmptyStep(state,run,schedules,now,channels);continue;}
    const named = run.policy.thirdStep;
    if(named&&run.step===2) {
      for(const r of run.records)if(r.state==='pending'){r.state='stopped';r.outcome='Step 2 wait ended';}
      run.records.push(...stepRecords(state,run,3,available(state,named)?named:null,ends,now));
      // As in a direct escalation, endsAt moves to the end of the step under way.
      run.step = 3;run.endsAt = iso(boundary(run.startedAt,run.policy,3));run.outcome = 'Step 3 (named person) recorded';
      recordDue(alert,run,now,Date.parse(run.endsAt)-1,{due,channels});
    }
    if(now>=Date.parse(run.endsAt)&&!goesOn(alert,run))end(run,'completed',now,`Escalation ended after step ${run.step}; nobody else is paged`);
  }
  return onceEach(due);
}
export function holdOnCall(state:State) {
  for(const alert of state.alerts)if(alert.onCall?.state==='running')end(alert.onCall,'stopped',Date.now(),'Restored inactive; will not resume');
}
export function eraseOnCallMember(alert:Alert,id:string) {
  for(const run of runs(alert.onCall))for(const r of run.records)if(r.member===id){r.contact=null;r.rule=null;if(r.state==='pending'){r.state='stopped';r.outcome='Recipient erased';}}
}
