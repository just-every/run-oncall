// A page somebody asked for, from the agent door or the app, to captured mail.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {agentRuntime,agentReadSnapshot,assertAgentReadUnchanged} from './agent-door-runtime.mjs';
import {ownerDoor} from './worker.mjs';
import {autonomousPolicy,heldPolicy} from '../src/modules/agent-door/conformance/crypto.mjs';

const minute=60_000,start=Math.floor(Date.now()/minute)*minute,mail=[];
let now=start,bounce=()=>false;
const w=await agentRuntime({clock:start,pagingRecorder:{
 bindings:{MAIL_PROVIDER:'resend',MAIL_RECIPIENTS:'any',MAIL_API_KEY:randomBytes(16).toString('hex'),MAIL_FROM:'Oncall <oncall@kilnbook.invalid>'},
 async fetch(request){
  assert.equal(request.url,'https://api.resend.com/emails','Only the captured mail sender may be reached');
  const {to,text}=await request.json();
  if(bounce([to].flat()[0],text))return Response.json({message:'Synthetic refusal'},{status:422});
  mail.push({to:[to].flat()[0],text});
  return Response.json({id:'mail-'+mail.length});
 }}});
try{
 const api=async(path,input,status=200)=>{const response=await w.http(path,input);assert.equal(response.status,status,path+' '+await response.clone().text());return response.json()};
 const tick=async minutes=>{now+=minutes*minute;await w.time(now);await w.renewPolicy();
  const response=await fetch(w.origin+'/cdn-cgi/local/scheduled');assert.equal(response.status,200);await response.body?.cancel()};
 const sent=()=>mail.splice(0).map(message=>message.to);
 const error=answer=>answer.result?._meta?.['com.runeditrun/error']??answer.body.error?.data;
 const call=async(name,args,bearer)=>w.tool('oncall.'+name,{...args,idempotency_key:args.idempotency_key??randomUUID()},{},bearer);
 const done=answer=>{assert.equal(answer.result?.isError,false,JSON.stringify(answer.body));return answer.result.structuredContent.data??answer.result.structuredContent};
 const incident=async id=>(await api('/api/state')).incidents.find(row=>row.id===id);
 const person=async(name,role,address,low=false)=>{
  const member=await api('/api/members',{name,role,password:randomBytes(16).toString('hex')},201);
  const contacts=[{id:'work',type:'email',label:'Work email',address,countryCode:null}],rules=[{id:'now',contact:'work',delayMinutes:0,urgency:'high'}];
  if(low){
   contacts.push({id:'relay',type:'sms',label:'No text sender',address:'',countryCode:null});
   rules.push({id:'text',contact:'relay',delayMinutes:1,urgency:'low'},{id:'later',contact:'work',delayMinutes:3,urgency:'low'});
  }
  await api('/api/members/'+member.id+'/notification-rules',{revision:0,contacts,rules});
  return member;
 };
 const tom=await person('Tom Okafor','responder','tom@kilnbook.invalid',true),priya=await person('Priya Raman','admin','priya@kilnbook.invalid');
 const toTom='tom@kilnbook.invalid',toPriya='priya@kilnbook.invalid';
 const service=id=>api('/api/command',{type:'service',id,name:id,environment:'production',owner:priya.id,runbook:['Check the last release'],pager:''});
 await service('bookings');await service('uncovered');
 const rota=member=>({anchorLocal:'2026-01-01T00:00',periodDays:7,members:[member.id],ambiguity:'earlier'});
 const ago=minutes=>new Date(start-minutes*minute).toISOString();
 await api('/api/paging/schedules',{id:'bookings',service:'bookings',name:'Bookings rota',revision:0,timezone:'UTC',validFrom:'2026-01-01T00:00:00.000Z',validUntil:null,primary:rota(tom),backup:rota(priya),
  overrides:[{id:'away',role:'primary',member:null,start:ago(490),end:ago(485)}]});
 await api('/api/paging/policies',{service:'bookings',scheduleId:'bookings',revision:0,secondStep:'backup',primaryWaitSeconds:300,backupWaitSeconds:180,retrySeconds:10,maxAttempts:1});
 assert.equal((await w.adopt(autonomousPolicy())).status,200);
 const declare=async(title,where='bookings')=>done(await call('incidents.declare',{service:where,title,summary:'No check has failed.',severity:'critical',alerts:[],revision:(await api('/api/state')).revision})).id;
 const acknowledge=async id=>done(await call('incidents.acknowledge',{incident:id,revision:(await incident(id)).revision,member:tom.id,summary:'Tom has it'}));

 // A dry run reaches nobody: it saves its answer for administrators and leaves every record the live pages count.
 const live=async()=>Object.fromEntries(await Promise.all(['workspace_control','oc_alerts','oc_events','oc_incidents','oc_page_deliveries','oc_page_budget','oc_notification_receipts','oc_api_outbox','oc_audit'].map(async table=>[table,(await w.db.prepare(`SELECT * FROM ${table}`).all()).results])));
 // The held PagerDuty import, as its API saves it: each log entry names its incident and nothing binds the two.
 const ref=(id,type,summary)=>({id,type:type+'_reference',summary}),tomThere=ref('PTOM','user','Tom Okafor'),bookings=ref('PBOOK','service','bookings');
 const page=(kind,rows)=>[{[kind]:rows,offset:0,limit:100,total:rows.length,more:false}],ended=(id,title,from,to)=>({id,type:'incident',summary:title,title,created_at:ago(from),status:'resolved',last_status_change_at:ago(to),incident_key:id,urgency:'high',service:bookings});
 const entry=(incident,type,at,agent,extra)=>({id:`R${incident}${type}${at}`,type:type+'_log_entry',created_at:ago(at),agent,incident:ref(incident,'incident',incident),...extra});
 const door=ownerDoor({request:w.nativeRequest},w.cookie),file=await door.preview('pagerduty',JSON.stringify({
  users:page('users',[{id:'PTOM',type:'user',summary:'Tom Okafor',name:'Tom Okafor',email:toTom,role:'user',teams:[],contact_methods:[],notification_rules:[]}]),
  services:page('services',[{id:'PBOOK',type:'service',summary:'bookings',name:'bookings',status:'active',teams:[]}]),
  incidents:page('incidents',[ended('QROUND','Second round',500,480),ended('QCUT','Log cut off',400,350)]),
  log_entries:page('log_entries',[entry('QROUND','trigger',500,bookings),entry('QROUND','notify',500,bookings,{user:tomThere}),entry('QROUND','notify',489,bookings,{user:tomThere}),
   entry('QROUND','acknowledge',488,tomThere),entry('QROUND','resolve',480,bookings),entry('QCUT','trigger',400,bookings),entry('QCUT','notify',400,bookings,{user:tomThere})])}));
 assert.equal(file.status,200,JSON.stringify(file.value));assert.equal((await door.apply('pagerduty',file.value)).status,200);
 const untouched=await live();
 const wrong=await w.tool('oncall.history.dry_run',{from:'last week',to:ago(0),events:[{at:ago(500),service:'bookings',urgency:'loud'}]});
 assert.deepEqual(error(wrong).problems.map(row=>row.field).sort(),['events[0].title','events[0].urgency','from','idempotency_key'],'Everything wrong with a call comes back at once');
 const fromImport=done(await call('history.dry_run',{from:ago(600),to:ago(0)}));
 assert.deepEqual(fromImport.examples.map(row=>[row.title,row.better]),[['Second round','old'],['Log cut off',null]]);
 assert.match(fromImport.examples[0].old,/^Tom Okafor acknowledged it after 12 min\./);
 const replay=done(await call('history.dry_run',{from:ago(600),to:ago(0),events:[
  {at:ago(500),service:'bookings',title:'Bookings failing',urgency:'high',acknowledged_at:ago(488),acknowledged_by:'Tom Okafor'},
  {at:ago(400),service:'bookings',title:'Asked again',urgency:'high',acknowledged_at:ago(388),acknowledged_by:'Tom Okafor',asked:[{at:ago(400),to:'Tom Okafor'},{at:ago(390),to:'Tom Okafor'}]},
  {at:ago(300),service:'bookings',title:'Answered late',urgency:'high',acknowledged_at:ago(240),acknowledged_by:'Tom Okafor',pages:9,escalations:3,asked:[{at:ago(300),to:'Tom Okafor'},{at:ago(296),to:'Tom Okafor'}]},
  {at:ago(200),service:'bookings',title:'Answered at once',urgency:'high',acknowledged_at:ago(197),acknowledged_by:'Tom Okafor'},
  {at:ago(180),service:'bookings',title:'Answered by the second',urgency:'high',acknowledged_at:ago(173),acknowledged_by:'Priya Raman',asked:[{at:ago(180),to:'Tom Okafor'},{at:ago(175),to:'Priya Raman'}]},
  {at:ago(160),service:'bookings',title:'Closed by hand',key:'till',urgency:'high',acknowledged_at:ago(158),acknowledged_by:'Tom Okafor',resolved_at:ago(150),closed_by:'person'},
  {at:ago(140),service:'bookings',title:'Back again',key:'till',urgency:'high',acknowledged_at:ago(138),acknowledged_by:'Tom Okafor',asked:[{at:ago(140),to:'Tom Okafor'}]},
  {at:ago(130),service:'bookings',title:'Answer ran out',urgency:'high',acknowledged_at:ago(128),acknowledged_by:'Tom Okafor',asked_again_at:ago(118),asked:[{at:ago(130),to:'Tom Okafor'}]},
  {at:ago(115),service:'bookings',title:'Asked sooner',urgency:'high',acknowledged_at:ago(102),acknowledged_by:'Priya Raman',asked:[{at:ago(115),to:'Tom Okafor'},{at:ago(103),to:'Priya Raman'}]},
  {at:ago(100),service:'kiosk',title:'Kiosk offline',urgency:'high',acknowledged_at:ago(90)}]}));
 // Oncall stops after eight minutes. Who had asked again since decides a later answer; a history without the times cannot.
 const told=Object.fromEntries(replay.examples.map(row=>[row.title,row]));
 assert.deepEqual(Object.values(told).map(row=>[row.title,row.better]).sort(),[['Answer ran out','old'],['Answered at once','same'],['Answered by the second','same'],['Answered late','same'],['Asked again','old'],['Asked sooner','new'],['Back again','same'],['Bookings failing',null],['Closed by hand','same'],['Kiosk offline','old']]);
 assert.match(replay.headline,/The old service did better on 3, Oncall on 1, and for 1 nobody can tell\.$/);
 assert.match(told['Back again'].new,/^Pages Tom Okafor by email/,'Closed by hand, so the same key is a new problem');
 assert.match(told['Bookings failing'].new,/^Pages Tom Okafor by email after 1 min, then Priya Raman by email after \d min\.$/);
 assert.match(told['Bookings failing'].note,/does not say when the old service sent its messages/);
 await compareHistory({w,done,ago,fromImport,tom,priya,start});
 await tick(1);await tick(10);
 assert.deepEqual(sent(),[],'A dry run sends nothing, then or later');assert.deepEqual(await live(),untouched,'A dry run leaves every live record as it was');
 const saved='/api/move-in/dry-runs/'+replay.url.split('/').at(-1);
 assert.equal((await api(saved)).all.length,10);
 const reader=await w.memberSession('Noor Haddad','responder');
 for(const [cookie,status] of [['',401],[reader.cookie,403]]){const answer=await w.request(w.origin+saved,{headers:{Cookie:cookie}});assert.equal(answer.status,status);await answer.body?.cancel()}

 // The incident's timeline says who the request pages after its first step.
 const planned=async id=>(await incident(id)).timeline.find(entry=>entry.kind==='page').text;
 // Declaring still messages nobody. One request pages the primary once, then the backup.
 const failed=await declare('Bookings failing since release 2.4.0');
 await tick(1);assert.deepEqual(sent(),[],'A declared incident sends nothing by itself');
 const request={incident:failed,idempotency_key:randomUUID()},first=await call('incidents.page',request);
 assert.deepEqual(first.decision.classes.map(row=>row.class),['external']);
 const answer=done(first);
 assert.equal(answer.outcome,'paging');
 assert.equal(await planned(failed),'Asked Oncall to page the person on call. If nobody acknowledges, Oncall pages the backup.');
 assert.deepEqual(answer.recipients.map(row=>[row.step,row.role,row.member,row.status]),[[1,'primary',tom.id,'queued'],[2,'backup',priya.id,'planned']]);
 assert.deepEqual(done(await call('incidents.page',request)),answer,'A replay returns the saved answer');
 assert.equal(done(await call('incidents.page',{incident:failed})).outcome,'already_paging');
 await tick(1);const [message]=mail;assert.deepEqual(sent(),[toTom]);
 assert.ok(message.text.includes('/incidents/'+failed),'The message opens the incident it is about');
 await tick(1);assert.deepEqual(sent(),[]);
 assert.equal(done(await call('incidents.page',{incident:failed})).recipients[0].status,'accepted');
 // The incident, its alert and the page tool tell the same story about one page.
 const evidence=(await w.tool('oncall.incidents.read',{id:failed})).result.structuredContent.pageEvidence,listedPages=done(await w.tool('oncall.alerts.list',{service:'bookings'})).pageEvidence;
 for(const pages of [evidence.pages,listedPages[0].pages])assert.deepEqual(pages.map(page=>[page.member,page.step,page.handoff]),[[tom.id,1,'accepted']]);
 await tick(4);assert.deepEqual(sent(),[toPriya],'Nobody acknowledged, so the backup is paged');
 await tick(10);assert.deepEqual(sent(),[]);
 assert.equal(done(await call('incidents.page',{incident:failed})).outcome,'already_paged');
 await tick(1);assert.deepEqual(sent(),[],'An ended page is not started again by another call');

 // Acknowledgement ends it before the backup. The page is not evidence of recovery.
 const answered=await declare('Refunds failing');done(await call('incidents.page',{incident:answered}));
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await acknowledge(answered);
 assert.equal((await incident(answered)).sourceRecovery,undefined);
 await tick(6);await tick(6);assert.deepEqual(sent(),[],'Nothing follows an acknowledgement');
 // The period report lists both requested pages, whom they reached and who answered.
 const report=done(await w.tool('oncall.analytics.read',{view:'pages',service:'bookings'})),asked=id=>report.alerts.find(row=>row.incident===id);
 assert.deepEqual([failed,answered].map(id=>[asked(id).outcome,asked(id).answered?.member??null,asked(id).pages.map(page=>[page.member,page.handoff])]),
  [['unanswered',null,[[tom.id,'accepted'],[priya.id,'accepted']]],['answered',tom.id,[[tom.id,'accepted']]]]);
 assert.deepEqual([report.totals.pages,report.repeats],[3,[]]);
 const late=await call('incidents.page',{incident:answered});assert.equal(late.result.isError,true);assert.ok(error(late).reason);

 // One named person follows an unanswered backup, only where somebody chose one. A save that says nothing about them keeps them.
 const sam=await person('Sam Ilori','responder','sam@kilnbook.invalid'),toSam='sam@kilnbook.invalid';
 const waits={service:'bookings',scheduleId:'bookings',secondStep:'backup',primaryWaitSeconds:300,backupWaitSeconds:180,retrySeconds:10,maxAttempts:1};
 const policy=async()=>(await api('/api/paging/state')).policies.find(row=>row.service==='bookings');
 const save=async(change,status)=>api('/api/paging/policies',{...waits,revision:(await policy()).revision,...change},status);
 assert.ok(!Object.hasOwn(await policy(),'thirdStep'),'A saved escalation has no third step of its own');
 await save({thirdStep:'nobody-here'},400);await save({thirdStep:sam.id,secondStep:'none'},400);
 await save({thirdStep:sam.id});assert.equal((await save({})).thirdStep,sam.id);
 const ignored=await declare('Nobody answers'),plan=done(await call('incidents.page',{incident:ignored}));
 assert.deepEqual(plan.recipients.map(row=>[row.step,row.role,row.member,row.status]),[[1,'primary',tom.id,'queued'],[2,'backup',priya.id,'planned'],[3,'responder',sam.id,'planned']]);
 assert.match(plan.message,/If nobody acknowledges, Priya Raman \(backup on call\) is paged at [^,]+, then Sam Ilori \(step 3\) at [^,]+ UTC\./);
 assert.equal(await planned(ignored),'Asked Oncall to page the person on call. If nobody acknowledges, Oncall pages the backup, then the next person.');
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await tick(5);assert.deepEqual(sent(),[toPriya]);
 await api('/api/archive');
 await tick(3);assert.deepEqual(sent(),[toSam],'Neither answered, so the named person is paged');
 await api('/api/archive');
 await tick(10);assert.deepEqual(sent(),[],'Nothing follows the third step');
 assert.match(done(await call('incidents.page',{incident:ignored})).message,/Escalation ended after step 3/);
 const caught=await declare('The backup answers');done(await call('incidents.page',{incident:caught}));
 await tick(1);await tick(5);assert.deepEqual(sent(),[toTom,toPriya]);
 await acknowledge(caught);await tick(3);await tick(5);assert.deepEqual(sent(),[],'An answered page never reaches the third step');
 // An agent reads and keeps the same three levels, and can take the third away.
 const rotaOf=async()=>done(await w.tool('oncall.policies.read_rota',{service:'bookings'})),three=await rotaOf();
 assert.deepEqual(three.levels.map(row=>[row.level,row.role,row.people.map(one=>one.member)]),[[1,'primary',[tom.id]],[2,'backup',[priya.id]],[3,'responder',[sam.id]]]);
 assert.match(three.now.alerts[0].message,/then Sam Ilori \(responder\) by email after 8 min/);
 const agentSave=async change=>done(await call('policies.save_rota',{...waits,revision:(await policy()).revision,...change})).policy;
 assert.equal((await agentSave({})).thirdStep,sam.id);
 assert.ok(!Object.hasOwn(await agentSave({thirdStep:null}),'thirdStep'));
 assert.equal((await agentSave({thirdStep:sam.id})).thirdStep,sam.id);
 // Erasing the named person ends the step instead of leaving a name nobody can page.
 await api('/api/erasure/member/'+sam.id,{workspaceRevision:(await api('/api/state')).revision,confirmation:'erase '+sam.id,identitiesReviewed:true,importedPeople:[]});
 const history=done(await w.tool('oncall.alerts.list',{service:'bookings'}));
 const third=history.alerts.find(row=>row.key===ignored);
 assert.equal(history.pageEvidence.find(entry=>entry.alert===third.id).handoff.accepted,3);
 assert.deepEqual([third.paging.step,third.paging.people,third.paging.notSent],[3,[sam.id],undefined],'Erasing a rule does not undo its accepted page');
 assert.ok(!Object.hasOwn(await policy(),'thirdStep'));
 assert.equal((await rotaOf()).levels.length,2);
 await api('/api/archive');await api('/api/paging/archive');
 await save({secondStep:'none'});
 const single=await declare('Only one step');done(await call('incidents.page',{incident:single}));
 assert.equal(await planned(single),'Asked Oncall to page the person on call. Oncall pages nobody else for this request.');
 await tick(1);await tick(6);await tick(6);assert.deepEqual(sent(),[toTom],'A single step pages nobody else');
 await save({secondStep:'backup'});

 // Nobody to page is an answer, and nothing is kept that could send later.
 const alone=await declare('Nobody covers this','uncovered'),before=await api('/api/state');
 assert.equal(done(await call('incidents.page',{incident:alone})).outcome,'nobody_on_call');
 assert.equal((await api('/api/state')).alerts.length,before.alerts.length);
 const triage=done(await w.tool('oncall.triage.list',{}));
 assert.equal(triage.openAlerts,before.alerts.filter(row=>row.state==='active'&&row.source!=='page:incident').length,'A page is not an open alert');

 await api('/api/command',{type:'policy',service:'uncovered',severity:'*',action:'suppress',owner:null,reason:'Planned maintenance'});
 assert.equal(done(await call('incidents.page',{incident:alone})).outcome,'held_by_rule');
 assert.equal((await api('/api/state')).alerts.length,before.alerts.length);

 // An alert already paging about the incident is that page. Its recovery does not stop a person asking.
 const routing_key=randomBytes(32).toString('hex');
 await api('/api/intake/sources',{id:'bookings',name:'Bookings monitor',provider:'pagerduty',service:'bookings',key:routing_key,revision:0},201);
 const signal=event_action=>api('/v2/enqueue',{routing_key,event_action,dedup_key:'slow',...(event_action==='trigger'?{payload:{summary:'Bookings slow',source:'monitor',severity:'critical'}}:{})},202);
 await signal('trigger');
 const alert=(await api('/api/state')).alerts.find(row=>row.key==='slow');
 const listed=done(await w.tool('oncall.triage.list',{kind:'alerts'})).items.find(row=>row.id===alert.id);
 assert.deepEqual([listed.paging.state,listed.paging.people],['running',[tom.id]],'An alert with no coordination rule still says who is being paged');
 const monitored=(await api('/api/command',{type:'declare',service:'bookings',title:'Bookings slow',summary:'From the monitor',severity:'critical',alerts:[alert.id]})).id;
 assert.equal(done(await call('incidents.page',{incident:monitored})).outcome,'already_paging');
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await signal('resolve');
 const noted=(await incident(monitored)).sourceRecovery;assert.ok(noted);
 assert.equal(done(await call('incidents.page',{incident:monitored})).outcome,'paging');
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await acknowledge(monitored);await api('/api/archive');
 assert.ok((await incident(monitored)).sourceRecovery,'The monitor’s recovery is still what the incident reports');

 // People paged in the same minute press Acknowledge together, each on their own incident. None of them is turned away.
 const press=(http,id,revision)=>http('/api/command',{type:'transition',incident:id,revision,state:'acknowledged',summary:'Acknowledge'});
 const answers=async responses=>Promise.all(responses.map(async response=>{const body=await response.json();return response.ok?body.state:response.status+' '+body.error}));
 const together=[];for(const n of [1,2,3,4,5,6])together.push(await declare('Together '+n));
 assert.deepEqual(await answers(await Promise.all(together.map((id,n)=>press(n%2?reader.http:w.http,id,1)))),together.map(()=>'acknowledged'));
 // A note since the page was opened is no conflict. Somebody else's answer, or giving the incident to somebody, is.
 const discussed=await declare('Noted meanwhile');await api('/api/command',{type:'note',incident:discussed,revision:1,text:'The card terminal is down too'});
 assert.deepEqual(await answers([await press(reader.http,discussed,1),await press(w.http,discussed,1)]),['acknowledged','409 Incident changed. Reload before applying your edit.']);
 const given=await declare('Given away');await api('/api/command',{type:'reassign',incident:given,revision:1,member:priya.id});
 assert.deepEqual(await answers([await press(reader.http,given,1)]),['409 Incident changed. Reload before applying your edit.']);
 // The alert page answers the same way: its own page leaving and the monitor repeating itself do not turn anybody away.
 const again=event_action=>api('/v2/enqueue',{routing_key,event_action,dedup_key:'again',payload:{summary:'Bookings slow again',source:'monitor',severity:'critical'}},202);
 await again('trigger');const opened=(await api('/api/state')).alerts.find(row=>row.key==='again');
 await tick(1);assert.deepEqual(sent(),[toTom]);await again('trigger');
 const alertPress=async http=>(await (await http('/api/triage/bulk',{operationId:randomUUID(),action:'acknowledge',items:[{id:opened.id,revision:opened.revision??1,kind:'alert'}],confirmedCount:1,reason:'Acknowledged from the alert'})).json()).results.map(row=>row.error??row.ok);
 assert.deepEqual(await alertPress(reader.http),[true]);
 assert.deepEqual(await alertPress(w.http),['Alert changed. Reload before applying your edit.'],'Somebody else has it');
 await tick(6);assert.deepEqual(sent(),[],'The answer ends its pages');
 // Mo answers an outage. Mail about its second alert cannot reach Mo, so Oncall ends that answer and pages Priya.
 // The shift report and the alert list then credit whoever really answers, never Mo.
 const mo=await w.memberSession('Mo Adeyemi','responder'),toMo='mo@kilnbook.invalid',from=new Date(now).toISOString();
 await api('/api/members/'+mo.member.id+'/notification-rules',{revision:0,contacts:[{id:'work',type:'email',label:'Work email',address:toMo,countryCode:null}],rules:[{id:'now',contact:'work',delayMinutes:0,urgency:'high'}]});
 await service('tills');await api('/api/command',{type:'service',id:'tills',field:'pageTogether',from:null,to:15});
 await api('/api/paging/schedules',{id:'tills',service:'tills',name:'Tills rota',revision:0,timezone:'UTC',validFrom:'2026-01-01T00:00:00.000Z',validUntil:null,primary:rota(mo.member),backup:rota(priya),overrides:[]});
 await api('/api/paging/policies',{service:'tills',scheduleId:'tills',revision:0,secondStep:'backup',primaryWaitSeconds:300,backupWaitSeconds:180,retrySeconds:10,maxAttempts:1});
 const tillKey=randomBytes(32).toString('hex');await api('/api/intake/sources',{id:'tills',name:'Tills monitor',provider:'pagerduty',service:'tills',key:tillKey,revision:0},201);
 const till=(dedup_key,event_action='trigger')=>api('/v2/enqueue',{routing_key:tillKey,event_action,dedup_key,payload:{summary:'Till '+dedup_key,source:'monitor',severity:'critical'}},202);
 const tillAlert=async key=>(await api('/api/state')).alerts.find(row=>row.service==='tills'&&row.key===key);
 const take=async(http,key)=>{const row=await tillAlert(key),{results}=await (await http('/api/triage/bulk',{operationId:randomUUID(),action:'acknowledge',items:[{id:row.id,revision:row.revision??1,kind:'alert'}],confirmedCount:1,reason:'Acknowledged from the alert'})).json();assert.equal(results[0].ok,true)};
 const credited=async key=>{const {id}=await tillAlert(key),pages=done(await w.tool('oncall.analytics.read',{view:'pages',service:'tills',from,to:new Date(now+minute).toISOString()})),list=done(await w.tool('oncall.alerts.list',{service:'tills'})).alerts;
  return [pages.alerts.find(row=>row.alert===id).answered?.name??null,list.find(row=>row.id===id).acknowledged?.by??null]};
 await till('screen');await tick(1);assert.deepEqual(sent(),[toMo]);await take(mo.http,'screen');
 bounce=(to,text)=>to===toMo&&text.includes('Till printer');
 await till('printer');await tick(1);await tick(1);assert.deepEqual(sent(),[toPriya],'Nobody heard of the second alert, so it pages on');
 assert.deepEqual(await credited('printer'),[null,null]);
 await take(reader.http,'printer');
 assert.deepEqual([await credited('screen'),await credited('printer')],[['Mo Adeyemi',mo.member.id],['Noor Haddad',reader.member.id]]);
 await till('screen','resolve');await till('printer','resolve');bounce=()=>false;
 // When the minute job stops, a page that is due stays. A private address says so to a monitor outside Oncall. An
 // administrator shows and renews it, and an agent with an administrator behind it reads it.
 const {address}=await api('/api/readiness/monitor/show',{}),ask=async(url=address)=>{const answer=await fetch(url);return [answer.status,await answer.text()]};
 assert.ok(address.startsWith(w.origin+'/api/monitor/'));assert.ok((await api('/api/readiness/monitor/show',{})).address===address);
 for(const action of ['show','renew'])assert.equal((await reader.http('/api/readiness/monitor/'+action,{})).status,403,'Only an administrator sees or renews it');
 const read=async overrides=>w.tool('oncall.automation.read',{kind:'monitor'},overrides);
 assert.ok((await read()).result?.structuredContent.data.address===address);
 assert.equal(error(await read({scope:'analytics:read'})).code,'insufficient_scope');
 // An owner's read grant includes this address but never an automation action. A service token
 // cannot read the installation-wide answer even with the integration permission.
 const {key:look}=await api('/agents/api/keys',{name:'Outside monitor',access:'look',days:1},201);
 const monitorRead=token=>w.tool('oncall.automation.read',{kind:'monitor'},{},token);
 assert.ok((await monitorRead(look.token)).result?.structuredContent.data.address===address);
 assert.equal(error(await call('automation.replay',{id:'delivery',revision:1},look.token)).code,'insufficient_scope');
 const limited=randomBytes(32).toString('hex');
 await api('/api/automation/clients',{name:'Bookings only',key:limited,services:['bookings'],permissions:['integrations:read']},201);
 const refusedMonitor=await monitorRead(limited);
 assert.ok(error(refusedMonitor)&&!JSON.stringify(refusedMonitor.body).includes(address));
 await api('/agents/api/agents/'+encodeURIComponent(look.agent)+'/revoke',{});
 assert.equal((await monitorRead(look.token)).status,401);
 assert.equal((await ask())[0],200,'Revoking a reader does not invalidate a copied address');
 const {address:renewed}=await api('/api/readiness/monitor/renew',{});
 assert.ok(renewed!==address);assert.ok((await read()).result?.structuredContent.data.address===renewed);
 for(const url of [address,renewed+'0',w.origin+'/api/monitor/show'])assert.deepEqual(await ask(url),[404,'{"error":"Not found"}'],'A wrong or old address says nothing');
 const stored=JSON.stringify([await api('/api/archive'),await api('/api/audit/export')]);
 for(const url of [address,renewed])assert.ok(!stored.includes(url.split('/').at(-1)));
 const openly=await (await fetch(w.origin+'/health')).json();assert.ok(!('pagesLate' in openly)&&!('pagesUnanswered' in openly),'What anybody may read does not say it');
 const health=async()=>{const [status,body]=await ask(renewed);assert.equal(status,200);const value=JSON.parse(body);assert.equal(body.includes('pages-ok'),!value.pagesLate&&!value.pagesUnanswered);return value};
 const overdue=async()=>(await health()).pagesLate,unanswered=async()=>(await health()).pagesUnanswered;
 assert.equal(await overdue(),false);
 await api('/v2/enqueue',{routing_key,event_action:'trigger',dedup_key:'stopped',payload:{summary:'Bookings down',source:'monitor',severity:'critical'}},202);
 assert.equal(await overdue(),false);now+=4*minute;await w.time(now);assert.equal(await overdue(),true);
 await tick(0);assert.deepEqual(sent(),[toTom]);assert.equal(await overdue(),false,'The job runs again');
 // Three pages above ran out and nobody answered. Tom and Priya sleep through this one as well: once their time is over
 // nobody else is paged, and the check says so until somebody answers.
 assert.equal(await unanswered(),true);
 for(const row of (await api('/api/state')).incidents.filter(row=>row.state==='declared'))await acknowledge(row.id);
 await tick(2);assert.deepEqual(sent(),[toPriya]);assert.equal(await unanswered(),false);
 await tick(4);assert.deepEqual(sent(),[]);assert.equal(await unanswered(),true);
 const leftAlone=(await api('/api/state')).alerts.find(row=>row.key==='stopped');
 await api('/api/triage/bulk',{operationId:randomUUID(),action:'acknowledge',items:[{id:leftAlone.id,revision:leftAlone.revision??1,kind:'alert'}],confirmedCount:1,reason:'Acknowledged from the alert'});
 assert.equal(await unanswered(),false);
 await api('/v2/enqueue',{routing_key,event_action:'resolve',dedup_key:'stopped'},202);

 // No escalation starts on a service without a rota or an assignee. The alert still needs an answer.
 await service('shipping');
 const idle=randomBytes(32).toString('hex');
 await api('/api/intake/sources',{id:'shipping',service:'shipping',name:'Shipping',provider:'pagerduty',key:idle,revision:0},201);
 const shipping=(event_action,severity)=>api('/v2/enqueue',{routing_key:idle,event_action,dedup_key:'queue',payload:{summary:'Queue growing',source:'monitor',severity}},202);
 await shipping('trigger','warning');await tick(4);assert.equal(await unanswered(),false);
 await shipping('trigger','critical');await tick(2);assert.equal(await unanswered(),false);
 await shipping('trigger','critical');await tick(1);assert.equal(await unanswered(),true);
 const queue=(await api('/api/state')).alerts.find(row=>row.service==='shipping');
 done(await call('alerts.quieten',{alert:queue.id,mode:'hold',until:new Date(now+30*minute).toISOString(),reason:'Planned restart'}));
 await tick(4);assert.equal(await unanswered(),false);
 await api('/api/alerts/'+queue.id+'/end-quiet',{reason:'Restart finished'});
 await tick(3);assert.equal(await unanswered(),true);
 await shipping('resolve','critical');assert.equal(await unanswered(),false);
 // A long final wait with no rule cannot produce an answer to a page. A real next step still gets its turn.
 const nobody=await api('/api/members',{name:'Lane Taylor',role:'responder',password:randomBytes(16).toString('hex')},201);
 const mailbox='river@kilnbook.invalid',backup=await person('River Chen','responder',mailbox);
 await api('/api/paging/schedules',{id:'shipping',service:'shipping',name:'Shipping rota',revision:0,timezone:'UTC',validFrom:'2026-01-01T00:00:00.000Z',validUntil:null,primary:rota(nobody),backup:rota(backup),overrides:[]});
 const shippingPolicy=await api('/api/paging/policies',{service:'shipping',scheduleId:'shipping',revision:0,secondStep:'none',primaryWaitSeconds:3600,backupWaitSeconds:180,retrySeconds:10,maxAttempts:1});
 await shipping('trigger','critical');await tick(2);assert.equal(await unanswered(),false);
 await tick(2);assert.equal(await unanswered(),true);await shipping('resolve','critical');assert.equal(await unanswered(),false);
 // A backup has a delayed email and an unsupported phone rule for low urgency only.
 await api('/api/members/'+backup.id+'/notification-rules',{revision:1,contacts:[
  {id:'work',type:'email',label:'Work',address:mailbox,countryCode:null},
  {id:'desk',type:'phone',label:'Desk',address:'2025550123',countryCode:1}],
  rules:[{id:'call',contact:'desk',urgency:'low',delayMinutes:0},{id:'later',contact:'work',urgency:'low',delayMinutes:2}]});
 await api('/api/paging/policies',{...shippingPolicy,secondStep:'backup'});
 const currentQueue=async()=>{
  const before=(await w.outboundRequests()).length;
  const {alerts,pageEvidence}=done(await w.tool('oncall.alerts.list',{service:'shipping',state:'active'}));
  assert.equal((await w.outboundRequests()).length,before);
  assert.equal(alerts.length,1);
  const [row]=alerts;
  return {row,paging:row.paging,evidence:pageEvidence.find(entry=>entry.alert===row.id)};
 };
 for(const raised of [false,true]){
  if(raised){
   await shipping('trigger','warning');await tick(1);
   const {paging,evidence}=await currentQueue();
   assert.deepEqual([paging.step,paging.people,paging.notSent,evidence.recordedPages],[2,[backup.id],undefined,0],'The delayed email is still pending');
   await tick(2);assert.deepEqual(sent(),[mailbox]);
   const low=await currentQueue();
   assert.deepEqual([low.paging.people,low.paging.notSent],[[backup.id],undefined],'One usable channel is enough');
   assert.deepEqual(low.evidence.pages.map(p=>[p.member,p.handoff,p.delivery]),[[backup.id,'accepted','unknown']]);
  }
  await shipping('trigger','critical');await tick(1);
  const {row,paging,evidence}=await currentQueue();
  const [run]=(await api('/api/on-call/notifications?alert='+encodeURIComponent(row.id))).runs;
  const reason=run.records.at(-1).outcome;
  assert.equal(reason,'No high-urgency notification rule for this person');
  assert.deepEqual([row.urgency,paging.state,paging.step,sent()],['high','running',2,[]]);
  assert.deepEqual(evidence.pages.map(p=>[p.member,p.handoff,p.delivery]),raised?[[backup.id,'accepted','unknown']]:[]);
  assert.equal(run.raise?.prior?.urgency,raised?'low':undefined);
  assert.deepEqual([paging.people,paging.notSent],[[],[{member:backup.id,reason}]],'Only the current step of the current urgency says who is being paged');
  await shipping('resolve','critical');await tick(4);assert.deepEqual(sent(),[]);
 }
 await api('/api/command',{type:'policy',service:'shipping',severity:'*',action:'suppress',owner:null,reason:'Maintenance'});
 await shipping('trigger','critical');await tick(4);assert.equal(await unanswered(),false);
 await shipping('resolve','critical');assert.deepEqual(sent(),[]);

 // Company policy decides whether the page goes. Held means nothing until a person approves.
 assert.equal((await w.adopt(heldPolicy())).status,200);
 const held=(await w.http('/api/command',{type:'manual-page',service:'bookings',title:'Invoices failing',severity:'critical',operationId:randomUUID()}).then(r=>r.json())).id;
 await tick(1);assert.deepEqual(sent(),[],'A recorded manual page sends nothing');
 const waiting=await call('incidents.page',{incident:held});
 assert.equal(waiting.decision.disposition,'approval');
 await tick(1);assert.deepEqual(sent(),[]);
 const {approval}=await api('/agents/api/approvals/'+waiting.result._meta['com.runeditrun/approval'].id);
 assert.ok(JSON.stringify(approval.summary).includes('Tom Okafor'),'The approver sees who will be messaged');
 assert.equal((await api('/agents/api/approvals/'+approval.id+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256})).approval.state,'executed');
 await tick(1);assert.deepEqual(sent(),[toTom]);
 const blocked=autonomousPolicy();blocked.rules.push({id:'no-messages',class:'external',do:'blocked'});
 assert.equal((await w.adopt(blocked)).status,200);
 const refused=await declare('Policy says no');assert.equal(error(await call('incidents.page',{incident:refused})).code,'policy_blocked');
 await tick(6);assert.deepEqual(sent(),[toPriya],'The page already approved still reaches the backup');

 // A client reads and pages only its own services, and its page dies with its grant.
 assert.equal((await w.adopt(autonomousPolicy())).status,200);
 const token='synthetic-requested-page-client-'+randomBytes(12).toString('hex');
 const client=await api('/api/automation/clients',{name:'Kilnbook operations',key:token,services:['bookings'],permissions:['incidents:write']},201);
 assert.equal(error(await call('incidents.page',{incident:alone},token)).code,'not_found');
 const revoked=await declare('Client page');const own=done(await call('incidents.page',{incident:revoked},token));
 assert.equal(own.outcome,'paging');assert.ok(!JSON.stringify(own).includes('Tom Okafor'),'Names need a grant that reads responders');
 await api('/api/automation/clients/'+client.id+'/revoke',{revision:client.revision});
 await tick(1);assert.deepEqual(sent(),[],'A withdrawn grant stops the unsent message');
 await acknowledge(revoked);
 await acknowledge(held);

 // Pause stops the backup of a page that already reached the primary.
 const paused=await declare('Paused halfway');done(await call('incidents.page',{incident:paused}));
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await api('/agents/api/pause',{paused:true});
 await tick(5);await tick(1);assert.deepEqual(sent(),[]);
 await tick(4);assert.deepEqual(sent(),[]);
 assert.equal(await unanswered(),false,'A page stopped by Pause is not an unanswered escalation');
 await api('/agents/api/pause',{paused:false});

 // People in the app use the same sender, and an agent Pause is not theirs.
 const human=(await api('/api/command',{type:'declare',service:'bookings',title:'Priya noticed',summary:'Seen by a person',severity:'critical',alerts:[]})).id;
 await api('/api/response/services/bookings',{baseVersion:0,defaultMode:'incident',recoveredNotice:'silent',rules:[],reason:'Declare for every alert'},201);
 const incidents=async()=>(await api('/api/state')).incidents.length,count=await incidents();
 assert.equal((await api('/api/command',{type:'page',incident:human})).outcome,'paging');
 assert.equal(await incidents(),count,'A page never declares a second incident');
 assert.equal((await api('/api/command',{type:'page',incident:human})).outcome,'already_paging');
 await api('/agents/api/pause',{paused:true});
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await api('/agents/api/pause',{paused:false});

 await acknowledge(human);

 // People's own records may be full. An agent still pages, acknowledges and resolves; a new record is refused.
 const crowded=await declare('Refunds failing again');
 await w.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<1999) INSERT INTO oc_audit(id,ordinal,data)
  SELECT 'old-notice-'||i,1000000+i,json_object('id','old-notice-'||i,'at','2026-01-01T00:00:00.000Z','actor',?,'kind','schedule-change-notice','text',hex(zeroblob(300))) FROM n`).bind(priya.id).run();
 const noRoom=await call('notes.add',{incident:crowded,revision:(await incident(crowded)).revision,text:'Written while full'});
 assert.match(error(noRoom).reason,/Workspace storage profile exceeded/);
 assert.equal(done(await call('incidents.page',{incident:crowded})).outcome,'paging');
 await tick(1);assert.deepEqual(sent(),[toTom]);
 await acknowledge(crowded);
 done(await call('incidents.update',{incident:crowded,revision:(await incident(crowded)).revision,change:'transition',state:'mitigating',summary:'Refunds work again'}));
 await w.db.prepare("DELETE FROM oc_audit WHERE id LIKE 'old-notice-%'").run();

 // A revoked agent's unsent page stays unsent.
 const orphan=await declare('Agent revoked');done(await call('incidents.page',{incident:orphan}));
 await api('/agents/api/agents/'+encodeURIComponent(w.context.agentId)+'/revoke',{});
 await tick(1);await tick(6);assert.deepEqual(sent(),[]);
 w.context.agentId='responder-'+randomUUID();

 // Erasing an incident takes its page along. A business Stop ends an agent's unsent page.
 const erased=await declare('Erase me');done(await call('incidents.page',{incident:erased}));
 const pages=async()=>(await api('/api/state')).alerts.filter(row=>row.source==='page:incident'&&row.key===erased).length;
 assert.equal(await pages(),1);
 await api('/api/erasure/incident/'+erased,{workspaceRevision:(await api('/api/state')).revision,confirmation:'erase '+erased});
 assert.equal(await pages(),0);
 await tick(1);assert.deepEqual(sent(),[]);
 const stopped=await declare('Stopped before it left');done(await call('incidents.page',{incident:stopped}));
 // A restored archive keeps the record and never sends it.
 const archive=await api('/api/archive');
 await w.db.prepare('UPDATE bs_settings SET stopped=1 WHERE singleton=1').run();
 now+=minute;await w.time(now);await (await fetch(w.origin+'/cdn-cgi/local/scheduled')).body?.cancel();
 assert.deepEqual(sent(),[],'Stop reaches a page that was queued before it');
 await w.db.prepare('UPDATE bs_settings SET stopped=0 WHERE singleton=1').run();
 const restored=await w.http('/api/restore',{mode:'replace',archive});assert.equal(restored.status,200,await restored.clone().text());await restored.body?.cancel();
 for(let pass=0;pass<4;pass++){now+=3*minute;await w.time(now);await (await fetch(w.origin+'/cdn-cgi/local/scheduled')).body?.cancel()}
 assert.deepEqual(sent(),[],'A restored page never sends');
 console.log('PASS requested pages: agent, client and person; a dry run that reaches nobody; primary then backup, one message each, then a named third person where one was chosen, acknowledgement, replay, policy hold and block, Pause, Stop, revoked grant, nobody on call, erasure and restore');
}finally{await w.close()}

// The analytics read compares two replays without saving a new report, even when the history is imported.
async function compareHistory({w,done,ago,fromImport,tom,priya,start}) {
 const beforeRead=await agentReadSnapshot(w),tools=(await w.mcp('tools/list')).result.tools;
 const read=tools.find(row=>row.name==='oncall.analytics.read'),savedTool=tools.find(row=>row.name==='oncall.history.dry_run');
 assert.equal(read.annotations.readOnlyHint,true);
 assert.deepEqual(read.inputSchema.properties.events,savedTool.inputSchema.properties.events);
 const preview=async args=>done(await w.tool(read.name,{view:'dry_run',from:ago(600),to:ago(0),...args}));
 const compare='without_acknowledgements';
 const imported=await preview({compare});
 assert.equal(imported.cases,fromImport.cases);assert.deepEqual(imported.measures,fromImport.measures);
 assert.equal(imported.comparison.examples.find(row=>row.title==='Log cut off').acknowledged_at,null);
 const noImport=await w.tool(read.name,{view:'dry_run',from:ago(600),to:ago(0),compare},{scope:'analytics:read'});
 assert.equal(noImport.result?._meta?.['com.runeditrun/error']?.code??noImport.body.error?.data?.code,'insufficient_scope');
 assert.equal((await preview({compare,events:[]})).cases,0,'Explicitly empty history never falls back to the import');
 const at=(minutes,ms=0)=>new Date(start+(minutes-580)*minute+ms).toISOString();
 const old=(title,time,answer,extra={})=>({title,at:at(time,20_000),service:'bookings',urgency:'high',
  ...(answer===null?{incomplete:true}:{acknowledged_at:at(time,answer),acknowledged_by:tom.name}),...extra});
 const events=[
  old('Checkout stalled',0,30_000,{pages:1,escalations:0,asked:[{at:at(0,21_000),to:tom.name}]}),
  old('No rota',10,30_000,{service:'uncovered'}),
  old('Unknown service',20,30_000,{service:'kiosk'}),
  old('On the tick',30,minute,{pages:0,asked:[],resolved_at:at(32)}),
  old('Slow answer',40,2*minute),
  old('Monitor clear',50,30_000,{resolved_at:at(50,45_000),closed_by:'monitor'}),
  old('Just before',60,minute-1,{resolved_at:at(63),closed_by:'person'}),
  old('Incomplete log',70,null),
  old('Before backup',80,6*minute-1,{acknowledged_by:priya.name,asked:[{at:at(80,20_000),to:tom.name},{at:at(85),to:priya.name}]}),
 ];
 const original=structuredClone(events),history=await preview({events});
 assert.ok(!('url' in history)&&!('comparison' in history));
 assert.equal(history.measures.find(row=>row.label.includes('projected page by then')).new,'2 of 8','An acknowledgement cannot borrow a future page, including at the backup step');
 const missed=history.measures.find(row=>row.label.includes('in time'));
 assert.equal(missed.new,'5');assert.equal(missed.old,null,'An answer alone does not prove an old page');
 const {comparison,...unchanged}=await preview({events,compare});
 assert.deepEqual(unchanged,history);assert.deepEqual(events,original);
 assert.equal(comparison.projection,'configured');assert.deepEqual(comparison.channels,{email:true,text:false});
 assert.match(comparison.limit,/cannot establish delivery/);
 const delta=(replay,alternative)=>({replay,alternative,delta:alternative-replay});
 assert.deepEqual(comparison.outcomes,{paged:delta(4,6),joined:delta(0,0),held:delta(0,0),late:delta(3,1),nobody:delta(1,1),'no-service':delta(1,1)});
 assert.deepEqual(comparison.acknowledged_before_page,delta(3,0));assert.deepEqual(comparison.resolved_before_page,delta(0,1));
 assert.deepEqual(comparison.examples.filter(row=>row.replay.stopped_by==='acknowledgement').map(row=>row.title).sort(),['Checkout stalled','Just before','Monitor clear']);
 assert.deepEqual(comparison.pages,delta(5,10));assert.deepEqual(comparison.configured_pages,comparison.pages);
 assert.deepEqual(comparison.escalated,delta(1,4));
 const cases=Object.fromEntries(comparison.examples.map(row=>[row.title,row]));
 const fast=cases['Checkout stalled'];
 assert.equal(fast.replay.first_page_at,null);assert.equal(fast.replay.stopped_by,'acknowledgement');
 assert.equal(fast.alternative.first_page_at,at(1));assert.deepEqual(fast.delta,{pages:2,escalated:1});
 assert.equal(fast.alternative.first_escalated_page_at,at(6));
 assert.match(fast.alternative.plan,/Tom Okafor by email after 40 s, then Priya Raman by email/);
 assert.equal(cases['On the tick'].replay.first_page_at,at(31));assert.equal(cases['On the tick'].old_pages,0);
 assert.equal(cases['Slow answer'].old_pages,null);assert.deepEqual(cases['Slow answer'].delta,{pages:1,escalated:1});
 assert.equal(cases['Monitor clear'].alternative.stopped_by,'resolution');assert.equal(cases['Monitor clear'].alternative.pages,0);
 assert.equal(cases['Just before'].replay.pages,0);assert.equal(cases['Just before'].alternative.pages,1,'Manual close still prevents escalation');
 assert.match(history.examples.find(row=>row.title==='Just before').old,/39\.999 s/);
 for(const title of ['No rota','Unknown service','Incomplete log'])assert.deepEqual(cases[title].replay,cases[title].alternative);
 const endings=(await preview({compare,events:[
  old('Clear on tick',150,minute-1,{at:at(150),resolved_at:at(151),closed_by:'monitor'}),
  {title:'Closed by hand',at:at(160),service:'bookings',urgency:'high',resolved_at:at(161,-1),closed_by:'person'},
 ]})).comparison;
 assert.deepEqual(endings.pages,delta(0,1),'A trigger on the minute waits a minute, then the page precedes a simultaneous clear');
 assert.equal(endings.examples[0].alternative.first_page_at,at(151));
 assert.deepEqual(endings.resolved_before_page,delta(1,1),'A manual close survives removal of its implicit answer');
 const gap=old('Primary away',90,30_000,{closed_by:'timeout',resolved_at:at(90,40_000)});
 const [away]=(await preview({compare,events:[gap]})).comparison.examples;
 assert.equal(away.closed_by,'timeout');
 assert.equal(away.replay.stopped_by,'acknowledgement');assert.ok(away.replay.plan.includes(at(91)));
 assert.equal(away.alternative.first_escalated_page_at,at(91),'Only the backup is on duty and the old timeout does not clear the alert');
 assert.match(away.alternative.plan,/^Pages Priya Raman by email/);
 const noRule=(await preview({compare,events:[{...gap,title:'No low-urgency backup rule',urgency:'low',pages:0}]})).comparison;
 assert.deepEqual(noRule.pages,delta(0,0));assert.deepEqual(noRule.escalated,delta(0,1),'Entering a step does not prove that it can page');
 assert.equal(noRule.examples[0].alternative.first_escalated_page_at,null);
 const mixed=old('Delayed email',95,150_000,{urgency:'low',pages:0,resolved_at:at(99,1)});
 const [delayed]=(await preview({compare,events:[mixed]})).comparison.examples;
 assert.equal(delayed.replay.stopped_by,'acknowledgement','A text rule without a sender cannot count as the first page');
 assert.equal(delayed.alternative.first_page_at,at(99));assert.equal(delayed.alternative.configured_pages,1);
 assert.equal(delayed.old_pages,0);assert.equal(delayed.replay.pages,0);
 const outage=[old('Failed batch',100,30_000,{key:'batch'}),old('Still failing',100,null,{at:at(100,40_000),key:'batch'})];
 const repeated=(await preview({compare,events:outage})).comparison;
 assert.deepEqual(repeated.outcomes.joined,delta(1,1));assert.deepEqual(repeated.pages,delta(0,2),'One escalation for two triggers');
 const joined=(await preview({compare,events:[old('Open batch',100,null,{key:'batch'}),old('Answer on repeat',100,45_000,{at:at(100,25_000),key:'batch'})]})).comparison;
 assert.deepEqual(joined.outcomes.joined,delta(1,1));assert.deepEqual(joined.acknowledged_before_page,delta(1,0));
 assert.match(joined.examples[0].replay.plan,/acknowledgement on case 2/);
 const many=(await preview({compare,events:[...Array.from({length:13},(_,i)=>old('No service',110+i,null,{service:'kiosk'})),old('Checkout stalled',130,30_000)]})).comparison;
 assert.equal(many.examples.length,12);assert.deepEqual(many.outcomes['no-service'],delta(13,13),'Outcomes include cases outside the examples');
 assert.equal(many.examples[0].title,'Checkout stalled');
 assert.deepEqual(await preview({events}),history,'A fresh historical replay is unchanged');
 assertAgentReadUnchanged(beforeRead,await agentReadSnapshot(w));assert.deepEqual(await w.outboundRequests(),[]);
 console.log('PASS read-only history comparison, 5 to 10 projected pages, one to four escalations, unchanged replay, no saved answer or outbound request');
}
