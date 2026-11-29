import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localWorker} from './worker.mjs';

async function hostedMailFixture(persistTo, sessionSecret, senderName) {
 const origin='https://synthetic-oncall-mail.example.test', owner='owner@example.test';
 const address='oncall@example.test', sender=senderName+' <'+address+'>';
 const source=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const worker=await localWorker({AUTH_LOCAL:'false',AUTH_ORIGIN:origin,OWNER_EMAIL:owner,SESSION_SECRET:sessionSecret,MAIL_PROVIDER:'sendgrid',MAIL_RECIPIENTS:'owner',
  RER_DEPLOY_SOURCE:source,
  MAIL_API_KEY:'synthetic-example-mail-credential',MAIL_FROM:sender}, {persistTo,requestOrigin:origin,clock:true,fetchSource:`
  let providerMode='normal',providerCalls=[],pkceChallenge='',pkceValid=true,revoked=false;
  globalThis.fetch=async (input,init)=>{
   const request=new Request(input,init);
   if(request.url!=='https://api.sendgrid.com/v3/mail/send'||request.method!=='POST')throw Error('Unexpected outbound request');
   const mail=await request.json();
   const text=mail.content.find(part=>part.type==='text/plain').value;
   providerCalls.push({sender:mail.from,link:text.split('\\n').at(-1),subject:mail.subject,text,to:mail.personalizations[0].to});
   return new Response(null,{status:202});
  };`});
 const request=(path,data,cookie)=>worker.request(path,data,cookie,{origin,'CF-Connecting-IP':'192.0.2.10'});
 const receivedLink=async(index=0)=>{
  const {value:{calls}}=await request('/__provider_calls');
  assert.equal(calls.length,index+1,'one more message reached the SendGrid test edge');
  assert.deepEqual(calls[index].sender,{email:address,name:senderName});
  const link=new URL(calls[index].link);
  assert.ok(link.origin===origin&&link.pathname==='/auth/confirm','received link opens the installation’s confirmation door');
  return link;
 };
 const bootstrap=()=>request('/auth/bootstrap',{token:worker.vars.SETUP_TOKEN,displayName:'Alex Morgan'});
 const mailRow=report=>report.installation.items.find(item=>item.id==='mail');
 return {worker,owner,sender,request,receivedLink,bootstrap,mailRow};
}

export async function readinessMail() {
 const persist=await mkdtemp(join(tmpdir(),'oncall-readiness-mail-'));
 const secret=randomBytes(32).toString('hex');
 let fixture;
 try {
  fixture=await hostedMailFixture(persist,secret,'Northline Oncall');
  const initial=await fixture.bootstrap();
  assert.equal(initial.status,303);
  assert.equal((await fixture.request('/api/workspace',undefined,initial.cookie)).value.member?.role,'admin');
  const read=async cookie=>{
   const reply=await fixture.request('/api/readiness',undefined,cookie);
   assert.equal(reply.status,200);
   assert.deepEqual([reply.value.pagerCoverage.paging,reply.value.pagerCoverage.sender],['on','email']);
   return fixture.mailRow(reply.value);
  };
  const send=async(index=0)=>{
   assert.equal((await fixture.request('/auth/magic-link',{email:fixture.owner})).status,202);
   const link=await fixture.receivedLink(index);
   assert.equal((await fixture.request(link.pathname+link.search)).status,200);
   return link.searchParams.get('token');
  };
  const confirm=async token=>{
   const confirmed=await fixture.request('/auth/confirm',{token});
   assert.equal(confirmed.status,303);
   return confirmed.cookie;
  };
  const before=await read(initial.cookie);
  assert.equal(before.completion,'not-done');
  const token=await send();
  assert.equal((await fixture.request('/auth/confirm',{token:randomBytes(32).toString('base64url')})).status,400);
  assert.deepEqual(await read(initial.cookie),before,'provider acceptance, link preview and a refused confirmation leave the checklist pending');
  const confirmedCookie=await confirm(token);
  const health=await fixture.request('/health');
  assert.equal(health.status,200);
  assert.equal(health.value.paging,'configured');
  assert.equal(health.value.deployment.sourceSha,fixture.worker.vars.RER_DEPLOY_SOURCE);
  const hosted=await fixture.request('/api/readiness',undefined,confirmedCookie);
  assert.equal(hosted.status,200);
  const {checks}=hosted.value.installation.items.find(item=>item.id==='hosting');
  assert.equal(checks.identity.state,'healthy');
  assert.equal(checks.owner.state,'signed-in');
  assert.equal(checks.removal.state,'not-done');
  const observed=await read(confirmedCookie);
  assert.equal(observed.completion,'confirmed');
  assert.ok(Number.isFinite(Date.parse(observed.signInConfirmedAt)));
  assert.equal(observed.signInConfirmedSender,fixture.sender);
  assert.equal((await fixture.request('/auth/signout',{},confirmedCookie)).status,204);
  assert.deepEqual(await read(initial.cookie),observed,'the confirmation remains visible after signing out');

  const oldToken=await send(1);
  await fixture.worker.close();
  fixture=await hostedMailFixture(persist,secret,'Checkout Oncall');
  const changed=await read(initial.cookie);
  assert.equal(changed.completion,'changed-since');
  assert.equal(changed.signInConfirmedAt,undefined);
  assert.equal(changed.signInConfirmedSender,undefined);
  assert.deepEqual(await read(await confirm(oldToken)),changed,'an old link can sign in without confirming the new sender');
  const freshToken=await send();
  assert.deepEqual(await read(initial.cookie),changed,'delivery and preview alone leave the new sender unconfirmed');
  const freshCookie=await confirm(freshToken);
  const fresh=await read(freshCookie);
  assert.equal(fresh.completion,'confirmed');
  assert.equal(fresh.signInConfirmedSender,fixture.sender);
  assert.ok(Date.parse(fresh.signInConfirmedAt)>Date.parse(observed.signInConfirmedAt));
  await exerciseOwnerPaging(fixture,freshCookie);
  console.log('PASS hosted SendGrid readiness and owner-only pages: current sender confirmation survives sign-out; a display-name change requires a fresh link; the old pending link cannot confirm it; email paging respects owner, step, delay and acknowledgment');
 } finally {
  await fixture?.worker.close();
  await rm(persist,{recursive:true,force:true});
 }
}

