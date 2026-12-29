import {deliveryCapacity} from '../automation/model';
import {defaultAllowance} from '../intake-rate/model';
import {directEvent,routedEvent,readinessWork,newest,oldest,age} from './storage';
import {obligationMeasurements} from './obligations';
import {authoredLimit} from '../workspace-profile';
import {storedAuthoredBytes} from '../workspace-store';
import {mailSilence,type PagingChannels} from '../paging/words';
import type {ScheduledContact,Signal,SignalState} from './types';

type Measurement={state:SignalState;values:Signal['values'];at:string|null;reason:string};
export async function readinessSignals(db:D1Database,now:number,channels:PagingChannels|null,contact:Promise<ScheduledContact>):Promise<Signal[]> {
 const observedAt=new Date(now).toISOString();
 const work=readinessWork(db);
 const definitions:{id:string;name:string;read:()=>Promise<Measurement>}[]=[
  {id:'intake',name:'Intake',read:async()=>{
   const result=await db.batch<{at:string|null;n:number;requests:number;events:number;limited:number}>([
    db.prepare(`SELECT MAX(column1) AS at FROM (VALUES
     ((SELECT MAX(json_extract(data,'$.acceptedAt')) FROM oc_changes)),
     ((SELECT MAX(json_extract(data,'$.acceptedAt')) FROM oc_events WHERE ${directEvent}=1)),
     ((SELECT MAX(json_extract(data,'$.acceptedAt')) FROM oc_events WHERE ${directEvent}=0)),
     ((SELECT MAX(json_extract(data,'$.acceptedAt')) FROM oc_intake_receipts WHERE ${routedEvent}=1)),
     ((SELECT MAX(json_extract(data,'$.acceptedAt')) FROM oc_intake_receipts WHERE ${routedEvent}=0)),
     ((SELECT MAX(json_extract(data,'$.at')) FROM oc_email_receipts WHERE json_extract(data,'$.outcome') NOT IN ('refused','quarantined'))))`),
    db.prepare("SELECT COUNT(*) AS n FROM oc_admin_audit WHERE outcome IN ('refused','failed') AND feature IN ('ingest','intake','monitoring','email','changes') AND at>=?").bind(new Date(now-3600000).toISOString()),
    db.prepare(`SELECT COALESCE(SUM(u.requests),0) AS requests,COALESCE(SUM(u.events),0) AS events,
     COALESCE(SUM(u.requests>=COALESCE(json_extract(a.data,'$.requests'),${defaultAllowance.requests})
      OR u.events>=COALESCE(json_extract(a.data,'$.events'),${defaultAllowance.events})),0) AS limited
     FROM (SELECT key_id,SUM(requests) AS requests,SUM(events) AS events
      FROM oc_key_rate_usage INDEXED BY oc_readiness_recent_usage WHERE at>? GROUP BY key_id) u
     LEFT JOIN oc_key_allowances a ON a.id=u.key_id`).bind(now-60000),
    db.prepare('SELECT COUNT(*) AS n FROM oc_key_rate_notified WHERE at>?').bind(now-60000)
   ]);
   const receipt=result[0].results[0],refusals=result[1].results[0],rate=result[2].results[0],throttles=result[3].results[0];
   return {state:refusals.n||throttles.n||rate.limited?'degraded':receipt.at?'ok':'degraded',at:receipt.at,
    values:{lastAdmittedAt:receipt.at,recentRefusals:refusals.n,refusalWindowSeconds:3600,requestsLastMinute:rate.requests,eventsLastMinute:rate.events,keysAtAllowance:rate.limited,keysThrottledLastMinute:throttles.n},
    reason:'Retained admissions and refusal audit; rolling-minute allowance usage. Silence is not proof that a sender is healthy.'};
  }},
  {id:'timers',name:'Timers',read:async()=>{
   const [incidents,outbox]=await Promise.all([work.incidents,work.outbox]);
   const pending=incidents.flatMap(row=>row.deadlines??[]).filter(row=>row.state==='pending'),past=pending.filter(row=>Date.parse(row.dueAt)<=now);
   const queued=outbox.filter(row=>row.status==='queued'),oldestQueuedAt=oldest(queued.map(row=>row.at)),oldestPastDueAt=oldest(past.map(row=>row.dueAt));
   return {state:past.length?'failing':'degraded',at:oldestPastDueAt??oldestQueuedAt,
    values:{minuteTaskDefined:true,heartbeatRecorded:false,pendingDeadlines:pending.length,pastDueUnfired:past.length,oldestPastDueAt,oldestPastDueAgeSeconds:age(oldestPastDueAt,now),queued:queued.length,oldestQueuedAt,oldestQueuedAgeSeconds:age(oldestQueuedAt,now),externalWatchBuilt:false},
    reason:'The minute task is defined; only persisted effects are observable. No heartbeat proves it ran. A missed-deadline watch needs an external observer and is not built.'};
  }},
  {id:'authority',name:'Main and standby authority',read:async()=>{
   const control=await db.prepare('SELECT revision FROM workspace_control WHERE id=1').first<{revision:number}>();
   return {state:control?'degraded':'failing',at:null,values:{main:control?'single-installation':'missing',workspaceRevision:control?.revision??null,standby:'not-provided',fencingProven:false},reason:'One installation coordinates. No independent standby, authority lease, takeover or split-site fencing is provided.'};
  }},
  {id:'configuration',name:'Configuration freshness',read:async()=>{
   const results=await db.batch<{at:string|null;n:number}>([
    db.prepare("SELECT MAX(at) AS at FROM oc_admin_audit WHERE outcome='accepted' AND paging_after>paging_before AND (kind='paging.schedules' OR feature='schedules' OR kind LIKE 'schedule.%')"),
    db.prepare(`SELECT MAX(at) AS at FROM (
     SELECT MAX(at) AS at FROM oc_admin_audit WHERE outcome='accepted' AND (workspace_after>workspace_before OR paging_after>paging_before) AND kind IN ('command.policy','paging.policies','schedule.policy')
     UNION ALL SELECT MAX(json_extract(data,'$.at')) FROM oc_audit WHERE json_extract(data,'$.kind') IN ('policy','urgency-rule','response-policy','user-assignment','acknowledgment-timeout'))`),
    db.prepare(`SELECT MAX(at) AS at FROM (
     SELECT MAX(at) AS at FROM oc_admin_audit WHERE outcome='accepted' AND workspace_after>workspace_before AND kind IN ('command.service','command.service-dependencies','command.service-template')
     UNION ALL SELECT MAX(json_extract(data,'$.at')) FROM oc_audit WHERE json_extract(data,'$.kind') IN ('service','service-dependencies','service-template','urgency-rule','response-policy','user-assignment','acknowledgment-timeout'))`),
    db.prepare('SELECT COUNT(*) AS n FROM paging_schedules'),db.prepare('SELECT COUNT(*) AS n FROM oc_policies'),db.prepare('SELECT COUNT(*) AS n FROM oc_services')]);
   const [schedule,policy,service]=results.slice(0,3).map(r=>r.results[0].at);
   return {state:schedule&&policy&&service?'ok':'degraded',at:newest([schedule,policy,service]),values:{schedules:results[3].results[0].n,policies:results[4].results[0].n,services:results[5].results[0].n,scheduleChangedAt:schedule,scheduleAgeSeconds:age(schedule,now),policyChangedAt:policy,policyAgeSeconds:age(policy,now),serviceChangedAt:service,serviceAgeSeconds:age(service,now)},reason:'Last retained accepted change per category, not a synchronization guarantee. A missing timestamp is unknown; no maximum configuration age is defined.'};
  }},
  {id:'delivery',name:'Delivery backlog',read:async()=>{
   const rows=await work.outbox,count=(status:string)=>rows.filter(row=>row.status===status).length;
   const unfinished=rows.filter(row=>['queued','sending','failed'].includes(row.status)),failed=count('failed'),uncertain=count('uncertain'),interrupted=count('interrupted'),terminal=count('terminal');
   const oldestAt=oldest(unfinished.map(row=>row.at));
   return {state:failed||uncertain||terminal||unfinished.length>=deliveryCapacity?'failing':unfinished.length||interrupted?'degraded':'ok',at:oldestAt,
    values:{unfinished:unfinished.length,capacity:deliveryCapacity,availableSlots:Math.max(0,deliveryCapacity-unfinished.length),queued:count('queued'),sending:count('sending'),failed,uncertain,interrupted,terminal,oldestUnfinishedAt:oldestAt},reason:'Response events can go to approved recipients even with paging off. Queued, sending and failed events occupy slots. Uncertain, interrupted and stopped events do not retry automatically. Reading this list sends nothing.'};
  }},
  {id:'waiting-pages',name:'Pages waiting to be sent',read:async()=>{
   const {pages}=await contact;
   if(!pages||!channels)throw Error('Page observations unavailable');
   const n=pages.email.pending+pages.text.pending, since=oldest([pages.email.oldestWaitingAt,pages.text.oldestWaitingAt]);
   // The legacy field describes relay availability, never a receipt for a warning.
   const fallback=!channels.email||channels.text==='not-configured'?false:channels.text==='on'?true:null;
   return {state:n?'failing':channels.email&&!fallback?'degraded':'ok',at:since,values:{waiting:n,oldestWaitingAt:since,ownerToldByText:fallback},
    reason:'Waiting pages may have no attempts yet. If a sender gave no answer, the page may already have arrived. Each retry depends on the channel, alert and current rules.'+mailSilence(channels)};
  }},
  {id:'records',name:'Room for people’s records',read:async()=>{
   const usedBytes=await storedAuthoredBytes(db),percentUsed=Math.floor(usedBytes/authoredLimit*100);
   return {state:percentUsed>=100?'failing':percentUsed>=80?'degraded':'ok',at:null,values:{usedBytes,limitBytes:authoredLimit,roomLeftBytes:Math.max(0,authoredLimit-usedBytes),percentUsed},
    reason:'Incidents, notes, rotas, settings and their history that people and agents write. When full, new records and changes are refused; alarms, pages and answers are not. Export a copy and plan for more room at 80 per cent.'};
  }},
  {id:'obligations',name:'Failed and unanswered obligations',read:async()=>{
   const values=await obligationMeasurements(db,now,work);
   return {state:values.unanswered||values.overdue||values.deadlineFailures||values.failedWorkflowSteps||values.uncertain?'failing':values.interrupted?'degraded':'ok',at:values.oldestKnownAt,values,reason:'Recorded no-sender obligations, overdue unfired deadlines and interrupted or uncertain response work. These are custody records, never delivery receipts; unknown obligation times have no invented age.'};
  }},
 ];
 return Promise.all(definitions.map(async({id,name,read})=>{
  try {const {at,...measurement}=await read();return {id,name,...measurement,observedAt,ageSeconds:age(at,now)};}
  catch {return {id,name,state:'unavailable' as const,observedAt,ageSeconds:null,values:{},reason:'This signal’s durable source could not be read. No result is confirmed for this signal.'};}
 }));
}
