import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {declareIncidentFromAlert} from './product-browser-journey.mjs';

// Part of the existing product browser registration; all data enters public HTTP doors.
export async function alertNotificationRunBrowser(page,context,{worker,setTime}) {
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';
 await mkdir(directory,{recursive:true});
 const request=async(path,data,status=200)=>{
  const response=await context.request.fetch(path,{method:data===undefined?'GET':'POST',headers:{origin:worker.origin},...(data===undefined?{}:{data})});
  const value=await response.json();assert.equal(response.status(),status,`${path}: ${value.error??''}`);return value;
 };
 const actor=(await request('/api/session')).member,service='synthetic-oncall-alert-run',start=Date.now();
 const outboundBefore=(await worker.outboundRequests()).length;
 const primary=await request('/api/members',{name:'Synthetic primary responder',role:'responder',password:'synthetic-oncall-primary-password'},201);
 const backup=await request('/api/members',{name:'Synthetic backup responder',role:'responder',password:'synthetic-oncall-backup-password'},201);
 await request('/api/command',{type:'service',id:service,name:'Support queue',environment:'test',owner:actor.id,runbook:[],pager:''});
 const contacts=[{id:'email',type:'email',label:'Work inbox',address:'synthetic-primary@example.test',countryCode:null},{id:'sms',type:'sms',label:'Work mobile',address:'4155550123',countryCode:1}];
 // Deliberately save later first. The page must order the frozen run by due time.
 const rules=[{id:'later',contact:'sms',delayMinutes:2,urgency:'high'},{id:'first',contact:'email',delayMinutes:0,urgency:'high'}];
 await request('/api/members/'+primary.id+'/notification-rules',{revision:0,contacts,rules});
 await request('/api/members/'+backup.id+'/notification-rules',{revision:0,contacts:[{...contacts[0],address:'synthetic-backup@example.test'}],rules:[rules[1]]});
 const rotation=members=>({anchorLocal:'2026-01-01T00:00',periodDays:1,members,ambiguity:'earlier'});
 const schedule=await request('/api/paging/schedules',{id:service,name:'Support rota',service,revision:0,timezone:'UTC',validFrom:'2026-01-01T00:00:00.000Z',validUntil:null,primary:rotation([primary.id]),backup:rotation([backup.id]),overrides:[]});
 // Agreeing with the suggested waits puts them in force; before that the backup is never paged.
 await page.goto(worker.origin+'/on-call/'+schedule.id);await page.getByText('Paging policy',{exact:true}).click();
 await expect(page.getByText('Until you save them, the backup is not paged.')).toBeVisible();
 await page.getByRole('button',{name:'Page the backup after these waits',exact:true}).click();
 await expect(page.getByText('Primary, then backup.')).toBeVisible();
 const agreed=(await request('/api/paging/state')).policies.find(row=>row.service===service);
 assert.deepEqual([agreed.revision,agreed.secondStep,agreed.primaryWaitSeconds,agreed.backupWaitSeconds],[1,'backup',180,300]);
 await request('/api/paging/policies',{service,scheduleId:schedule.id,revision:1,primaryWaitSeconds:300,backupWaitSeconds:180,retrySeconds:10,maxAttempts:1});
 const key=randomBytes(32).toString('hex');
 await request('/api/intake/sources',{id:service,name:'Synthetic support monitoring',provider:'pagerduty',service,key,revision:0},201);
 await setTime(start);
 const send=async(id,action='trigger')=>request('/v2/enqueue',{routing_key:key,event_action:action,dedup_key:id,...(action==='trigger'?{payload:{summary:'Synthetic support alert '+id,source:'synthetic-monitor',severity:'critical'}}:{})},202);
 const find=async id=>(await request('/api/state')).alerts.find(a=>a.key===id);
 const read=async alert=>(await request('/api/on-call/notifications?alert='+encodeURIComponent(alert.id))).runs[0];
 const open=async alert=>{await page.setViewportSize({width:1440,height:1000});await page.goto(worker.origin+'/alerts/'+encodeURIComponent(alert.id));await page.getByRole('region',{name:'Who this alert goes to'}).waitFor();return page.getByRole('region',{name:'Who this alert goes to'});};
 const proof=async label=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' fits desktop');
  const findings=(await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()).violations.filter(v=>['serious','critical'].includes(v.impact));
  assert.equal(findings.length,0,label+' has no serious/critical accessibility violations');
  for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`${directory}/alert-run-${label}-${width}.png`,fullPage:true});}
  await page.setViewportSize({width:1440,height:1000});
 };
 try {
  await send('two-rules');const alert=await find('two-rules'),recorded=structuredClone(alert.onCall);
  let view=await read(alert);assert.equal(view.assignedTo.id,primary.id);assert.deepEqual(view.records.map(r=>r.rule.id),['first','later']);assert.deepEqual(view.records.map(r=>r.status),['unsent','waiting']);assert.deepEqual(view.records.map(r=>r.waitSeconds),[1,0],'Nobody can be told while no sender is connected, so the backup follows at once');
  const anonymous=await worker.request('/api/on-call/notifications?alert='+alert.id);assert.equal(anonymous.status,401);
  let section=await open(alert),rows=section.getByRole('listitem');
  await expect(section.getByText(primary.name,{exact:true})).toBeVisible();await expect(section.getByText(backup.name,{exact:true})).toBeVisible();
  await expect(rows).toHaveCount(view.records.length);
  for(const [index,record] of view.records.entries()){await expect(rows.nth(index)).toContainText(record.contact.address);await expect(rows.nth(index)).toContainText('Step '+record.step);}
  await expect(rows.nth(0)).toContainText('Not sent');await expect(rows.nth(1)).toContainText('Waiting');
  await expect(section.getByText('Nobody has been paged for this alert.')).toBeVisible();
  await proof('two-rules');
  // Changing today's settings never rewrites this alert's recorded recipients or rules.
  await request('/api/members/'+primary.id+'/notification-rules',{revision:1,contacts:[{...contacts[0],address:'synthetic-changed@example.test'}],rules:[]});
  assert.deepEqual((await find('two-rules')).onCall,recorded);
  section=await open(alert);await expect(section.getByRole('listitem').nth(0)).toContainText(contacts[0].address);
  await send('no-rule');const gap=await find('no-rule'),gapView=await read(gap);assert.equal(gapView.records[0].rule,null);
  section=await open(gap);await expect(section.getByRole('listitem')).toHaveCount(1);await expect(section.getByRole('link',{name:'Add one'})).toHaveAttribute('href','/settings/team');await proof('no-rule');
  // One press on the page the alert's link opens; the frozen run closes and the page says who took it.
  await open(alert);await page.getByRole('button',{name:'Acknowledge',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Acknowledged by '+actor.name})).toContainText('The next person is not paged.');
  await expect(page.getByRole('button',{name:'Acknowledge',exact:true})).toHaveCount(0);
  view=await read(alert);assert.equal(view.status,'answered');assert.ok(view.records.every(r=>r.status==='answered'));
  section=await open(alert);await expect(section.getByRole('listitem').nth(1)).toContainText('Answered');await proof('answered');
  // The front page says whose each open alert is: who answered, or who was asked and has not.
  await page.goto(worker.origin+'/on-call');
  const openAlerts=page.getByRole('region',{name:'Open alerts',exact:true});
  await expect(openAlerts).toContainText('Synthetic support alert two-rules · '+actor.name+' has it');
  await expect(openAlerts).toContainText('Synthetic support alert no-rule · '+primary.name+', not answered yet');
  await proof('front-page');
  // No sender is connected, so the primary's wait is not waited out: the next minute records the actual backup.
  await request('/api/members/'+primary.id+'/notification-rules',{revision:2,contacts,rules});
  await send('backup-step');const second=await find('backup-step');
  await setTime(start+60000);assert.equal((await worker.send('/cdn-cgi/local/scheduled',undefined,{},'GET')).status,200);
  view=await read(second);assert.equal(view.step,2);assert.equal(view.records.find(r=>r.step===2).person.id,backup.id);
  section=await open(second);await expect(section.getByRole('listitem').last()).toContainText('synthetic-backup@example.test');await proof('backup-step');
  await send('backup-step','resolve');view=await read(second);assert.equal(view.status,'closed');assert.ok(view.records.every(r=>r.status==='closed'));
  section=await open(second);await expect(section.getByRole('listitem').last()).toContainText('Closed');
  // The backup signs in from the address in their page, arrives at that alert and answers it there.
  await send('backup-answers');const third=await find('backup-answers');
  await setTime(start+120000);assert.equal((await worker.send('/cdn-cgi/local/scheduled',undefined,{},'GET')).status,200);
  const paged=await context.browser().newContext({viewport:{width:390,height:844}});
  try {
   const phone=await paged.newPage(),address='/alerts/'+encodeURIComponent(third.id);
   await phone.goto(worker.origin+'/signin/local?returnTo='+encodeURIComponent(address));
   await phone.getByLabel('Name',{exact:true}).fill(backup.name);await phone.getByLabel('Password',{exact:true}).fill('synthetic-oncall-backup-password');
   await phone.getByRole('button',{name:'Sign in',exact:true}).click();await phone.waitForURL(worker.origin+address);
   await phone.getByRole('button',{name:'Acknowledge',exact:true}).click();
   await expect(phone.getByText('Acknowledged by '+backup.name)).toBeVisible();
   await expect(phone.getByRole('button',{name:'Acknowledge',exact:true})).toHaveCount(0);
   await phone.screenshot({path:`${directory}/alert-run-answered-by-backup-390.png`,fullPage:true});
  } finally {await paged.close();}
  view=await read(third);assert.equal(view.status,'answered');assert.equal(view.answeredBy.id,backup.id);
  section=await open(third);await expect(section.getByRole('listitem').first()).toContainText('Answered by '+backup.name);
  await send('backup-answers','resolve');assert.equal((await read(third)).answeredBy.id,backup.id);
  // The owner chooses one page for an outage; each alert page then names all that is down and shows the shared answer.
  await page.goto(worker.origin+'/settings/services/'+service);await page.getByText('Alerts that page together',{exact:true}).click();
  await page.getByLabel('One page for alerts that open').selectOption('15');await expect(page.getByText('Saved',{exact:true})).toBeVisible();
  await send('outage-one');await send('outage-two');const first=await find('outage-one'),other=await find('outage-two');
  await open(first);const down=page.getByRole('region',{name:'Down together'});
  await expect(down.getByRole('listitem')).toHaveCount(2);await expect(down).toContainText('Synthetic support alert outage-one');await expect(down.getByRole('link',{name:'Synthetic support alert outage-two'})).toBeVisible();await expect(down.getByText('Not answered yet')).toHaveCount(2);await proof('outage');
  await expect(down).toContainText('One answer here covers all of them.');
  const outage=(await request('/api/triage?'+new URLSearchParams({kind:'alerts',status:'open',q:'Synthetic support alert outage-one',limit:'100'}))).items.find(row=>row.id===first.id);
  assert.ok((await request('/api/triage/bulk',{operationId:'synthetic-oncall-outage-ack',action:'acknowledge',items:[{kind:outage.kind,id:outage.id,revision:outage.revision}],confirmedCount:1,reason:'Responder takes ownership'})).results[0].ok);
  assert.equal((await read(other)).status,'answered');await open(other);await expect(down.getByText('Not answered yet')).toHaveCount(0);await expect(down.getByText(actor.name)).toHaveCount(2);await proof('outage-answered');
  // A policy-less service must not be described as a failed rule match.
  const plain='synthetic-oncall-without-run';await request('/api/command',{type:'service',id:plain,name:'Unscheduled support',environment:'test',owner:actor.id,runbook:[],pager:''});
  const plainKey=randomBytes(32).toString('hex');await request('/api/intake/sources',{id:plain,name:'Synthetic unscheduled monitoring',provider:'pagerduty',service:plain,key:plainKey,revision:0},201);
  await request('/v2/enqueue',{routing_key:plainKey,event_action:'trigger',dedup_key:'without-run',payload:{summary:'Synthetic unscheduled alert',source:'synthetic-monitor',severity:'critical'}},202);
  const without=await find('without-run');assert.equal(without.onCall,undefined);section=await open(without);await expect(section.getByRole('listitem')).toHaveCount(0);await expect(section.getByRole('link',{name:'Add one'})).toHaveCount(0);
  // A repeat bridges the gap for answers only. The two five-minute windows then start at different times.
  const day=new Date(start-12*3600000).toISOString().slice(0,10),at=time=>day+'T'+time+'.000Z';
  const startOutage=async(source,name)=>{
   const secret=randomBytes(32).toString('hex');
   await setTime(Date.parse(at('11:53:00')));
   await request('/api/command',{type:'service',id:source,name,environment:'test',owner:actor.id,runbook:[],pager:'',pageTogether:5});
   await request('/api/sources',{id:source,key:secret,scopes:[source]});
   const signal=async(time,title,intent='trigger')=>{
    await setTime(Date.parse(at(time)));
    const response=await context.request.post('/api/ingress/'+source,{headers:{authorization:'Bearer '+secret},data:{
     source,service:source,environment:'test',eventId:title+time,key:title,generation:title,title,intent,severity:'warning',observedAt:at(time),evidence:''}});
    assert.equal(response.status(),201);
   };
   await signal('11:54:00','Index');await signal('11:55:00','Worker');
   await signal('11:55:30','Worker','recover');await signal('11:56:00','Index','recover');
   await signal('11:57:00','Cache');
   const show=async title=>open((await request('/api/workspace')).state.alerts.find(a=>a.service===source && a.key===title));
   return {signal,show};
  };
  const {signal,show}=await startOutage('synthetic-oncall-repeat','Search service');
  await signal('12:00:00','Index','recover');await signal('12:00:00','Search');
  await show('Index');
  await expect(down.getByRole('listitem')).toHaveText([/Index.*Over since .*11:56/,/Worker.*Over since .*11:55/]);
  await show('Cache');
  await expect(down.getByRole('listitem')).toHaveText([/Cache.*Not answered/,/Search.*Not answered/]);
  const acknowledge=async()=>{
   await page.getByRole('button',{name:'Acknowledge',exact:true}).click();
   await expect(page.getByRole('status').filter({hasText:'Acknowledged by '+actor.name})).toBeVisible();
  };
  await expect(down.locator('p')).toHaveText('Answering here covers only this alert.');
  await acknowledge();
  await show('Search');
  await expect(page.getByRole('button',{name:'Acknowledge',exact:true})).toBeVisible();
  // Orders opens outside Cache's history window but shares Search's answer.
  await signal('12:03:00','Orders');await show('Search');
  await expect(down.getByRole('listitem')).toHaveText([/Cache.*Answered/,/Search.*Not answered/]);
  await expect(down.locator('p')).toHaveText('Answering here also covers “Orders”.');
  await down.getByRole('link',{name:'“Orders”'}).click();
  await expect(down.locator('p')).toHaveText('Answering here also covers “Search”.');
  await acknowledge();
  await show('Search');
  await expect(page.getByRole('status').filter({hasText:'Acknowledged by '+actor.name})).toBeVisible();
  // Declaring before the repeat keeps both alerts in the incident even when their paging groups split.
  const linked=await startOutage('synthetic-oncall-linked','Search cluster');
  await linked.signal('12:00:00','Search');await linked.show('Cache');
  await setTime(Date.parse(at('12:00:15')));
  await declareIncidentFromAlert(page,'Cache');
  const declared=await request('/api/state'),incident=declared.incidents.find(row=>row.service==='synthetic-oncall-linked');
  assert.equal(incident.state,'declared');
  assert.deepEqual(incident.alerts.map(id=>declared.alerts.find(a=>a.id===id).key),['Cache','Search']);
  await linked.signal('12:00:30','Index','recover');
  await linked.show('Cache');
  await expect(down.getByRole('listitem')).toHaveText([/Cache.*Not answered/,/Search.*Not answered/]);
  const advice=await down.locator('p').allTextContents();
  const incidentLinks=await down.getByRole('link',{name:'“Cache”'}).evaluateAll(links=>links.map(link=>link.getAttribute('href')));
  await proof('linked-answer');
  await acknowledge();
  assert.equal((await request('/api/state')).incidents.find(row=>row.id===incident.id).state,'acknowledged');
  await linked.show('Search');
  await expect(page.getByRole('status').filter({hasText:'Acknowledged by '+actor.name})).toBeVisible();
  await expect(down.getByText('Answered · '+actor.name)).toHaveCount(2);
  await expect(down.locator('p')).toHaveCount(0);
  assert.deepEqual(advice,['Answering here acknowledges the incident “Cache” (2 linked alerts).']);
  assert.deepEqual(incidentLinks,['/incidents/'+encodeURIComponent(incident.id)]);
  assert.equal((await request('/api/paging/state')).paging,'OFF');assert.equal((await worker.outboundRequests()).length-outboundBefore,0);
  const receipt={journey:'alertNotificationRunBrowser',assertionWidth:1440,proofWidths:[1440,390],cases:['two-rules-and-backup','ordered-snapshot','settings-change-preserves-run','no-matching-rule','acknowledged','actual-backup-step','source-recovered','backup-signs-in-and-answers','outage-one-answer','repeat-clear-answer-scope','linked-incident-answer','no-recorded-run','anonymous-refused'],outboundRequests:0,paging:'OFF',seriousCriticalAccessibilityFindings:0};
  await writeFile(`${directory}/alert-run-receipt.json`,JSON.stringify(receipt,null,2)+'\n');
  console.log('PASS alertNotificationRunBrowser: recorded assignment and current backup, ordered rules, no wait for a page nobody could get, frozen contacts, no rule, acknowledged/closed run, actual second step, one answer for an outage, linked incident after a repeat clear, no recorded run, protected read; paging OFF and zero outbound; assertions 1440, proof 1440/390');
 } finally {await setTime(null);}
}