async function exerciseOwnerPaging({worker,request,owner},cookie) {
 const ok=async(path,input,status=200)=>{
  const reply=await request(path,input,cookie);
  assert.equal(reply.status,status,path);
  return reply.value;
 };
 const actor=(await ok('/api/session')).member;
 const other=await ok('/api/members',{name:'Backup responder',role:'responder',password:'synthetic-readiness-backup'},201);
 const save=async(member,revision,address,delays)=>ok('/api/members/'+member.id+'/notification-rules',{
  revision,contacts:[{id:'work',type:'email',label:'Work inbox',address,countryCode:null}],
  rules:delays.map((delayMinutes,index)=>({id:'email-'+index,contact:'work',delayMinutes,urgency:'high'})),
 });
 await save(actor,0,owner,[0]);
 // Even a rule pointing to the owner must be refused when it belongs to another member.
 await save(other,0,owner,[0]);
 const start=Date.now(), service='checkout-mail', key=randomBytes(32).toString('hex');
 const rotation=member=>({anchorLocal:'2026-01-01T00:00',periodDays:1,members:[member],ambiguity:'earlier'});
 await ok('/api/command',{type:'service',id:service,name:'Checkout API',environment:'production',owner:actor.id,runbook:[],pager:''});
 const rota=await ok('/api/paging/schedules',{id:service,service,name:'Checkout rota',revision:0,timezone:'UTC',
  validFrom:'2026-01-01T00:00:00.000Z',validUntil:null,primary:rotation(actor.id),backup:rotation(other.id),overrides:[]});
 await ok('/api/intake/sources',{id:service,name:'Checkout monitor',provider:'pagerduty',service,key,revision:0},201);
 const trigger=async id=>ok('/v2/enqueue',{routing_key:key,event_action:'trigger',dedup_key:id,
  payload:{summary:'Checkout timeout '+id,source:'private synthetic source',severity:'critical',custom_details:{detail:'private synthetic payload'}}},202);
 const alertFor=async id=>(await ok('/api/state')).alerts.find(alert=>alert.key===id);
 const readRun=async alert=>(await ok('/api/on-call/notifications?alert='+alert.id)).runs[0];
 const calls=async()=>(await ok('/__provider_calls')).calls.filter(call=>call.subject.startsWith('Oncall page'));
 const tick=async at=>{await worker.time(at);await ok('/__provider_cron');};
 await worker.time(start);
 await trigger('rule-only');
 const first=await alertFor('rule-only');
 assert.equal((await readRun(first)).assignedTo.id,actor.id);
 assert.equal((await calls()).length,0,'the webhook sends nothing');
 assert.equal((await ok('/api/paging/channels')).text,'not-configured');
 await tick(start+30_000);
 const [page]=await calls();
 assert.deepEqual(page.to,[{email:owner}]);
 assert.equal(page.subject,'Oncall page: Checkout timeout rule-only','the subject names what is down, never an id');
 assert.match(page.text,/Checkout timeout rule-only/);
 assert.match(page.text,/Service: Checkout API/);
 assert.match(page.text,/Urgency: high/);
 assert.ok(page.text.includes('/alerts/'+first.id));
 assert.ok(!page.text.includes('private synthetic'));
 assert.deepEqual((await readRun(first)).pages.map(p=>[p.channel,p.status,p.attempts]),[['email','sent',1]]);

 await ok('/api/paging/policies',{service,scheduleId:rota.id,revision:0,secondStep:'backup',
  primaryWaitSeconds:180,backupWaitSeconds:180,retrySeconds:10,maxAttempts:1});
 await save(actor,1,owner,[1,2]);
 await worker.time(start+60_000);
 await trigger('escalates');
 const escalates=await alertFor('escalates');
 await tick(start+119_000);
 assert.equal((await readRun(escalates)).pages.length,0,'the configured delay has not elapsed');
 await tick(start+121_000);
 await tick(start+181_000);
 await tick(start+241_000);
 const run=await readRun(escalates);
 assert.deepEqual(run.pages.map(p=>[p.step,p.status]),[[1,'sent'],[1,'sent'],[2,'skipped']]);
 assert.equal(run.pages.at(-1).detail,'owner-only mail: not sent to '+other.name);
 assert.equal((await calls()).length,3,'the backup rule never reaches the provider');

 await worker.time(start+300_000);
 await trigger('acknowledged');
 const acknowledged=await alertFor('acknowledged');
 await tick(start+361_000);
 const items=(await ok('/api/triage?kind=alerts&status=open&limit=100')).items;
 const {kind,id,revision}=items.find(item=>item.id===acknowledged.id);
 const result=await ok('/api/triage/bulk',{operationId:'readiness-page-ack',action:'acknowledge',items:[{kind,id,revision}],confirmedCount:1,reason:'Responding'});
 assert.equal(result.results[0].ok,true);
 await tick(start+540_000);
 assert.equal((await readRun(acknowledged)).status,'answered');
 assert.equal((await readRun(acknowledged)).pages.length,1);
 assert.equal((await calls()).length,4,'acknowledgment stops the repeat and escalation');
}
