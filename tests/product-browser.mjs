import {alertNotificationRunBrowser} from './alert-notification-run-browser.mjs';
import {shiftStart} from './shift-start.mjs';
// Owner fault regression: synthetic data through the emitted Worker and browser doors.
async function ownerFaultsBrowser(page,context,worker) {
 const request=async(path,data,status=200,cookie)=>{
  const response=await worker.request(path,data,cookie??ownerCookie);
  assert.equal(response.status,status,`${path}: ${response.value?.error??''}`);return response.value;
 };
 const checkScreen=async label=>{assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' fits at 1440');const findings=(await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()).violations.filter(v=>['serious','critical'].includes(v.impact));assert.equal(findings.length,0,label+' has no serious/critical accessibility violations');};
 const outboundBefore=(await worker.outboundRequests()).length;
 const ownerCookie=(await context.cookies()).map(c=>c.name+'='+c.value).join('; '),actor=(await request('/api/session')).member;
 for(const id of ['fault-checkout','fault-billing'])await request('/api/command',{type:'service',id,name:id==='fault-checkout'?'Checkout':'Billing',environment:'test',owner:actor.id,runbook:[],pager:''});
 const viewer=await request('/api/members',{name:'Synthetic observer',role:'viewer',password:'synthetic-observer-password'},201),responder=await request('/api/members',{name:'Synthetic responder',role:'responder',password:'synthetic-responder-password'},201);
 const observerLogin=await worker.request('/api/login',{name:viewer.name,password:'synthetic-observer-password'}),responderLogin=await worker.request('/api/login',{name:responder.name,password:'synthetic-responder-password'});
 const revoked=await worker.request('/api/login',{name:responder.name,password:'synthetic-responder-password'});await worker.request('/api/logout',{},revoked.cookie);
 const expired=await worker.request('/api/login',{name:viewer.name,password:'synthetic-observer-password'});const expiredToken=expired.cookie.split('=')[1];worker.sql("UPDATE sessions SET expires=0 WHERE token='"+createHash('sha256').update(expiredToken).digest('hex')+"'");
 const revealPath='/api/integrations/native/fault-alert/reveal',key=randomBytes(32).toString('hex');
 await request('/api/sources',{id:'fault-alert',key,mode:'bearer',scopes:['fault-checkout']});
 const beforeAudit=await request('/api/audit/export');
 for(let i=0;i<2;i++)assert.ok((await request(revealPath,{})).key===key,'admin reads the same key repeatedly');
 const audit=await request('/api/audit/export');assert.equal(audit.rows.filter(r=>r.kind==='source.key-reveal').length-beforeAudit.rows.filter(r=>r.kind==='source.key-reveal').length,2);
 assert.ok(!JSON.stringify(audit).includes(key),'audit excludes the key');
 await request(revealPath,{},403,observerLogin.cookie);await request(revealPath,{},403,responderLogin.cookie);await request(revealPath,{},401,revoked.cookie);await request(revealPath,{},401,expired.cookie);assert.equal((await worker.request(revealPath,{})).status,401);
 worker.sql("CREATE TRIGGER fault_reveal_audit BEFORE INSERT ON oc_admin_audit WHEN NEW.kind='source.key-reveal' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
 const failed=await worker.request(revealPath,{},ownerCookie);assert.equal(failed.status,503);assert.ok(!JSON.stringify(failed.value).includes(key),'failed audit returns no key');worker.sql('DROP TRIGGER fault_reveal_audit');
 const raw=worker.sql("SELECT key_custody FROM sources WHERE id='fault-alert'")[0].key_custody;assert.ok(raw.startsWith('v1.')&&!raw.includes(key),'held bearer key is encrypted');
 const payload={source:'fault-alert',eventId:'synthetic-fault-trigger',service:'fault-checkout',environment:'test',key:'synthetic-fault',generation:'one',intent:'trigger',severity:'warning',title:'Synthetic checkout check',observedAt:new Date().toISOString(),evidence:''};
 assert.equal((await worker.send('/api/ingress/fault-alert',JSON.stringify(payload),{'content-type':'application/json',authorization:'Bearer '+key})).status,201,'an external sender can use the revealed key');
 await context.grantPermissions(['clipboard-read','clipboard-write']);
 await page.goto(worker.origin+'/settings/integrations/native%3Afault-alert');await page.getByRole('button',{name:'Show key',exact:true}).click();
 const credential=page.getByRole('region',{name:'Created credential',exact:true});await credential.getByRole('button',{name:'Copy',exact:true}).click();assert.ok(await page.evaluate(()=>navigator.clipboard.readText())===key,'copy preserves the revealed key');
 await checkScreen('Key reveal');
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`evidence/browser/fault-key-${width}.png`,fullPage:true,mask:[credential.locator('input')]});}
 await page.setViewportSize({width:1440,height:1000});await credential.getByRole('button',{name:'Done',exact:true}).click();
 const rotated=randomBytes(32).toString('hex');await request('/api/sources',{id:'fault-alert',key:rotated,mode:'bearer',scopes:['fault-checkout']});
 assert.ok((await request(revealPath,{})).key===rotated);assert.equal((await worker.send('/api/ingress/fault-alert',JSON.stringify({...payload,eventId:'synthetic-old-key'}),{'content-type':'application/json',authorization:'Bearer '+key})).status,401);
 for(const kind of ['signed','intake','change']){const otherKey=randomBytes(32).toString('hex'),id='fault-'+kind;
  if(kind==='signed')await request('/api/sources',{id,key:otherKey,mode:'signed',scopes:['fault-checkout']});
  else await request(kind==='intake'?'/api/intake/sources':'/api/changes/sources',{id,name:'Synthetic '+kind,provider:kind==='intake'?'pagerduty':'native',service:'fault-checkout',key:otherKey,mode:'bearer',revision:0},201);
  assert.ok((await request('/api/integrations/'+(kind==='signed'?'native':kind)+'/'+id+'/reveal',{})).key===otherKey,'configured source kind supports readback');
 }
 const routedKey=randomBytes(32).toString('hex');await request('/api/routing/keys',{id:'fault-routed',name:'Shared monitoring door',provider:'alertmanager',scope:['fault-checkout','fault-billing'],owner:actor.id,key:routedKey,revision:0,rules:[],catchAll:'fault-checkout'},201);assert.ok((await request('/api/integrations/intake/fault-routed/reveal',{})).key===routedKey);
 await page.setViewportSize({width:1440,height:1000});await page.goto(worker.origin+'/settings/routing');await selectRoutedSource(page,'fault-routed');await page.getByRole('button',{name:'Show key',exact:true}).click();const routedCredential=page.getByRole('region',{name:'Created credential',exact:true});await routedCredential.getByLabel('Private key',{exact:true}).waitFor();assert.ok(await routedCredential.getByLabel('Private key',{exact:true}).inputValue()===routedKey);
 await checkScreen('Routed key reveal');
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`evidence/browser/fault-routed-key-${width}.png`,fullPage:true,mask:[routedCredential.locator('input')]});}await page.setViewportSize({width:1440,height:1000});await routedCredential.getByRole('button',{name:'Done',exact:true}).click();
 const contacts=[{id:'work',type:'email',label:'Work email',address:'synthetic-person@example.test',countryCode:null}],rules=[{id:'immediate',contact:'work',delayMinutes:0,urgency:'high'}];
 const path='/api/members/'+responder.id+'/notification-rules';
 await request(path,{revision:0,contacts,rules},200,responderLogin.cookie);
 await request('/api/members/'+actor.id+'/notification-rules',{revision:0,contacts,rules},403,responderLogin.cookie);await request(path,{revision:1,contacts,rules},403,observerLogin.cookie);
 await page.setViewportSize({width:1440,height:1000});await page.goto(worker.origin+'/settings/team');const person=page.getByRole('article',{name:responder.name,exact:true});await person.locator('summary').filter({hasText:'Contact methods and notification rules'}).click();await person.getByLabel('Email address',{exact:true}).waitFor();assert.equal(await person.getByLabel('Email address',{exact:true}).inputValue(),contacts[0].address);
 await person.getByLabel('Delay in minutes',{exact:true}).fill('2');await person.getByRole('button',{name:'Save notification rules',exact:true}).click();await person.getByRole('status').filter({hasText:'Contact methods and notification rules saved'}).waitFor();assert.equal((await request(path)).rules[0].delayMinutes,2);
 await checkScreen('Person notification rules');
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await person.scrollIntoViewIfNeeded();await page.screenshot({path:`evidence/browser/fault-person-${width}.png`,fullPage:true});}
 const observerContext=await context.browser().newContext({baseURL:worker.origin,viewport:{width:1440,height:1000}});await observerContext.addCookies(observerLogin.cookie.split('; ').map(pair=>({name:pair.split('=')[0],value:pair.split('=').slice(1).join('='),url:worker.origin})));const observerPage=await observerContext.newPage();
 try{await observerPage.goto(worker.origin+'/settings/team');const readonly=observerPage.getByRole('article',{name:responder.name,exact:true});await readonly.locator('summary').click();await readonly.getByLabel('Email address',{exact:true}).waitFor();assert.equal(await readonly.getByLabel('Email address',{exact:true}).isDisabled(),true);assert.equal(await readonly.getByRole('button',{name:'Save notification rules',exact:true}).count(),0);await observerPage.goto(worker.origin+'/settings/integrations/native%3Afault-alert');assert.equal(await observerPage.getByRole('button',{name:'Show key',exact:true}).count(),0);}finally{await observerContext.close();}
 const importedDoor=ownerDoor(worker,ownerCookie),sharedSource={users:[{id:'fault-pd-person',name:'Synthetic shared responder',email:'shared-responder@example.test'}],schedules:[{id:'fault-pd-rota',name:'Shared support rota',time_zone:'UTC',schedule_layers:[{id:'fault-layer',name:'Daily',start:'2026-01-01T09:00:00Z',rotation_virtual_start:'2026-01-01T09:00:00Z',rotation_turn_length_seconds:86400,users:[{user:{id:'fault-pd-person'}}],restrictions:[]}]}],escalation_policies:[{id:'fault-pd-policy',name:'Shared support escalation',num_loops:0,escalation_rules:[{escalation_delay_in_minutes:5,targets:[{id:'fault-pd-rota',type:'schedule_reference'}]}]}],services:['one','two'].map(id=>({id:'fault-pd-service-'+id,name:'Source '+id,escalation_policy:{id:'fault-pd-policy',type:'escalation_policy_reference'}}))};
 const planned=await importedDoor.preview('pagerduty',JSON.stringify(sharedSource));assert.equal(planned.status,200);assert.equal(planned.value.rejected.length,0);assert.equal(planned.value.items.flatMap(i=>i.effects).filter(e=>e.targetKind==='policy').length,1);assert.equal(planned.value.items.flatMap(i=>i.effects).filter(e=>e.targetKind==='schedule').length,1);
 assert.equal((await importedDoor.apply('pagerduty',planned.value)).status,200);
 const checked=await importedDoor.call('pagerduty','reconcile',{planId:planned.value.planId});
 assert.equal(checked.status,200);
 assert.equal(checked.value.ok,true,'the shared schedule and escalation policy match their saved import plan');
 const objects=await request('/api/move-in/objects'),importedRota=objects.find(o=>o.targetId==='pagerduty:fault-pd-rota'),importedPolicy=objects.find(o=>o.targetId==='pagerduty:fault-pd-policy');assert.equal(importedPolicy.value.serviceSources.length,2);assert.ok(importedPolicy.value.serviceSources.every(s=>s.policyId===importedPolicy.targetId));
 await page.setViewportSize({width:1440,height:1000});await page.goto(worker.origin+'/settings/move-in');const adoptionForm=page.locator('.move-in-objects > li').filter({has:page.getByText('Shared support rota',{exact:true})});await adoptionForm.getByRole('button',{name:'Make schedule live',exact:true}).click();
 await adoptionForm.getByRole('combobox',{name:'Service for Shared support rota',exact:true}).selectOption('fault-checkout');await adoptionForm.locator('input[type=checkbox][value="fault-billing"]').check();await adoptionForm.getByLabel('Shared escalation policy',{exact:true}).selectOption(importedPolicy.targetId);
 assert.ok((await adoptionForm.innerText()).includes('Source one, Source two'));await checkScreen('Shared import adoption');
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await adoptionForm.scrollIntoViewIfNeeded();await page.screenshot({path:`evidence/browser/fault-adoption-${width}.png`,fullPage:true});}
 const adoption={id:importedRota.targetId,revision:importedRota.revision,service:'fault-checkout',services:['fault-checkout','fault-billing'],members:{'shared-responder@example.test':responder.id},policy:{id:importedPolicy.targetId,revision:importedPolicy.revision},confirm:true};
 await request('/api/move-in/adopt',{...adoption,services:['fault-checkout','missing']},400);await request('/api/move-in/adopt',{...adoption,policy:{...adoption.policy,revision:'stale'}},409);
 worker.sql("CREATE TRIGGER fault_shared_adoption BEFORE INSERT ON paging_policies BEGIN SELECT RAISE(ABORT,'synthetic policy failure'); END");
 await request('/api/move-in/adopt',adoption,503);assert.equal((await request('/api/paging/state')).schedules.filter(s=>s.id===importedRota.targetId).length,0);worker.sql('DROP TRIGGER fault_shared_adoption');
 await request('/api/move-in/adopt',adoption,201);await request('/api/move-in/adopt',adoption,409);
 const shared=await request('/api/paging/state');assert.equal(shared.schedules.filter(s=>s.id===importedRota.targetId).length,1);assert.equal(shared.policies.filter(p=>p.id===importedPolicy.targetId).length,1);assert.deepEqual(shared.policies.find(p=>p.id===importedPolicy.targetId).services,adoption.services);
 const oncall=await request('/api/on-call');assert.equal(oncall.rotas.filter(r=>r.id===importedRota.targetId).length,1);assert.ok(!oncall.unrostered.some(s=>adoption.services.includes(s.id)));
 for(const service of adoption.services){const sourceId='fault-'+service,key=randomBytes(32).toString('hex');await request('/api/sources',{id:sourceId,key,mode:'bearer',scopes:[service]});const received=await worker.send('/api/ingress/'+sourceId,JSON.stringify({...payload,source:sourceId,service,eventId:'shared-'+service}),{'content-type':'application/json',authorization:'Bearer '+key});assert.equal(received.status,201);const state=await request('/api/state');assert.equal(state.alerts.find(a=>a.service===service&&a.events.includes(received.value.id)).onCall.policy.scheduleId,importedRota.targetId);}
 const sharedAlerts=(await request('/api/state')).alerts.filter(a=>a.onCall?.policy.scheduleId===importedRota.targetId);const afterWait=Math.max(...sharedAlerts.map(a=>Date.parse(a.onCall.startedAt)))+301000;await worker.time(afterWait);assert.equal((await worker.send('/cdn-cgi/local/scheduled',undefined,{},'GET')).status,200);const completed=(await request('/api/state')).alerts.filter(a=>a.onCall?.policy.scheduleId===importedRota.targetId);assert.ok(completed.every(a=>a.onCall.state==='completed'&&a.onCall.step===1&&a.onCall.records.every(r=>r.step===1)),'a single source step never invents a second notification');await worker.time(null);
 // Navigate bounded two-week history pages and inspect a retained past override.
 const rota=shared.schedules.find(s=>s.id===importedRota.targetId),past=Date.now()-7*86400000,override={id:'fault-past-cover',role:'primary',start:new Date(past).toISOString(),end:new Date(past+3600000).toISOString(),member:actor.id};
 const proposal={schedule:{...rota,overrides:[override]},from:past,to:past+86400000},review=await request('/api/schedules/'+encodeURIComponent(rota.id)+'/review',proposal);await request('/api/schedules/'+encodeURIComponent(rota.id)+'/apply',{...proposal,digest:review.digest,confirmed:true});
 await page.setViewportSize({width:1440,height:1000});await page.goto(worker.origin+'/on-call/'+encodeURIComponent(rota.id));await page.getByRole('button',{name:'Previous two weeks',exact:true}).click();await page.getByRole('heading',{name:'Previous shifts',exact:true}).waitFor();await page.locator('.oc-cover-list').getByText(actor.name,{exact:true}).waitFor();
 const historyResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/paging/preview'&&r.request().method()==='POST'&&r.request().postDataJSON()?.from<Date.now()-27*86400000);await page.getByRole('button',{name:'Previous two weeks',exact:true}).click();const history=await (await historyResponse).json();assert.ok(history.length>0&&history.length<100);assert.ok(history.every(span=>span.at<Date.now()-14*86400000));
 await page.getByRole('button',{name:'Next two weeks',exact:true}).click();await page.locator('.oc-cover-list').getByText(actor.name,{exact:true}).waitFor();
 await checkScreen('Past schedule coverage');
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`evidence/browser/fault-history-${width}.png`,fullPage:true});}
 await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'Current two weeks',exact:true}).click();await page.getByRole('heading',{name:'Next two weeks',exact:true}).waitFor();
 await page.goto(worker.origin+'/settings/integrations/new/events');await page.getByRole('textbox',{name:'Name',exact:true}).fill('New monitoring door');await page.getByRole('combobox',{name:'Service',exact:true}).selectOption('fault-checkout');await page.getByRole('button',{name:'Create source',exact:true}).click();
 const createdCredential=page.getByRole('region',{name:'Created credential',exact:true});await createdCredential.getByLabel('Private key',{exact:true}).waitFor();const createdValue=await createdCredential.getByLabel('Private key',{exact:true}).inputValue();
 await checkScreen('Created source credential');for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`evidence/browser/fault-created-key-${width}.png`,fullPage:true,mask:[createdCredential.locator('input')]});}await page.setViewportSize({width:1440,height:1000});await page.getByRole('link',{name:'Open source',exact:true}).click();await page.getByRole('button',{name:'Show key',exact:true}).click();assert.ok(await page.getByRole('region',{name:'Created credential',exact:true}).getByLabel('Private key',{exact:true}).inputValue()===createdValue,'a newly created source can be read back after leaving the creation page');await page.getByRole('region',{name:'Created credential',exact:true}).getByRole('button',{name:'Done',exact:true}).click();
 await page.goto(worker.origin+'/settings/routing');const createRouted=page.locator('.routing-create');await createRouted.locator('summary').click();await createRouted.getByRole('textbox',{name:'Name',exact:true}).fill('New routed monitoring door');await createRouted.getByRole('checkbox').first().check();await createRouted.getByRole('button',{name:'Create routed key',exact:true}).click();const createdRouted=createRouted.getByRole('region',{name:'Created credential',exact:true});await createdRouted.getByLabel('Private key',{exact:true}).waitFor();const createdRoutedValue=await createdRouted.getByLabel('Private key',{exact:true}).inputValue();
 await checkScreen('Created routed credential');for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`evidence/browser/fault-created-routed-key-${width}.png`,fullPage:true,mask:[createdRouted.locator('input')]});}await page.setViewportSize({width:1440,height:1000});await createdRouted.getByRole('button',{name:'Done',exact:true}).click();await page.getByRole('button',{name:'Show key',exact:true}).click();assert.ok(await page.getByRole('region',{name:'Created credential',exact:true}).getByLabel('Private key',{exact:true}).inputValue()===createdRoutedValue,'a new routed key can be read after dismissing its creation value');await page.getByRole('region',{name:'Created credential',exact:true}).getByRole('button',{name:'Done',exact:true}).click();
 assert.equal((await request('/api/paging/state')).paging,'OFF');
 assert.equal((await worker.outboundRequests()).length-outboundBefore,0,'fault journeys never send outbound traffic');
 await writeFile('evidence/browser/owner-faults-receipt.json',JSON.stringify({key:{createdRoutedRead:true,createdSourceRead:true,routedRead:true,repeatRead:true,audited:true,encrypted:true,auditFailureRefused:true,externalSend:true,rotationInvalidates:true,nonAdminRefused:true},person:{selfEdit:true,adminEdit:true,otherReadOnly:true},sharing:{importedPolicies:1,importedRotas:1,sourceServiceReferences:2,nativePolicies:1,nativeRotas:1,workspaceServiceReferences:2,atomicRollback:true,alertsUseSharedRota:true},history:{twoWeekPages:true,pastOverrides:true,previousAndCurrent:true},paging:'OFF',outboundRequests:0,assertionWidth:1440,seriousCriticalAccessibilityFindings:0,screenshots:[1440,390]},null,2)+'\n');
}

import {readableNamesBrowser} from './readable-names-browser.mjs'
import {assertInstallationChecklist} from './readiness.mjs'
import {nightResponseScenario,assertNightResponse,responseCsvRows} from './response-report-fixture.mjs'
import {openWorkspaceSection,openHistoryComparison,selectRoutedSource,keyboardUser,focusWorkspace,openIncidentAction} from './keyboard.mjs'
import assert from 'node:assert/strict'
import {isDeepStrictEqual} from 'node:util'
import {randomBytes,createHmac,createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {chromium,expect} from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import {localWorker,ownerDoor,durableSnapshot} from './worker.mjs'
import {importedEmailBrowser,productBrowserJourney,triageFiltersBrowser,incidentRolesBrowser,providerExport,supportStartBrowser,scheduleCoordinationBrowser,keyboardCoordination,coverageRulesBrowser,sharedIncidentLinks,unmatchedAlertQueue} from './product-browser-journey.mjs'
import {redact} from './diagnostics.mjs'
// OC-059: one oversized real intake produces readable service custody and an owner queue alert.
async function incompleteIntakeBrowser(page,context) {
 const origin=new URL(page.url()).origin
 const request=async(path,data,status=200)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data})
  assert.equal(response.status(),status,`OC-059 ${path} response`)
  return response.json()
 }
 const {member}=await request('/api/session'),source='synthetic-oncall-1',name='Payments Alertmanager',key=randomBytes(32).toString('hex')
 await request('/api/command',{type:'service',id:'payments',name:'Payments',environment:'production',owner:member.id,runbook:['Check payment authorization errors against the gateway dashboard.'],pager:''})
 await request('/api/routing/keys',{id:source,name,provider:'alertmanager',scope:['payments'],owner:member.id,key,revision:0,rules:[{id:'payments-team',match:'all',conditions:[{field:'labels.team',op:'equals',value:'payments'}],target:{service:'payments'}}],catchAll:null},201)
 const title='Payment gateway authorization errors',incompleteTitle='Incomplete intake: '+name
 const payload={version:'4',receiver:'oncall',status:'firing',groupKey:'payments-production',groupLabels:{team:'payments'},commonLabels:{},commonAnnotations:{},alerts:[{status:'firing',labels:{alertname:'PaymentGatewayErrors',team:'payments',severity:'critical'},annotations:{summary:title,description:'Authorization failures exceed the service objective.'},startsAt:new Date().toISOString(),endsAt:'0001-01-01T00:00:00Z',fingerprint:'synthetic-oncall-2',generatorURL:'https://monitoring.example.test/payments'}],padding:'x'.repeat(3*1024*1024)}
 const admitted=await context.request.post('/api/monitoring/'+source,{headers:{'content-type':'application/json',authorization:'Bearer '+key},data:JSON.stringify(payload)})
 assert.equal(admitted.status(),202,'oversized Alertmanager intake retains readable and incomplete records')
 const reply=await admitted.json()
 assert.equal(reply.truncation,true);assert.equal(reply.receipts.length,1);assert.ok(reply.incomplete?.receipt)
 const state=await request('/api/state'),readable=state.intakeReceipts.find(r=>r.id===reply.receipts[0].id),incomplete=state.intakeReceipts.find(r=>r.id===reply.incomplete.receipt)
 assert.equal(readable.service,'payments');assert.equal(readable.routing.rule,'payments-team')
 assert.ok(state.events.some(event=>event.id===readable.event&&event.title===title))
 assert.equal(incomplete.service,null);assert.equal(incomplete.event,null);assert.equal(incomplete.outcome,'unrouted')
 const queued=state.alerts.find(alert=>alert.id===incomplete.alert)
 assert.ok(queued,'incomplete unrouted custody is a native alert');assert.equal(queued.service,null);assert.equal(queued.owner,member.id);assert.deepEqual(queued.events,[])
 assert.equal(queued.urgency,'high');assert.equal(queued.obligation.urgency,'high');assert.deepEqual(queued.obligation.target,{kind:'user',id:member.id})
 assert.equal(queued.obligation.state,'recorded');assert.equal(queued.obligation.paging,'off');assert.equal(queued.obligation.automatic,false)
 const checkScreen=async(screen,width)=>{
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0,'no hydration mismatch on the current screen')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${screen} fits ${width}px`)
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()
  assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[],`${screen} has no serious or critical accessibility violations at ${width}px`)
  await page.screenshot({path:`evidence/browser/oc059-${screen}-${width}.png`,fullPage:true})
 }
 for(const width of [1440]) {
  await page.setViewportSize({width,height:1000})
  await openWorkspaceSection(page,'alerts')
  await focusWorkspace(page)
  await page.locator('.alert-row').filter({hasText:title}).click();
  const routedCard=page.getByRole('article',{name:'Alert details',exact:true});
  await routedCard.getByText(/Payments · production · active/).waitFor();
  await page.goto(origin+'/alerts');await page.locator('.alert-row').filter({hasText:incompleteTitle}).click();
  const ownerCard=page.getByRole('article',{name:'Alert details',exact:true});
  await ownerCard.getByText(/Integration unrouted queue.*active$/).waitFor();await ownerCard.getByText('Event context',{exact:true}).click()
  await ownerCard.getByText('Details',{exact:true}).click()
  await ownerCard.getByText(`Paging obligation: recorded · Integration owner: ${member.name} · high urgency · recorded only; non-automatic.`,{exact:true}).waitFor()
  assert.ok(await ownerCard.isVisible())
  const incidentService=ownerCard.getByLabel('Incident service',{exact:true}),declare=ownerCard.getByRole('button',{name:'Declare incident from alert',exact:true})
  assert.equal(await incidentService.inputValue(),'','owner queue declaration requires an explicit service choice')
  assert.equal(await declare.isEnabled(),false)
  assert.deepEqual(await incidentService.locator('option').evaluateAll(options=>options.map(option=>option.value)),['','payments'],'queue declaration offers only services in the integration scope')
  await incidentService.selectOption('payments');assert.equal(await declare.isEnabled(),true)
  await page.screenshot({path:`evidence/browser/oc056-queue-service-${width}.png`,fullPage:true})
  await checkScreen('alerts',width)
  await ownerCard.scrollIntoViewIfNeeded();await page.screenshot({path:`evidence/browser/oc059-alerts-focus-${width}.png`})
  await openWorkspaceSection(page,'routing')
  await selectRoutedSource(page,source)
  const diagnostics=page.getByRole('region',{name:'Routing diagnostics',exact:true})
  await diagnostics.getByRole('heading',{name:incompleteTitle,exact:true}).waitFor()
  await diagnostics.getByText('High-urgency incomplete-intake alert · integration-owner page obligation recorded · recorded only; non-automatic.',{exact:true}).waitFor()
  await diagnostics.getByLabel('Routing receipt filter',{exact:true}).selectOption('all')
  await diagnostics.getByRole('heading',{name:title,exact:true}).waitFor()
  assert.ok(await diagnostics.getByRole('heading',{name:title,exact:true}).isVisible())
  assert.ok(await diagnostics.getByRole('heading',{name:incompleteTitle,exact:true}).isVisible())
  await checkScreen('routing',width)
  await diagnostics.getByRole('heading',{name:incompleteTitle,exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:`evidence/browser/oc059-routing-focus-${width}.png`})
 }
 await openWorkspaceSection(page,'alerts')
 await page.locator('.alert-row').filter({hasText:incompleteTitle}).click();
 const ownerCard=page.getByRole('article',{name:'Alert details',exact:true})
 await ownerCard.getByLabel('Incident service',{exact:true}).selectOption('payments')
 await ownerCard.getByRole('button',{name:'Declare incident from alert',exact:true}).click()
 await page.locator('.detail').getByRole('heading',{name:incompleteTitle,exact:true}).waitFor()
 const declaredState=await request('/api/state'),original=declaredState.alerts.find(alert=>alert.id===queued.id)
 assert.equal(original.service,null);assert.deepEqual(original.events,[]);assert.deepEqual(original.obligation.target,{kind:'user',id:member.id})
 assert.equal(declaredState.intakeReceipts.find(receipt=>receipt.id===incomplete.id).service,null,'declaring leaves the unrouted receipt untouched')
 assert.ok(declaredState.incidents.some(incident=>incident.service==='payments'&&incident.alerts.includes(queued.id)),'explicit scoped choice declares from the owner queue')
}

// OC-056: publish response rules, recover a native alert, and keep human incidents open.
async function staleMergeTargetBrowser(context, req, target, source, proof) {
 const origin = worker.origin;
 const viewport = {width:1440,height:1000};
 const contexts = [];
 const offOrigin = [];
 const observeRequest = request => {
  const url = new URL(request.url());
  if (['http:','https:'].includes(url.protocol) && url.origin !== origin) offOrigin.push(url.origin);
 };
 const commandResponse = (page, type) => page.waitForResponse(response =>
  new URL(response.url()).pathname === '/api/command' && response.request().method() === 'POST' &&
  response.request().postDataJSON()?.type === type);
 const incidentPath = id => origin + '/incidents/' + encodeURIComponent(id);
 const open = async (page, incident) => {
  await page.goto(incidentPath(incident.id));
  await page.locator('.detail').getByRole('heading',{name:incident.title,exact:true}).waitFor();
 };
 const signIn = async name => {
  const password = randomBytes(24).toString('hex');
  const member = await req('/api/members',{name,role:'responder',password},201);
  const session = await context.browser().newContext({baseURL:origin,viewport,extraHTTPHeaders:{connection:'close'}});
  contexts.push(session);
  session.on('request',observeRequest);
  const page = await session.newPage();
  await page.goto(origin + '/signin/local');
  await page.getByLabel('Name',{exact:true}).fill(name);
  await page.getByLabel('Password',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/on-call');
  const reply = await session.request.get('/api/session');
  assert.equal(reply.status(),200);
  const {member: signedIn} = await reply.json();
  assert.deepEqual([signedIn.id,signedIn.role],[member.id,'responder']);
  return {page,member};
 };
 const {workspaceRevision: ignored, ...pagingBefore} = await req('/api/paging/state');
 assert.equal(pagingBefore.paging,'OFF');
 try {
  const reviewer = await signIn('Synthetic merge reviewer');
  const editor = await signIn('Synthetic target note author');
  await open(editor.page,target);
  await open(reviewer.page,target);
  await reviewer.page.getByRole('button',{name:'Incident actions',exact:true}).focus();
  await expect(reviewer.page.getByRole('tooltip',{name:'Incident actions',exact:true})).toBeVisible();
  const dialog = await openIncidentAction(reviewer.page,'Merge related incidents');
  await dialog.getByRole('button',{name:'Close',exact:true}).focus();
  await expect(dialog.getByRole('tooltip',{name:'Close dialog',exact:true})).toBeVisible();
  const workflow = dialog.getByRole('region',{name:'Incident workflows',exact:true});
  const reason = 'The replica investigation explains the same checkout impact.';
  await workflow.getByRole('checkbox',{name:new RegExp(source.title)}).check();
  await workflow.getByLabel('Reason for merging',{exact:true}).fill(reason);
  const reviewed = await req('/api/state');
  const reviewedTarget = reviewed.incidents.find(row=>row.id===target.id);
  const reviewedSource = reviewed.incidents.find(row=>row.id===source.id);
  assert.equal(reviewedSource.revision,source.revision);
  await workflow.getByRole('button',{name:'Review merge',exact:true}).click();
  const confirm = workflow.getByRole('button',{name:'Merge selected incidents',exact:true});
  await expect(confirm).toBeVisible();

  const outboundBefore = await proof.outbound();
  assert.deepEqual(outboundBefore,[]);
  const note = 'Separate responder confirmed continuing customer impact.';
  await editor.page.getByLabel('Observation, decision or evidence',{exact:true}).fill(note);
  const [accepted] = await Promise.all([
   commandResponse(editor.page,'note'),
   editor.page.getByRole('button',{name:'Add note',exact:true}).click(),
  ]);
  assert.equal(accepted.status(),200);
  const updated = await accepted.json();
  const entry = updated.timeline.at(-1);
  assert.deepEqual([entry.kind,entry.text,entry.actor],['note',note,editor.member.id]);
  assert.deepEqual(updated,{
   ...reviewedTarget,revision:reviewedTarget.revision+1,timeline:[...reviewedTarget.timeline,entry],
  },'the independent note is the only incident update');
  const expectedState = {
   ...reviewed,revision:reviewed.revision+1,
   incidents:reviewed.incidents.map(row=>row.id===target.id?updated:row),
  };
  // Let the original sheet receive current workspace data without reopening the review.
  await focusWorkspace(reviewer.page);
  await expect(reviewer.page.locator('.timeline .event').filter({hasText:note})).toHaveCount(1);
  const afterNote = proof.snapshot();

  const [rejected] = await Promise.all([commandResponse(reviewer.page,'merge-incidents'),confirm.click()]);
  assert.deepEqual(rejected.request().postDataJSON(),{
   type:'merge-incidents',incident:target.id,revision:reviewedTarget.revision,
   sources:[{id:source.id,revision:reviewedSource.revision}],reason,
  },'confirm sends the reviewed target and source revisions after the target changes');
  assert.equal(rejected.status(),409);
  const conflict = dialog.getByRole('alert').filter({hasText:/Incident changed/});
  await expect(conflict).toBeVisible();
  await expect(dialog.getByRole('status').filter({hasText:/Merged|Saved/})).toHaveCount(0);
  await expect(reviewer.page.locator('.notice[role="status"]')).not.toContainText('Saved');
  assert.equal(new URL(reviewer.page.url()).pathname,new URL(incidentPath(target.id)).pathname);
  assert.deepEqual(await req('/api/state'),expectedState,'the refusal adds no alias, link, role, timeline or revision change');
  const {workspaceRevision, ...pagingAfter} = await req('/api/paging/state');
  assert.equal(workspaceRevision,expectedState.revision);
  assert.deepEqual(pagingAfter,pagingBefore);
  assert.deepEqual(await proof.outbound(),outboundBefore);

  const afterRefusal = proof.snapshot();
  const auditTables = ['oc_admin_audit','oc_audit_clock','oc_audit_identities'];
  for (const [table, rows] of Object.entries(afterNote)) {
   if (!auditTables.includes(table)) assert.ok(isDeepStrictEqual(afterRefusal[table],rows),'refusal preserves ' + table);
  }
  const priorAudit = new Set(afterNote.oc_admin_audit.map(row=>row.id));
  const refusals = afterRefusal.oc_admin_audit.filter(row=>!priorAudit.has(row.id));
  assert.equal(refusals.length,1);
  const [refusal] = refusals;
  const label = (kind,id) => afterRefusal.oc_audit_identities.find(row=>row.kind===kind&&row.entity_id===id).label;
  assert.deepEqual([refusal.kind,refusal.outcome,refusal.actor,refusal.subject],
   ['command.merge-incidents','refused',label('member',reviewer.member.id),label('entity',target.id)]);
  assert.equal(refusal.before_revision,refusal.after_revision);
  assert.equal(refusal.workspace_before,expectedState.revision);
  assert.equal(refusal.workspace_after,expectedState.revision);
  assert.equal(refusal.paging_before,refusal.paging_after);
  assert.equal(refusal.handoff_before,refusal.handoff_after);

  const directory = process.env.ONCALL_BROWSER_EVIDENCE ?? './evidence/browser';
  await mkdir(directory,{recursive:true});
  const violations = (await new AxeBuilder({page:reviewer.page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()).violations;
  assert.deepEqual(violations.filter(item=>['serious','critical'].includes(item.impact)),[]);
  assert.ok(await reviewer.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  for (const width of [1440,390]) {
   await reviewer.page.setViewportSize({...viewport,width});
   await conflict.scrollIntoViewIfNeeded();
   await reviewer.page.screenshot({path:directory + '/oc050-stale-merge-target-' + width + '.png'});
  }
  await open(editor.page,source);
  assert.equal(editor.page.url(),incidentPath(source.id),'the refused source remains independently navigable');
  assert.deepEqual(offOrigin,[],'neither browser session makes an outbound request');
  await writeFile(directory + '/oc050-stale-merge-target.json',JSON.stringify({
   assertionWidth:viewport.width,screenshotWidths:[1440,390],noteStatus:accepted.status(),mergeStatus:rejected.status(),
   reviewedTargetRevision:reviewedTarget.revision,committedTargetRevision:updated.revision,
   submittedTargetRevision:rejected.request().postDataJSON().revision,
   reviewedSourceRevision:reviewedSource.revision,submittedSourceRevision:rejected.request().postDataJSON().sources[0].revision,
   visibleConflict:true,successClaim:false,onlyIndependentNote:true,sourceRemainsSeparate:true,
   refusalCount:refusals.length,refusalActorRole:reviewer.member.role,paging:pagingAfter.paging,pagingUnchanged:true,outboundRequests:outboundBefore.length,browserOutboundRequests:offOrigin.length,
  },null,2)+'\n');
  console.log('PROBE OC-050 acceptance 2 stale merge target: independent responder note 200, original reviewed merge 409, visible conflict without success, only the note persists, one responder-attributed refusal, paging OFF and zero outbound requests');
 } finally {
  await Promise.all(contexts.map(session=>session.close()));
 }
}

async function responsePolicyBrowser(page,context) {
 const origin=new URL(page.url()).origin
 const request=async(path,data,status=200)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data})
  assert.equal(response.status(),status,`OC-056 ${path} response`)
  return response.json()
 }
 const {member}=await request('/api/session')
 const checkScreen=async(screen,width,focus)=>{
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0,'response flow has no hydration mismatch')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${screen} fits ${width}px`)
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()
  assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[],`${screen} has no serious or critical accessibility violations at ${width}px`)
  await page.screenshot({path:`evidence/browser/oc056-${screen}-${width}.png`,fullPage:true})
  await focus.scrollIntoViewIfNeeded()
  await page.screenshot({path:`evidence/browser/oc056-${screen}-focus-${width}.png`})
 }
 for(const width of [1440]) {
  await page.setViewportSize({width,height:1000})
  const serviceId='response-'+width,serviceName='Checkout response '+width,source='synthetic-oncall-response-'+width,key=randomBytes(32).toString('hex')
  await request('/api/command',{type:'service',id:serviceId,name:serviceName,environment:'production',owner:member.id,runbook:['Confirm successful checkout requests before resolving.'],pager:''})
  const orchestration=await request('/api/command',{type:'policy',service:serviceId,severity:'*',action:'route',owner:member.id,reason:'Checkout owner coordinates this service'})
  await request('/api/routing/keys',{id:source,name:'Checkout native monitor '+width,provider:'native',authentication:'bearer',scope:[serviceId],owner:member.id,key,revision:0,rules:[],catchAll:serviceId},201)
  const viewName='Checkout commander review '+width
  await request('/api/triage/views',{name:viewName,query:{}})
  await openWorkspaceSection(page,'services')
  await focusWorkspace(page)
  await page.goto(origin+'/settings/services/'+encodeURIComponent(serviceId));
  const service=page.locator('.service-page')
  const responsePolicy=service.locator('details.urgency-policy').filter({has:page.locator('summary').filter({hasText:/^Response ·/})})
  await responsePolicy.locator(':scope > summary').click()
  const event=(id,intent='trigger',severity='warning')=>({source:'intake:'+source,eventId:id+'-'+intent,service:serviceId,environment:'production',key:id,generation:'checkout-cycle',intent,severity,title:`Checkout ${id} ${width}`,observedAt:new Date().toISOString(),evidence:'https://monitoring.example.test/checkout'})
  const send=async(input)=>{
   const response=await context.request.post('/api/ingress/intake:'+source,{headers:{authorization:'Bearer '+key},data:input})
   assert.equal(response.status(),201,'native monitoring admission succeeds')
   return response.json()
  }
  const policyPath='/api/response/services/'+serviceId
  const apply=async action=>{
   const applied=page.waitForResponse(reply=>new URL(reply.url()).pathname===policyPath&&reply.request().method()==='POST')
   await action();assert.equal((await applied).status(),201,'a response setting applies without a separate publication step')
   await responsePolicy.getByRole('status').filter({hasText:'Saved.'}).waitFor()
  }
  // A draft left by an older installation must not appear as the live setting.
  await page.evaluate(id=>localStorage.setItem(`oncall:draft:response:${id}:0`,JSON.stringify({kind:'response',id,baseVersion:0,value:{defaultMode:'incident',recoveredNotice:'silent',rules:[]}})),serviceId)
  await page.reload();await responsePolicy.locator(':scope > summary').click()
  assert.equal(await responsePolicy.getByLabel('Default response',{exact:true}).inputValue(),'alert-only','the control starts with the applied value, not an unpublished browser draft')
  await apply(()=>responsePolicy.getByLabel('Default response',{exact:true}).selectOption('incident'))
  await page.reload();await responsePolicy.locator(':scope > summary').click()
  assert.equal(await responsePolicy.getByLabel('Default response',{exact:true}).inputValue(),'incident','the applied selection survives reload')
  await expect(responsePolicy.locator(':scope > summary')).toHaveText('Response · Opens an incident')
  const automaticReceipt=await send(event('changed-default'))
  let currentState=await request('/api/state'),automaticAlert=currentState.alerts.find(alert=>alert.events.includes(automaticReceipt.id))
  assert.ok(currentState.incidents.some(incident=>incident.alerts.includes(automaticAlert.id)),'the next real monitoring alert opens an incident using the changed default')
  assert.equal(currentState.services.find(row=>row.id===serviceId).responsePolicies.at(-1).by,member.id,'automatic history attributes the change to the signed-in owner')
  await apply(()=>responsePolicy.getByLabel('Default response',{exact:true}).selectOption('alert-only'))
  // A refused save stays visibly unapplied, including after reload, and Retry
  // applies the retained choice rather than claiming success from local storage.
  await page.route('**'+policyPath,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic save unavailable'})}))
  const saveRefused=page.waitForResponse(reply=>new URL(reply.url()).pathname===policyPath&&reply.request().method()==='POST')
  await responsePolicy.getByLabel('Default response',{exact:true}).selectOption('incident');assert.equal((await saveRefused).status(),503)
  await responsePolicy.getByRole('button',{name:'Retry',exact:true}).waitFor()
  await expect(responsePolicy.locator(':scope > summary')).toHaveText('Response · Alert-only')
  await responsePolicy.getByRole('status').filter({hasText:'Not in effect yet.'}).waitFor()
  await page.unroute('**'+policyPath)
  page.once('dialog',dialog=>dialog.accept());await page.reload();await responsePolicy.locator(':scope > summary').click()
  await responsePolicy.getByRole('status').filter({hasText:'Not in effect yet.'}).waitFor()
  await expect(responsePolicy.locator(':scope > summary')).toHaveText('Response · Alert-only')
  const unappliedReceipt=await send(event('unapplied-default'))
  currentState=await request('/api/state');const unappliedAlert=currentState.alerts.find(alert=>alert.events.includes(unappliedReceipt.id))
  assert.ok(!currentState.incidents.some(incident=>incident.alerts.includes(unappliedAlert.id)),'a failed setting does not change new-alert behaviour')
  await apply(()=>responsePolicy.getByRole('button',{name:'Retry',exact:true}).click())
  const retriedReceipt=await send(event('retried-default'))
  currentState=await request('/api/state');const retriedAlert=currentState.alerts.find(alert=>alert.events.includes(retriedReceipt.id))
  assert.ok(currentState.incidents.some(incident=>incident.alerts.includes(retriedAlert.id)),'Retry applies the retained default to the next new alert')
  await apply(()=>responsePolicy.getByLabel('Default response',{exact:true}).selectOption('alert-only'))
  await apply(()=>responsePolicy.getByLabel('On source recovery',{exact:true}).selectOption('notified'))
  await apply(()=>responsePolicy.getByRole('button',{name:'Add response rule',exact:true}).click())
  await apply(()=>responsePolicy.getByLabel('Rule urgency',{exact:true}).selectOption('high'))
  await apply(()=>responsePolicy.getByLabel('Rule severity',{exact:true}).selectOption('critical'))
  await apply(()=>responsePolicy.getByLabel('Rule orchestration policy',{exact:true}).selectOption(orchestration.id))
  const storedPolicy=(await request('/api/state')).services.find(item=>item.id===serviceId).responsePolicies.at(-1)
  assert.equal(storedPolicy.defaultMode,'alert-only');assert.equal(storedPolicy.recoveredNotice,'notified')
  assert.deepEqual(storedPolicy.rules.map(rule=>[rule.urgency,rule.severity,rule.policy,rule.mode]),[['high','critical',orchestration.id,'incident']])
  await responsePolicy.locator('.service-policy-history > summary').click()
  await responsePolicy.getByRole('heading',{name:`Version ${storedPolicy.version} · Alert-only`,exact:true}).waitFor()
  await checkScreen('policy',width,responsePolicy.locator(':scope > summary'))
  const warning=event('slow-payments'),critical=event('checkout-unavailable','trigger','critical')
  await send(warning)
  const admitted=await request('/api/state'),warningAlert=admitted.alerts.find(alert=>alert.source==='intake:'+source&&alert.key===warning.key)
  assert.equal(warningAlert.obligation.policy.mode,'alert-only')
  assert.equal(admitted.incidents.some(incident=>incident.alerts.includes(warningAlert.id)),false,'warning remains alert-only')
  await send({...warning,eventId:'slow-payments-recovery',intent:'recover',severity:'info'})
  await openWorkspaceSection(page,'alerts')
  await focusWorkspace(page)
  await page.locator('.alert-row').filter({hasText:warning.title}).click();
  const alertCard=page.getByRole('article',{name:'Alert details',exact:true});await alertCard.getByText('Event context',{exact:true}).click();
  await alertCard.getByText('stopped by source recovery',{exact:true}).waitFor()
  await alertCard.getByText(/Recovered notice: Everyone already notified · recorded/).waitFor()
  await alertCard.getByText(/Attempt cancellation:/).waitFor()
  const recoveredState=await request('/api/state'),stopped=recoveredState.alerts.find(alert=>alert.id===warningAlert.id)
  assert.equal(stopped.state,'recovered');assert.equal(stopped.obligation.state,'stopped')
  assert.ok(stopped.obligation.receipt);await alertCard.getByText(/Recovery recorded/).waitFor()
  await checkScreen('alert-recovery',width,alertCard)
  await alertCard.getByRole('button',{name:'Declare incident from alert',exact:true}).click()
  await page.locator('.detail').getByRole('heading',{name:warning.title,exact:true}).waitFor()
  assert.ok((await request('/api/state')).incidents.some(incident=>incident.alerts.includes(warningAlert.id)),'a human can declare from a recovered alert')
  await openWorkspaceSection(page,'alerts')
  const alerts=page.getByRole('region',{name:'Alerts list',exact:true})
  await alerts.waitFor()
  await page.waitForResponse(async response=>new URL(response.url()).pathname==='/api/workspace'&&response.ok()&&(await response.json()).unchanged===true)
  await send(critical)
  const arrivingAlert=alerts.getByText(critical.title,{exact:true})
  await expect(arrivingAlert).toBeVisible({timeout:8000})
  const automaticState=await request('/api/state'),criticalAlert=automaticState.alerts.find(alert=>alert.source==='intake:'+source&&alert.key===critical.key),incident=automaticState.incidents.find(incident=>incident.alerts.includes(criticalAlert.id))
  assert.ok(incident?.automaticDeclaration,'critical rule automatically declares an incident')
  await arrivingAlert.click();
  const criticalCard=page.getByRole('article',{name:'Alert details',exact:true});
  await criticalCard.getByRole('link',{name:'In incident '+critical.title,exact:true}).click()
  const detail=page.locator('.detail')
  let incidentContext=await openIncidentAction(page,'Service context')
  await incidentContext.getByText('Automatic declaration · service response policy',{exact:true}).waitFor()
  await incidentContext.getByRole('button',{name:'Close',exact:true}).click()
  await detail.getByRole('button',{name:'Acknowledge',exact:true}).click()
  // The state class carries the enum; the visible label can change independently.
  await detail.locator('.incident-state.state-acknowledged').waitFor()
  // A different assignee must not hide the commander's recovery reminder.
  await detail.getByRole('button',{name:/^Assignee:/}).click()
  await page.getByRole('listbox',{name:'Assignee',exact:true}).getByRole('option',{name:'Unassigned',exact:true}).click()
  await detail.getByRole('status').filter({hasText:'Saved'}).waitFor()
  await detail.getByRole('button',{name:'Other steps ▾',exact:true}).click()
  await detail.getByRole('button',{name:'Mark recovered',exact:true}).click()
  const evidence=detail.getByLabel('Recovery evidence URL',{exact:true})
  const evidenceUrl='https://monitoring.example.test/checkout/recovery'
  await evidence.fill(evidenceUrl)
  const recoverySaves=[]
  const commandPath='**/api/command'
  const raceRecovery=async route=>{
   const input=route.request().postDataJSON()
   if(input?.type!=='transition'||input.state!=='recovered')return route.continue()
   if(!recoverySaves.length)await send({...critical,eventId:'checkout-recovery',intent:'recover',severity:'info'})
   const response=await route.fetch()
   recoverySaves.push(response.status())
   await route.fulfill({response})
  }
  await page.route(commandPath,raceRecovery)
  await detail.getByRole('button',{name:'Mark recovered',exact:true}).click()
  const conflict=detail.getByRole('alert').filter({hasText:/source recover/i})
  const applyEdit=conflict.getByRole('button',{name:'Apply my edit',exact:true})
  await expect(applyEdit).toBeVisible()
  await expect(evidence).toHaveValue(evidenceUrl)
  incidentContext=await openIncidentAction(page,'Service context')
  const recovery=incidentContext.getByRole('region',{name:'Source recovery',exact:true})
  await recovery.getByText('all alerts recovered — awaiting resolution',{exact:true}).waitFor()
  await recovery.locator('p').filter({hasText:'Commander reminder: '+member.name}).waitFor()
  await incidentContext.getByRole('button',{name:'Close',exact:true}).click()
  const retainedTimeline=detail.getByRole('region',{name:'Timeline',exact:true});
  const earlier=retainedTimeline.getByRole('button',{name:/^Earlier entries/});if(await earlier.count())await earlier.click();
  const generatedCopy=await retainedTimeline.innerText();
  assert.doesNotMatch(generatedCopy,/\b[A-Z]{2,}-\d{3}\b/,'automatic declaration and recovery explain themselves without clause codes');
  assert.ok(!generatedCopy.includes(criticalAlert.obligation.policy.rule),'automatic declaration does not expose an internal response-rule identity');
  assert.ok((await retainedTimeline.locator('.event small').allTextContents()).includes('Source: Checkout native monitor '+width),'routed source history uses its configured name');
  // The phone incident is its own page; list controls are reached through Back.
  if(width===390)await page.locator('.incident-back').click()
  const reminderView=page.getByRole('region',{name:'My commander reminders',exact:true})
  await reminderView.getByRole('button',{name:critical.title,exact:true}).waitFor()
  const open=(await request('/api/state')).incidents.find(item=>item.id===incident.id)
  assert.equal(open.state,'acknowledged');assert.equal(open.commander,member.id);assert.equal(open.assignee,null)
  assert.equal(open.sourceRecovery.reminder.commander,member.id);assert.equal(open.sourceRecovery.reminder.state,'recorded')
  await page.locator('.saved-views > summary').click()
  const deleteView=page.getByRole('button',{name:'Delete view '+viewName,exact:true})
  await keyboardUser(page).reach(deleteView)
  assert.equal(await page.getByRole('tooltip',{name:'Delete view '+viewName,exact:true}).isVisible(),true,'saved-view delete tooltip is visible immediately on keyboard focus')
  if(width===390)await reminderView.getByRole('button',{name:critical.title,exact:true}).click()
  incidentContext=await openIncidentAction(page,'Service context')
  await checkScreen('incident-recovery',width,incidentContext.getByRole('region',{name:'Source recovery',exact:true}))
  await incidentContext.getByRole('button',{name:'Close',exact:true}).click()
  if(width===390)await page.locator('.incident-back').click()
  await reminderView.getByRole('button',{name:critical.title,exact:true}).click()
  assert.deepEqual(recoverySaves,[409],'recovery draft is sent once before the responder applies it')
  await applyEdit.click()
  await detail.locator('.incident-state.state-recovered').waitFor()
  await page.unroute(commandPath,raceRecovery)
  assert.deepEqual(recoverySaves,[409,200])
  assert.equal((await request('/api/state')).incidents.find(item=>item.id===incident.id).recovery,evidenceUrl)
  await detail.getByRole('button',{name:'Resolve',exact:true}).last().click()
  const summary=detail.getByLabel('Resolution summary',{exact:true})
  await summary.fill('')
  await detail.getByRole('button',{name:'Resolve',exact:true}).last().click()
  assert.equal(await summary.evaluate(input=>input.validity.valueMissing),true,'browser resolution requires a summary')
  // Submit the same real form without client validation to prove the server refusal is announced.
  await summary.evaluate(input=>input.required=false)
  const refused=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/command'&&response.request().method()==='POST')
  await detail.getByRole('button',{name:'Resolve',exact:true}).last().click()
  assert.equal((await refused).status(),400,'server refuses resolution without a summary')
  await page.locator('.failure-line[role="alert"]').waitFor()
  assert.match(await page.locator('.failure-line[role="alert"]').innerText(),/summary/i)
  assert.equal((await request('/api/state')).incidents.find(item=>item.id===incident.id).state,'recovered','refused resolution leaves the incident open')
  await checkScreen('resolution-refused',width,page.locator('.failure-line[role="alert"]'))
 }
}

async function incidentWorkflowBrowser(page,context,proof) {
 const origin=new URL(page.url()).origin;
 const req=async(path,data,status=200,session=context)=>{const r=data===undefined?await session.request.get(path):await session.request.post(path,{headers:{origin},data});assert.equal(r.status(),status,`OC-050 ${path}`);return r.json()};
 const {member}=await req('/api/session');
 const capture=async(name,width,focus)=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`OC-050 ${name} fits ${width}`);
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[]);
  await page.screenshot({path:`evidence/browser/oc050-${name}-${width}.png`,fullPage:true});await focus.scrollIntoViewIfNeeded();await page.screenshot({path:`evidence/browser/oc050-${name}-focus-${width}.png`});
 };
 const submit=async(button)=>{const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/command'&&r.request().method()==='POST');await button.click();assert.equal((await response).status(),200)};
 for(const width of [1440]){
  await page.setViewportSize({width,height:1000});const serviceId='workflow-'+width,serviceName='Checkout incident workflow '+width;
  await req('/api/command',{type:'service',id:serviceId,name:serviceName,environment:'production',owner:member.id,runbook:['Check replica health before changing customer traffic.'],pager:''});
  await openWorkspaceSection(page,'services');await focusWorkspace(page);
  await page.goto(origin+'/settings/services/'+encodeURIComponent(serviceId));
  const service=page.locator('.service-page'),settings=service.getByRole('region',{name:'Incident template for '+serviceName});
  await service.getByText('Incident template',{exact:true}).click();
  await settings.getByLabel('Critical severity wording',{exact:true}).fill('Checkout unavailable');await settings.getByLabel('Warning severity wording',{exact:true}).fill('Checkout degraded');await settings.getByLabel('Info severity wording',{exact:true}).fill('Customer impact under investigation');
  await settings.getByLabel('Impact prompt',{exact:true}).fill('Which checkout paths and customers are affected?');await settings.getByLabel('Incident types (one per line)',{exact:true}).fill('Database failure\nTraffic saturation');
  await settings.getByRole('button',{name:'Add checklist item',exact:true}).click();await settings.getByLabel('Checklist item 1',{exact:true}).fill('Confirm customer checkout recovery');await settings.getByRole('button',{name:/^Publish version/}).click();await settings.getByLabel('Reason',{exact:true}).fill('Keep checkout response consistent across shifts.');
  await submit(settings.getByRole('button',{name:/^Publish version/}));await expect.poll(async()=>(await req('/api/state')).services.find(item=>item.id===serviceId).incidentTemplates?.length??0).toBe(1);await capture('template',width,settings);
  await openWorkspaceSection(page,'incidents');await page.getByRole('button',{name:'Declare incident',exact:true}).click();
  const form=page.locator('form').filter({has:page.getByRole('button',{name:'Declare',exact:true})});const targetTitle='Checkout customer impact '+width;
  await form.getByLabel('Incident title',{exact:true}).fill(targetTitle);await form.getByLabel('Service',{exact:true}).selectOption(serviceId);await form.getByText('More options',{exact:true}).click();await form.getByLabel('Incident type (service template)',{exact:true}).selectOption('Database failure');await form.getByLabel('Severity',{exact:true}).selectOption('warning');await form.getByLabel('Customer impact and current evidence',{exact:true}).fill('Customers observe slower checkout; response team is investigating.');await submit(form.getByRole('button',{name:'Declare',exact:true}));
  await page.locator('.detail').getByRole('heading',{name:targetTitle,exact:true}).waitFor();let state=await req('/api/state'),target=state.incidents.find(i=>i.title===targetTitle);assert.equal(target.template.incidentType,'Database failure');
  await incidentRolesBrowser(page,context,target,{proof});
  const sourceId='synthetic-oncall-workflow-'+width,key=randomBytes(32).toString('hex');await req('/api/sources',{id:sourceId,key,mode:'bearer',scopes:[serviceId]});
  const alerts=[];for(const keyName of ['checkout-replica','unrelated-batch']){const r=await context.request.post('/api/ingress/'+sourceId,{headers:{origin,authorization:'Bearer '+key},data:{source:sourceId,eventId:keyName+'-'+width,service:serviceId,environment:'production',key:keyName,generation:'cycle-'+width,intent:'trigger',severity:'warning',title:keyName+' investigation',observedAt:new Date().toISOString(),evidence:''}});assert.equal(r.status(),201);const receipt=await r.json();alerts.push((await req('/api/state')).alerts.find(a=>a.events.includes(receipt.id)).id)}
  const monitoringId='synthetic-oncall-split-'+width,monitoringKey=randomBytes(32).toString('hex'),alertTitle='Receipt processing queue older than 15 minutes',fingerprint='0123456789abcdef'.repeat(4);
  await req('/api/intake/sources',{id:monitoringId,name:'Synthetic receipt Alertmanager',provider:'alertmanager',service:serviceId,key:monitoringKey,revision:0},201);
  const accepted=await context.request.post('/api/monitoring/'+monitoringId,{headers:{authorization:'Bearer '+monitoringKey},data:{version:'4',receiver:'oncall',status:'firing',groupKey:'synthetic-oncall-receipts',groupLabels:{},commonLabels:{},commonAnnotations:{},alerts:[{status:'firing',labels:{alertname:'ReceiptQueue',severity:'warning'},annotations:{summary:alertTitle},startsAt:new Date().toISOString(),endsAt:'0001-01-01T00:00:00Z',fingerprint,generatorURL:''}]}});assert.equal(accepted.status(),202);
  const providerAlert=(await req('/api/state')).alerts.find(alert=>alert.source==='intake:'+monitoringId);assert.match(providerAlert.key,/^alertmanager:[a-f0-9]{64}$/);alerts.push(providerAlert.id);
  const sourceTitle='Replica and batch investigation '+width;let source=await req('/api/command',{type:'declare',service:serviceId,severity:'warning',title:sourceTitle,summary:'Investigate related source alerts before separating the batch group.',alerts});source=await req('/api/command',{type:'note',incident:source.id,revision:source.revision,text:'Replica lag was observed before customer impact.'});source=await req('/api/command',{type:'action',incident:source.id,revision:source.revision,title:'Replica capacity follow-up',owner:member.id,escalationRecipient:member.id,due:'2026-12-01',completionPolicy:'human-review',priority:'P2'});
  await focusWorkspace(page);const workflow=page.getByRole('region',{name:'Incident workflows',exact:true});
  await staleMergeTargetBrowser(context,req,target,source,proof);
  await focusWorkspace(page);
  const checklist=page.getByRole('region',{name:'Runbook',exact:true}).getByRole('checkbox',{name:'Confirm customer checkout recovery',exact:false});const [tick]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/command'&&r.request().method()==='POST'),checklist.check()]);assert.equal(tick.status(),200);await page.getByRole('region',{name:'Runbook',exact:true}).getByText(/Last changed by/).waitFor();await capture('checklist',width,page.getByRole('region',{name:'Runbook',exact:true}));
  await openIncidentAction(page,'Merge related incidents');await workflow.locator('label').filter({hasText:sourceTitle}).getByRole('checkbox').check();await workflow.getByLabel('Reason for merging',{exact:true}).fill('The replica investigation explains the same checkout impact.');await workflow.getByRole('button',{name:'Review merge',exact:true}).click();await submit(workflow.getByRole('button',{name:'Merge selected incidents',exact:true}));await page.getByRole('button',{name:'Close',exact:true}).click();await openIncidentAction(page,'Service context');
  await workflow.getByText('Retained source incidents',{exact:true}).waitFor();await workflow.locator('summary').filter({hasText:sourceTitle}).click();await workflow.getByText('Replica lag was observed before customer impact.',{exact:true}).waitFor();await workflow.getByLabel('Completion evidence for Replica capacity follow-up',{exact:true}).fill('https://example.test/replica-capacity');await submit(workflow.getByRole('button',{name:'Submit evidence for Replica capacity follow-up',exact:true}));await workflow.getByLabel('Acceptance reason for Replica capacity follow-up',{exact:true}).fill('The commander reviewed the retained dependency evidence.');await submit(workflow.getByRole('button',{name:'Accept completion of Replica capacity follow-up',exact:true}));assert.equal((await req('/api/state')).incidents.find(i=>i.id===source.id).actions[0].done,true);await capture('merge',width,workflow);
  await page.goto(origin+'/incidents/'+encodeURIComponent(source.id));await page.locator('.detail').getByRole('heading',{name:targetTitle,exact:true}).waitFor();await page.waitForURL(url=>url.pathname==='/incidents/'+encodeURIComponent(target.id));await capture('alias',width,page.locator('.detail'));
  await openIncidentAction(page,'Split alerts into a new incident');
  const alertChoices=workflow.getByRole('group',{name:'Alert groups',exact:true}),choice=alertChoices.locator('label').filter({hasText:alertTitle});await choice.waitFor();
  const choiceText=await choice.innerText();assert.ok(choiceText.includes(serviceName)&&choiceText.includes('production'),'the split choice names the service and environment');assert.ok(!(await alertChoices.innerText()).includes(providerAlert.key)&&!(await alertChoices.innerText()).includes(fingerprint),'the split picker keeps provider fingerprints internal');
  for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await page.screenshot({path:`evidence/browser/oc050-split-picker-${proofWidth}.png`,fullPage:true});}
  await page.setViewportSize({width:1440,height:1000});await choice.getByRole('checkbox').check();await workflow.locator('label').filter({hasText:'unrelated-batch'}).getByRole('checkbox').check();await workflow.getByLabel('New incident title',{exact:true}).fill('Independent batch delay '+width);await workflow.getByLabel('New incident impact summary',{exact:true}).fill('Batch processing is separate from checkout customer impact.');await workflow.getByLabel('Reason for splitting',{exact:true}).fill('The batch alert is unrelated to the replica incident.');await workflow.getByRole('button',{name:'Review split',exact:true}).click();await submit(workflow.getByRole('button',{name:'Split selected alerts',exact:true}));await page.getByRole('button',{name:'Close',exact:true}).click();
  state=await req('/api/state');const child=state.incidents.find(i=>i.title==='Independent batch delay '+width);assert.equal(child.state,'acknowledged');assert.ok(child.alerts.includes(providerAlert.id),'the selected readable provider alert moves to the new incident');assert.ok(!state.incidents.find(i=>i.id===target.id).alerts.includes(providerAlert.id));assert.equal(state.incidents.find(i=>i.id===target.id).state,'acknowledged');assert.equal(child.splitFrom.incident,target.id);assert.equal(child.template.version,1);assert.equal((await req('/api/handoffs/context/'+child.id)).source.incident.declaration.kind,'split','a split origin remains usable by the existing reviewed handoff door');
  await page.goto(origin+'/incidents/'+encodeURIComponent(child.id));await page.locator('.detail').getByRole('heading',{name:child.title,exact:true}).waitFor();await openIncidentAction(page,'Service context');await capture('split',width,workflow);await page.getByRole('button',{name:'Close',exact:true}).click();

  await staleSplitConfirmation(page,context,req,proof,{source:child,selected:providerAlert.id,selectedTitle:alertTitle,retained:alerts[1]});
 }
 console.log('PASS OC-050 incident workflows browser: service template publication and typed declaration, commander checklist, merge/source history, alias redirect and split without lifecycle change at 1440; overflow, axe and hydration checked');
}

async function staleSplitConfirmation(page,context,req,proof,{source,selected,selectedTitle,retained}) {
 const origin=new URL(page.url()).origin;
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'./evidence/browser';
 await mkdir(directory,{recursive:true});
 const password=randomBytes(24).toString('hex');
 const editor=await req('/api/members',{name:'Synthetic split note author',role:'responder',password},201);
 const otherSession=await context.browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}});
 const outbound=[];
 const recordExternal=request=>{
  if(/^https?:/.test(request.url())&&new URL(request.url()).origin!==origin)outbound.push(request.url());
 };
 context.on('request',recordExternal);
 otherSession.on('request',recordExternal);
 try {
  await req('/api/login',{name:editor.name,password},200,otherSession);
  assert.equal((await req('/api/session',undefined,200,otherSession)).member.id,editor.id);
  const {member:reviewer}=await req('/api/session');
  assert.notEqual(reviewer.id,editor.id);

  const reviewed=await req('/api/state');
  const incident=reviewed.incidents.find(row=>row.id===source.id);
  assert.deepEqual(new Set(incident.alerts),new Set([selected,retained]));
  assert.equal(incident.alerts.length,2);
  const service=reviewed.services.find(row=>row.id===incident.service);
  assert.ok(!service.team||reviewed.teams.some(team=>team.id===service.team&&team.visibility==='public'));
  const dialog=await openIncidentAction(page,'Split alerts into a new incident');
  const workflow=dialog.getByRole('region',{name:'Incident workflows',exact:true});
  const choices=workflow.getByRole('group',{name:'Alert groups',exact:true});
  assert.equal(await choices.getByRole('checkbox').count(),2);
  await choices.locator('label').filter({hasText:selectedTitle}).getByRole('checkbox').check();
  const draft={title:'Receipt queue backlog investigation',summary:'Investigate the separate queue signal.',reason:'The queue signal has a different cause.'};
  await workflow.getByLabel('New incident title',{exact:true}).fill(draft.title);
  await workflow.getByLabel('New incident impact summary',{exact:true}).fill(draft.summary);
  await workflow.getByLabel('Reason for splitting',{exact:true}).fill(draft.reason);
  await workflow.getByRole('button',{name:'Review split',exact:true}).click();
  const confirm=workflow.getByRole('button',{name:'Split selected alerts',exact:true});
  await confirm.waitFor();

  const capture=async(stage,focus)=>{
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000});
    await focus.scrollIntoViewIfNeeded();
    await page.screenshot({path:`${directory}/oc050-stale-split-${stage}-${width}.png`});
   }
   await page.setViewportSize({width:1440,height:1000});
  };
  await capture('review',confirm);
  const pagingRecords=({workspaceRevision,...records})=>records;
  const pagingBefore=await req('/api/paging/state');
  assert.equal(pagingBefore.paging,'OFF');
  const before=proof.snapshot();
  const note='Independent responder confirmed the batch backlog while the split was under review.';
  const update=await req('/api/command',{type:'note',incident:incident.id,revision:incident.revision,text:note},200,otherSession);
  const entry=update.timeline.at(-1);
  assert.deepEqual({kind:entry.kind,actor:entry.actor,text:entry.text},{kind:'note',actor:editor.id,text:note});
  assert.deepEqual(update,{...incident,revision:incident.revision+1,timeline:[...incident.timeline,entry]});
  const afterNote=await req('/api/state');
  assert.deepEqual(afterNote,{
   ...reviewed,revision:reviewed.revision+1,
   incidents:reviewed.incidents.map(row=>row.id===incident.id?update:row),
  },'the attributed note and its revisions are the only protected state change');
  const pagingAfterNote=await req('/api/paging/state');
  assert.deepEqual(pagingRecords(pagingAfterNote),pagingRecords(pagingBefore),'the note creates no paging work');
  const noteRecords=proof.snapshot();
  const auditTables=new Set(['oc_admin_audit','oc_audit_clock','oc_audit_identities']);
  const unchangedExcept=(previous,current,allowed,message)=>{
   const custody=snapshot=>Object.fromEntries(Object.entries(snapshot).filter(([table])=>!allowed.has(table))
    .map(([table,rows])=>[table,createHash('sha256').update(JSON.stringify(rows)).digest('hex')]));
   assert.deepEqual(custody(current),custody(previous),message);
  };
  unchangedExcept(before,noteRecords,new Set([...auditTables,'oc_incidents','workspace_control','agent_door_events']),
   'only the note and its bookkeeping write durable rows');
  const previousEvents=before.agent_door_events;
  const addedEvents=noteRecords.agent_door_events.filter(row=>!previousEvents.some(previous=>previous.id===row.id));
  assert.equal(addedEvents.length,1);
  assert.deepEqual(noteRecords.agent_door_events.filter(row=>row.id!==addedEvents[0].id),previousEvents);
  const {type,uri,actor,native_revision}=JSON.parse(addedEvents[0].event);
  assert.deepEqual({type,uri,actor,native_revision},{
   type:'incidents.updated',uri:'oncall://incidents/'+incident.id,
   actor:{kind:'person',person:{id:editor.id,name:editor.name}},native_revision:update.revision,
  });

  const [refused]=await Promise.all([
   page.waitForResponse(response=>new URL(response.url()).pathname==='/api/command'&&response.request().method()==='POST'),
   confirm.click(),
  ]);
  assert.deepEqual(refused.request().postDataJSON(),{
   type:'split-incident',incident:incident.id,revision:incident.revision,alerts:[selected],...draft,
  },'confirmation sends the reviewed source revision and selected alert');
  assert.equal(refused.status(),409);
  const failure=workflow.getByRole('alert');
  await expect(failure).toBeVisible();
  await expect(failure).toHaveText(/[Ii]ncident changed.*[Rr]eload/);
  const visibleConflict=await failure.innerText();
  await expect(workflow.getByRole('status')).toHaveCount(0);
  await expect(workflow.getByRole('link',{name:draft.title,exact:true})).toHaveCount(0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'the split refusal fits at 1440');
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter(row=>['serious','critical'].includes(row.impact)),[]);
  await capture('refused',failure);

  const after=await req('/api/state');
  assert.ok(!after.incidents.some(row=>row.title===draft.title),'no child incident is created');
  assert.deepEqual(after,afterNote,'the split refusal preserves the incident, both alert links and exact alert source and generation custody');
  assert.deepEqual(await req('/api/paging/state'),pagingAfterNote);
  const refusedRecords=proof.snapshot();
  unchangedExcept(noteRecords,refusedRecords,auditTables,'the split refusal only writes audit custody');
  const priorAudit=noteRecords.oc_admin_audit;
  const refusals=refusedRecords.oc_admin_audit.filter(row=>row.ordinal>Math.max(...priorAudit.map(record=>record.ordinal)));
  assert.equal(refusals.length,1);
  assert.deepEqual(refusedRecords.oc_admin_audit.filter(row=>row.ordinal!==refusals[0].ordinal),priorAudit);
  const [audit]=refusals;
  const label=(kind,id)=>refusedRecords.oc_audit_identities.find(row=>row.kind===kind&&row.entity_id===id).label;
  assert.deepEqual([audit.kind,audit.outcome,audit.actor,audit.subject],[
   'command.split-incident','refused',label('member',reviewer.id),label('entity',incident.id),
  ]);
  assert.equal(audit.before_revision,audit.after_revision);
  assert.deepEqual([audit.workspace_before,audit.workspace_after],[afterNote.revision,afterNote.revision]);
  assert.equal(audit.paging_before,audit.paging_after);
  assert.equal(audit.handoff_before,audit.handoff_after);
  assert.deepEqual(await proof.outbound(),[]);
  assert.deepEqual(outbound,[]);
  const close=dialog.getByRole('button',{name:'Close',exact:true});
  await close.focus();
  await page.getByRole('tooltip',{name:'Close dialog',exact:true}).waitFor();
  await close.click();
  await writeFile(directory+'/oc050-stale-split.json',JSON.stringify({
   assertionWidth:1440,captureWidths:[1440,390],reviewedRevision:incident.revision,
   revisionAfterNote:update.revision,revisionAfterConfirmation:after.incidents.find(row=>row.id===incident.id).revision,
   status:refused.status(),visibleConflict,childrenCreated:0,retainedAlertLinks:incident.alerts.length,
   noteActor:editor.name,refusalActor:reviewer.name,refusalKind:audit.kind,refusalRows:refusals.length,
   paging:pagingBefore.paging,workerOutboundRequests:0,browserOutboundRequests:outbound.length,
  },null,2)+'\n');
  console.log('PROBE OC-050 acceptance 2 stale split: reviewed one of two alert groups; a separate responder note advanced the source; the frozen confirmation returned 409 with a visible conflict and no child or success. Both links and source and generation custody remained intact, with one attributed refusal, unchanged paging and zero outbound requests.');
 } finally {
  context.off('request',recordExternal);
  await otherSession.close();
 }
}

// Read the emitted public guidance against the installed release observations.
async function limitationsBrowser(page,context){
 const origin=new URL(page.url()).origin;
 const response=await page.goto(origin+'/docs/limits');assert.equal(response.status(),200);
 await page.setViewportSize({width:1440,height:1000});
 const article=page.locator('.docs-article[data-doc="limits"]');await article.waitFor();
 const text=await article.innerText();
 const emergency=article.getByRole('heading',{name:/US emergency, call 911 directly/i});
 assert.equal(await emergency.isVisible(),true,'US emergency guidance is visible without opening a disclosure');
 assert.match(text,/not a 911 dispatch service/i);assert.match(text,/Do not .*wait for an Oncall/i);
 const reportResponse=await context.request.get('/api/readiness');assert.equal(reportResponse.status(),200);
 const report=await reportResponse.json(),row=id=>report.matrix.find(item=>item.id===id);
 assert.equal(report.pagerCoverage.paging,'off');assert.equal(row('paging').state,'off');
 assert.equal(row('standby').state,'not-built');assert.equal(row('reference-load').state,'unproven-live');assert.equal(row('reference-load').evidence.kind,'none');
 assert.match(text,/Paging is OFF/i);assert.match(text,/standby is not built/i);assert.match(text,/OC-064[^.]*unmeasured/i);
 assert.match(text,/no measured availability commitment/i);assert.match(text,/healthy[^.]*does not prove/i);
 assert.match(text,/no HIPAA compliance or regulated-data suitability claim/i);assert.match(text,/agreements and validated controls have not been established/i);
 assert.match(text,/Do not put protected health information/i);assert.match(text,/Use redacted incident descriptions/i);
 const contract=await readFile('CONTRACT.md','utf8');
 for(const id of ['R-1','R-2','R-5','R-6','R-8']){
  const cells=contract.split('\n').find(line=>line.startsWith('| '+id+' |')).split('|').map(cell=>cell.trim());
  const mention=text.slice(text.indexOf(id),text.indexOf(id)+240);
  if(cells[4]==='passed')assert.ok(mention.includes(cells[5]),id+' guidance preserves the dated prior field observation');
  else {assert.equal(cells[4],'not run');assert.match(text.slice(text.indexOf('R-5')),/not run/i);}
 }
 assert.match(text,/dated prior observations, not a current deployment/i);assert.match(text,/not[^.]*outbound paging proof/i);
 const checklist=article.getByRole('link',{name:'US installation and dependency checklist',exact:true});await checklist.click();
 await page.locator('.docs-article[data-doc="readiness"]').getByRole('heading',{name:'US installation and dependency checklist',exact:true}).waitFor();
 await page.goto(origin+'/docs/install');await page.locator('.docs-article[data-doc="install"]').getByRole('link',{name:'US installation and dependency checklist',exact:true}).click();
 await page.locator('.docs-article[data-doc="readiness"]').getByRole('heading',{name:'US installation and dependency checklist',exact:true}).waitFor();
 await page.goto(origin+'/docs/limits');await article.waitFor();
 const readiness=article.getByRole('link',{name:'Readiness',exact:true});await readiness.click();
 await page.locator('.docs-article[data-doc="readiness"]').waitFor();
 await page.goto(origin+'/docs/limits');await article.waitFor();
 assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'limitations fit the desktop viewport');
 const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
 assert.deepEqual(axe.violations,[],'limitations have no WCAG axe violations');
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(directory,{recursive:true});
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`${directory}/oc044-limits-${width}.png`,fullPage:true});}
 await page.setViewportSize({width:1440,height:1000});
 console.log('PROBE OC-044 acceptance 2: GET /docs/limits -> direct US emergency guidance; paging OFF, standby not built, unmeasured load, no availability or regulated-data claim; dated field evidence distinct from not-run rows; Readiness link works; desktop assertions and 1440/390 visual proof passed');
}

async function changeAndSigningBrowser(page,context){
 const origin=new URL(page.url()).origin;
 const request=async(path,data)=>{const response=await context.request.fetch(path,{method:data===undefined?'GET':'POST',headers:{origin:new URL(page.url()).origin},...(data===undefined?{}:{data})});const value=await response.json();assert.ok(response.ok(),JSON.stringify(value));return value;};
 const importDoor=ownerDoor({request:async(path,input,_cookie,extraHeaders={})=>{const response=await context.request.fetch(path,{method:input===undefined?'GET':'POST',headers:{origin:new URL(page.url()).origin,...extraHeaders},...(input===undefined?{}:{data:input})});return {status:response.status(),value:await response.json()}}});
 const docsResponse=await context.request.get('/docs'),docSlugs=[...new Set([...(await docsResponse.text()).matchAll(/href="\/docs\/([a-z0-9-]+)"/g)].map(match=>match[1]))];
 assert.ok(docSlugs.length>0,'the documentation catalog exposes its pages');
 const {member}=await request('/api/session'),token=()=>randomBytes(32).toString('hex'),signingSecret=token(),keys={argocd:token(),terraform:token()},now=new Date().toISOString();
 for(const [id,name] of [['synthetic-oncall-1','Template payments'],['synthetic-oncall-2','Template gateway']])await request('/api/command',{type:'service',id,name,environment:'production',owner:member.id,runbook:[],pager:''});
 await request('/api/command',{type:'service-dependencies',service:'synthetic-oncall-1',dependencies:['synthetic-oncall-2'],workspaceRevision:(await request('/api/state')).revision});
 for(const provider of ['argocd','terraform'])await request('/api/changes/sources',{id:'synthetic-oncall-'+provider,name:provider+' template',provider,service:provider==='argocd'?'synthetic-oncall-2':'synthetic-oncall-1',repository:'',mode:'provider',revision:0,key:keys[provider]});
 const argo={eventId:'synthetic-oncall-1',application:'gateway',revision:'synthetic-oncall-2',status:'Synced',summary:'Argo CD gateway sync',timestamp:now,author:'synthetic-oncall-1',links:['https://argo.example.test/applications/gateway']},terraform={run_id:'run-synthetic-oncall-1',run_url:'https://app.terraform.io/app/example/workspaces/payments/runs/run-synthetic-oncall-1',run_created_at:now,run_created_by:'synthetic-oncall-2',workspace_name:'payments',organization_name:'example',notifications:[{trigger:'run:completed',run_status:'applied',run_updated_at:now}]};
 for(const [provider,body] of [['argocd',argo],['terraform',terraform]]){
  const raw=JSON.stringify(body),timestamp=String(Math.floor(Date.now()/1000));
  const headers=provider==='argocd'?{'x-oncall-timestamp':timestamp,'x-oncall-signature':createHmac('sha256',keys[provider]).update(timestamp+'.'+raw).digest('hex')}:{'x-tfe-notification-signature':createHmac('sha512',keys[provider]).update(raw).digest('hex')};
  assert.equal((await context.request.post('/api/changes/ingress/synthetic-oncall-'+provider,{headers:{...headers,'content-type':'application/json'},data:raw})).status(),201);
 }
 await request('/api/intake/sources',{id:'synthetic-oncall-grafana',name:'Synthetic Grafana',provider:'grafana',service:'synthetic-oncall-1',key:token(),revision:0});
 await request('/api/monitoring/synthetic-oncall-grafana/signing',{revision:1,secret:signingSecret});
 const check=async(label,width,mask=[])=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' fits viewport');assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[],label+' has no WCAG axe violations');
  await page.screenshot({path:`evidence/browser/${label}-${width}.png`,fullPage:true,mask});await page.screenshot({path:`evidence/browser/${label}-focus-${width}.png`,mask});
 };
 for(const width of [1440]){
  await page.setViewportSize({width,height:1000});await page.reload();await openWorkspaceSection(page,'services');
  await page.goto(origin+'/settings/services/synthetic-oncall-1');const service=page.locator('.service-page');await service.locator('.recent-changes > summary').click();
  await service.getByText('Argo CD gateway sync',{exact:true}).waitFor();await service.getByText('payments: applied',{exact:true}).waitFor();await service.getByText('Terraform Cloud',{exact:true}).waitFor();
  assert.ok(await service.getByText('Dependency · Template gateway',{exact:true}).count());await service.scrollIntoViewIfNeeded();await check('oc065-changes',width);
  await page.goto(origin+'/settings/integrations');
  await page.getByText(/of 1,000 retained changes/).scrollIntoViewIfNeeded();await check('oc065-retention',width);
  const erasureKey=token(),erasureSource='synthetic-oncall-40-'+width;
  await request('/api/changes/sources',{id:erasureSource,name:'Synthetic erasure '+width,provider:'native',service:'synthetic-oncall-1',repository:'',mode:'bearer',revision:0,key:erasureKey});
  const changeResponse=await context.request.post('/api/changes/ingress/'+erasureSource,{headers:{authorization:'Bearer '+erasureKey},data:{eventId:erasureSource,summary:'Synthetic erasable change '+width,author:'synthetic-oncall-40',timestamp:new Date().toISOString()}});assert.equal(changeResponse.status(),201);
  const erasureChange=await changeResponse.json();await page.reload();
  await page.goto(origin+'/settings/archive');const settings=page.locator('.erase-data');await settings.locator(':scope > summary').click();
  const erasureCategory=settings.getByLabel('Erasure category',{exact:true});
  const changeEventLabel=await erasureCategory.locator('option[value="change-event"]').textContent();
  const changeIntegrationLabel=await erasureCategory.locator('option[value="change"]').textContent();
  await settings.getByLabel('Retained change',{exact:true}).selectOption(erasureChange.id);
  assert.equal(await settings.getByRole('button',{name:'Erase retained change',exact:true}).isEnabled(),false);
  const erasedName=await settings.locator('select').nth(1).evaluate(select=>select.selectedOptions[0].label);
  await settings.getByLabel('Erasure confirmation',{exact:true}).fill('erase '+erasedName);
  await settings.getByLabel('Erasure confirmation',{exact:true}).scrollIntoViewIfNeeded();await check('oc040-erasure-review',width);
  const erasureResponse=page.waitForResponse(r=>r.url().endsWith('/api/changes/'+erasureChange.id+'/erase'));
  await settings.getByRole('button',{name:'Erase retained change',exact:true}).click();assert.equal((await erasureResponse).status(),200);
  await settings.getByText(erasedName+' erased: 1 change. Standby not reconciled.',{exact:true}).waitFor();
  const changeReceipt=await (await erasureResponse).json();
  assert.equal(changeReceipt.stores.oc_changes.deleted,1);assert.equal(changeReceipt.stores.oc_changes.updated,0);
  assert.ok(!(await request('/api/state')).changes.some(row=>row.id===erasureChange.id));
  assert.ok((await request('/api/integrations/change/'+erasureSource+'/reveal',{})).key===erasureKey,'erasing an event retains its source credential');
  await settings.getByRole('status').scrollIntoViewIfNeeded();await check('oc040-erasure-receipt',width);
  const erasedIncident=await request('/api/command',{type:'declare',service:'synthetic-oncall-1',title:'Synthetic erasable incident '+width,summary:'Synthetic erasable impact',severity:'warning'});
  await focusWorkspace(page);
  await settings.getByLabel('Erasure category',{exact:true}).selectOption('incident');
  await settings.getByLabel('Erasure subject',{exact:true}).selectOption(erasedIncident.id);
  assert.equal(await settings.getByRole('button',{name:'Erase selected subject',exact:true}).isEnabled(),false);
  await settings.getByLabel('Erasure confirmation',{exact:true}).fill('erase '+await settings.locator('select').nth(1).evaluate(select=>select.selectedOptions[0].label));
  await settings.getByLabel('Erasure confirmation',{exact:true}).scrollIntoViewIfNeeded();await check('oc040-incident-review',width);
  const incidentEraseResponse=page.waitForResponse(r=>r.url().endsWith('/api/erasure/incident/'+erasedIncident.id));
  await settings.getByRole('button',{name:'Erase selected subject',exact:true}).click();assert.equal((await incidentEraseResponse).status(),200);
  const incidentReceipt=await (await incidentEraseResponse).json();
  assert.equal(incidentReceipt.stores.oc_incidents.deleted,1);assert.equal(incidentReceipt.stores.oc_incidents.updated,0);
  await settings.getByRole('status').scrollIntoViewIfNeeded();await check('oc040-incident-receipt',width);
  assert.ok(!(await request('/api/state')).incidents.some(i=>i.id===erasedIncident.id));
  const erasedIntegration='synthetic-oncall-40-integration-'+width;
  await request('/api/intake/sources',{id:erasedIntegration,name:'Synthetic erasable integration '+width,provider:'alertmanager',service:'synthetic-oncall-1',key:token(),revision:0});
  await focusWorkspace(page);
  await settings.getByLabel('Erasure category',{exact:true}).selectOption('intake');
  await settings.getByLabel('Erasure subject',{exact:true}).selectOption(erasedIntegration);
  await settings.getByLabel('Erasure confirmation',{exact:true}).fill('erase '+await settings.locator('select').nth(1).evaluate(select=>select.selectedOptions[0].label));
  await settings.getByLabel('Erasure confirmation',{exact:true}).scrollIntoViewIfNeeded();await check('oc040-integration-review',width);
  const integrationEraseResponse=page.waitForResponse(r=>r.url().endsWith('/api/erasure/intake/'+erasedIntegration));
  await settings.getByRole('button',{name:'Erase selected subject',exact:true}).click();assert.equal((await integrationEraseResponse).status(),200);
  const integrationReceipt=await (await integrationEraseResponse).json();
  assert.equal(integrationReceipt.stores.oc_intake_credentials.deleted,1);assert.equal(integrationReceipt.stores.oc_intake_credentials.updated,0);
  await settings.getByRole('status').scrollIntoViewIfNeeded();await check('oc040-integration-receipt',width);
  assert.ok(!(await request('/api/state')).intakeSources.some(i=>i.id===erasedIntegration));
  const erasedEmail='synthetic-oncall-440-'+width;
  await request('/api/email/addresses',{id:erasedEmail,name:'Synthetic erasable email '+width,service:'synthetic-oncall-1',owner:(await request('/api/session')).member.id,localPart:'synthetic-oncall-'+randomBytes(20).toString('hex'),mode:'subject',fallback:'subject',rules:[]},201);
  await focusWorkspace(page);
  await settings.getByLabel('Erasure category',{exact:true}).selectOption('email');
  await settings.getByLabel('Erasure subject',{exact:true}).selectOption(erasedEmail);
  await settings.getByLabel('Erasure confirmation',{exact:true}).fill('erase '+await settings.locator('select').nth(1).evaluate(select=>select.selectedOptions[0].label));
  await settings.getByLabel('Erasure confirmation',{exact:true}).scrollIntoViewIfNeeded();await check('oc040-email-review',width);
  const emailEraseResponse=page.waitForResponse(r=>r.url().endsWith('/api/erasure/email/'+erasedEmail));
  await settings.getByRole('button',{name:'Erase selected subject',exact:true}).click();assert.equal((await emailEraseResponse).status(),200);
  assert.equal((await (await emailEraseResponse).json()).stores.oc_email_credentials.deleted,1);assert.equal((await (await emailEraseResponse).json()).stores.oc_email_credentials.updated,0);
  await settings.getByRole('status').scrollIntoViewIfNeeded();await check('oc040-email-receipt',width);
  assert.ok(!((await request('/api/state')).emailAddresses??[]).some(row=>row.id===erasedEmail));
  const importedId='synthetic-oncall-410-'+width;
  const importedPlan=await importDoor.preview('pagerduty',JSON.stringify({integrations:[{id:importedId,type:'events_api_v2_inbound_integration'}]}));assert.equal(importedPlan.status,200);assert.equal((await importDoor.apply('pagerduty',importedPlan.value)).status,200);
  const importedRoot=(await request('/api/move-in/objects')).find(row=>row.targetKind==='integration'&&row.targetId==='pagerduty:'+importedId);
  await request('/api/intake/incumbent',{importedId:importedRoot.targetId,importedRevision:importedRoot.revision,id:importedId,service:'synthetic-oncall-1',name:'Synthetic imported erasure '+width,revision:0,key:randomBytes(16).toString('hex')});
  await focusWorkspace(page);
  await settings.getByLabel('Erasure category',{exact:true}).selectOption('intake');
  await settings.getByLabel('Erasure subject',{exact:true}).selectOption(importedId);await settings.getByLabel('Erasure confirmation',{exact:true}).fill('erase '+await settings.locator('select').nth(1).evaluate(select=>select.selectedOptions[0].label));
  await settings.getByLabel('Erasure confirmation',{exact:true}).scrollIntoViewIfNeeded();await check('oc040-imported-integration-review',width);
  const importedEraseResponse=page.waitForResponse(r=>r.url().endsWith('/api/erasure/intake/'+importedId));
  await settings.getByRole('button',{name:'Erase selected subject',exact:true}).click();const importedResult=await importedEraseResponse;assert.equal(importedResult.status(),200);assert.ok((await importedResult.json()).importCustody.stores.some(row=>row.rows>0));
  await settings.getByText('Imported records cleared locally.',{exact:true}).waitFor();await settings.getByRole('status').scrollIntoViewIfNeeded();await check('oc040-imported-integration-receipt',width);
  const memberName='synthetic-oncall-413-'+width+'@example.test';
  const erasedMember=await request('/api/members',{name:memberName,password:'synthetic-oncall-413-password',role:'admin'},201);
  const personalContext=await context.browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}});
  try {
   const login=await personalContext.request.post('/api/login',{headers:{origin},data:{name:memberName,password:'synthetic-oncall-413-password'}});assert.equal(login.status(),200);
   const clientResponse=await personalContext.request.post('/api/automation/clients',{headers:{origin},data:{name:'Synthetic personal response access',key:token(),services:['synthetic-oncall-1'],permissions:['incidents:read']}});assert.equal(clientResponse.status(),201);const client=await clientResponse.json();
   const endpointResponse=await personalContext.request.post('/api/automation/endpoints',{headers:{origin},data:{name:'Synthetic personal recipient',client:client.id,services:['synthetic-oncall-1'],url:'https://8.8.8.8/synthetic-oncall-413',key:token(),approve:true}});assert.equal(endpointResponse.status(),201);
  } finally {await personalContext.close();}
  const memberBusinessResponse=await request('/api/status',{action:'create',name:'Synthetic erased membership '+width,owningTeam:'Synthetic team',supporting:['synthetic-oncall-1'],audience:[erasedMember.id],communicationsOwner:member.id,highUrgencyImpact:false});
  const memberBusiness=memberBusinessResponse.services.find(row=>row.name==='Synthetic erased membership '+width);
  await request('/api/status',{action:'subscribe',id:memberBusiness.id,revision:memberBusiness.revision,member:erasedMember.id,channel:'email',active:true});
  const memberScheduleId='synthetic-oncall-413-'+width;await request('/api/paging/schedules',{id:memberScheduleId,name:'Synthetic erased contact slots',service:'synthetic-oncall-1',revision:0,timezone:'UTC',validFrom:'2026-01-01T00:00:00Z',validUntil:null,primary:{anchorLocal:'2026-01-01T09:00',periodDays:1,members:[erasedMember.id],ambiguity:'earlier'},backup:{anchorLocal:'2026-01-01T09:00',periodDays:1,members:[],ambiguity:'earlier'},overrides:[]});
  const memberPlan=await importDoor.preview('pagerduty',JSON.stringify({users:[{id:'synthetic-oncall-413-'+width,name:'Synthetic erasable contact',email:memberName}]}));assert.equal(memberPlan.status,200);assert.equal((await importDoor.apply('pagerduty',memberPlan.value)).status,200);
  await focusWorkspace(page);
  await settings.getByLabel('Erasure category',{exact:true}).selectOption('member');await settings.getByLabel('Erasure subject',{exact:true}).selectOption(erasedMember.id);
  await settings.getByLabel('Imported identity Synthetic erasable contact',{exact:true}).check();await settings.getByLabel('I reviewed the imported identities for this member.',{exact:true}).check();
  await settings.getByLabel('Erasure confirmation',{exact:true}).fill('erase '+await settings.locator('select').nth(1).evaluate(select=>select.selectedOptions[0].label));await settings.getByLabel('Erasure confirmation',{exact:true}).scrollIntoViewIfNeeded();await check('oc040-member-review',width);
  const memberResponse=page.waitForResponse(r=>r.url().endsWith('/api/erasure/member/'+erasedMember.id));await settings.getByRole('button',{name:'Erase selected subject',exact:true}).click();const memberReply=await memberResponse;assert.equal(memberReply.status(),200,await memberReply.text());
  await settings.getByText('Imported records cleared locally.',{exact:true}).waitFor();await settings.getByRole('status').scrollIntoViewIfNeeded();await settings.getByText(/Approved response recipient .*Provider deletion requires the owner’s consent/).waitFor();await check('oc040-member-receipt',width);
  assert.equal((await request('/api/state')).members.find(m=>m.id===erasedMember.id).name,'Erased member');
  const erasedBusiness=(await request('/api/state')).businessServices.find(row=>row.id===memberBusiness.id);
  assert.ok(!erasedBusiness.audience.includes(erasedMember.id));assert.ok(!erasedBusiness.subscriptions.some(row=>row.member===erasedMember.id));
  const memberReceipt=await memberReply.json();
  assert.ok(memberReceipt.stores.oc_business_services.updated>0);
  assert.equal(memberReceipt.stores.credentials.deleted,1);

  await page.goto(new URL('/on-call/'+encodeURIComponent(memberScheduleId),page.url()).href);
  await page.locator('.scheduling-now-next').getByText('Now: Nobody on call',{exact:true}).first().waitFor();await page.locator('.scheduling-now-next').scrollIntoViewIfNeeded();await check('oc040-member-schedule-gap',width);
  await openWorkspaceSection(page,'reviews');
  const reportResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/reports/response'&&r.request().method()==='GET');
  await page.getByText('Response numbers',{exact:true}).click();
  const reportReply=await reportResponse;assert.equal(reportReply.status(),200);
  const erasedCases=(await reportReply.json()).incidents.filter(row=>row.state==='erased');
  assert.ok(erasedCases.length>0,'the response report retains erased cases');
  for(const row of erasedCases){assert.equal(row.incidentRevision,null);assert.equal(row.href,'');}
  const responseReport=page.locator('.response-report');
  await responseReport.getByText(/Incidents in this period/).click();
  const erasedRecords=responseReport.locator('article.review-record').filter({has:page.locator('.review-meta').filter({hasText:'Retained erased case; durations unknown'})});
  await expect(erasedRecords).toHaveCount(erasedCases.length);
  await erasedRecords.first().getByRole('heading',{level:3}).waitFor();
  await responseReport.getByText(/Retained erased case; durations unknown/).first().waitFor();
  assert.equal(await erasedRecords.getByRole('link').count(),0,'erased cases have no personal incident drilldown');
  await erasedRecords.first().getByRole('heading',{level:3}).scrollIntoViewIfNeeded();await check('oc040-erased-response-report',width);
  await page.goto(origin+'/settings/archive');await settings.locator(':scope > summary').click();await settings.getByLabel('Erasure category',{exact:true}).waitFor();
  await settings.getByLabel('Erasure category',{exact:true}).selectOption('change-event');
  // Publish grouping through the existing service settings, then inspect its public admissions.
  await page.reload();await openWorkspaceSection(page,'services');
  await page.goto(origin+'/settings/services/synthetic-oncall-1');const groupSettings=page.locator('.service-grouping');
  await groupSettings.locator(':scope > summary').click();await groupSettings.getByLabel('Enable grouping',{exact:true}).check();await groupSettings.getByLabel('Match field',{exact:true}).fill('key');await groupSettings.getByLabel('Grouping window in seconds',{exact:true}).fill('60');await groupSettings.getByLabel('Flapping trigger generations',{exact:true}).fill('0');await groupSettings.getByLabel('Grouping coordination owner',{exact:true}).selectOption(member.id);await groupSettings.getByRole('button',{name:/^Publish version/}).click();await groupSettings.getByLabel('Reason',{exact:true}).fill('Synthetic shared failure grouping');
  const groupPublished=page.waitForResponse(r=>r.url().endsWith('/api/command')&&r.request().postDataJSON()?.correlation?.field==='key');await groupSettings.getByRole('button',{name:/^Publish version/}).click();const groupingReply=await groupPublished;assert.equal(groupingReply.status(),200);const publishedGrouping=await groupingReply.json();await expect.poll(async()=>(await request('/api/state')).policies.find(p=>p.id===publishedGrouping.id).version).toBe(publishedGrouping.version);await groupSettings.scrollIntoViewIfNeeded();await check('oc043-grouping-settings',width);
  const groupSources=['synthetic-oncall-438-a-'+width,'synthetic-oncall-438-b-'+width],groupKeys=[token(),token()],groupStart=Date.now();
  for(let n=0;n<2;n++)await request('/api/routing/keys',{id:groupSources[n],name:'Synthetic correlation '+n+' '+width,provider:'native',scope:['synthetic-oncall-1'],owner:member.id,key:groupKeys[n],revision:0,rules:[],catchAll:'synthetic-oncall-1'});
  const groupSignal=(n,eventId,generation,intent,key,offset,title)=>context.request.post('/api/ingress/intake:'+groupSources[n],{headers:{authorization:'Bearer '+groupKeys[n]},data:{source:'intake:'+groupSources[n],eventId,service:'synthetic-oncall-1',environment:'production',key,generation,intent,severity:'critical',title,observedAt:new Date(groupStart+offset).toISOString(),evidence:''}});
  const rootResponse=await groupSignal(0,'synthetic-oncall-438-a','synthetic-oncall-438-a','trigger','synthetic-oncall-438-'+width,0,'Synthetic correlation original '+width);assert.equal(rootResponse.status(),201);const rootReply=await rootResponse.json();
  const joinedResponse=await groupSignal(1,'synthetic-oncall-438-b','synthetic-oncall-438-b','trigger','synthetic-oncall-438-'+width,1000,'Synthetic correlation joined '+width);assert.equal(joinedResponse.status(),201);const joinedReply=await joinedResponse.json();
  const groupingState=await request('/api/state'),rootEvent=groupingState.events.find(e=>e.id===rootReply.id),joinedEvent=groupingState.events.find(e=>e.id===joinedReply.id);assert.equal(joinedEvent.decision.correlation.originalEvent,rootEvent.id);
  await page.reload();await openWorkspaceSection(page,'alerts');await page.locator('.alert-row').filter({hasText:'Synthetic correlation joined '+width}).click();const joinedCard=page.getByRole('article').filter({has:page.getByRole('heading',{name:'Synthetic correlation joined '+width,exact:true})});await joinedCard.getByText('Event context',{exact:true}).click();await joinedCard.getByText(/Joined original event/).waitFor();await joinedCard.scrollIntoViewIfNeeded();await check('oc043-correlated-signal',width);
  await page.goto(origin+'/settings/services/synthetic-oncall-1');await groupSettings.locator(':scope > summary').click();await groupSettings.getByLabel('Flapping trigger generations',{exact:true}).fill('2');await groupSettings.getByRole('button',{name:/^Publish version/}).click();await groupSettings.getByLabel('Reason',{exact:true}).fill('Hold repeating generations for review');const flapPublished=page.waitForResponse(r=>r.url().endsWith('/api/command')&&r.request().postDataJSON()?.correlation?.flappingCount===2);await groupSettings.getByRole('button',{name:/^Publish version/}).click();assert.equal((await flapPublished).status(),200);
  const flapTitle='Synthetic flapping browser '+width,flapIdentity='synthetic-oncall-439-'+width;
  for(const [eventId,generation,intent,offset] of [['synthetic-oncall-439-a','synthetic-oncall-439-a','trigger',2000],['synthetic-oncall-439-r','synthetic-oncall-439-a','recover',3000],['synthetic-oncall-439-b','synthetic-oncall-439-b','trigger',4000]]){const response=await groupSignal(1,eventId,generation,intent,flapIdentity,offset,flapTitle);assert.equal(response.status(),201);}
  await page.reload();await openWorkspaceSection(page,'alerts');const activeFlap=(await request('/api/state')).alerts.find(a=>a.state==='active'&&a.key===flapIdentity);await page.locator('.alert-row[href="/alerts/'+activeFlap.id+'"]').click();const heldCard=page.getByRole('article',{name:'Alert details',exact:true});await heldCard.getByRole('heading',{name:flapTitle,exact:true}).waitFor();await heldCard.getByText('Event context',{exact:true}).click();assert.equal(await heldCard.count(),1);await heldCard.getByText(/1 held active generation/).waitFor();await heldCard.getByText('Retained generations and evidence',{exact:true}).click();await heldCard.scrollIntoViewIfNeeded();await check('oc043-flapping-held',width);
  await openWorkspaceSection(page,'services');
  await openWorkspaceSection(page,'routing');await selectRoutedSource(page,groupSources[1]);await page.getByRole('button',{name:'Preview routing changes',exact:true}).click();
  const groupedPreview=page.getByRole('region',{name:'Routing preview',exact:true});await groupedPreview.getByText('4 retained events compared. No records changed.',{exact:true}).waitFor();await groupedPreview.getByText(/Joined original event/).first().waitFor();await groupedPreview.getByText(/Historical urgency: high/).first().waitFor();await groupedPreview.getByText(/Proposed urgency: high/).first().waitFor();await groupedPreview.scrollIntoViewIfNeeded();await check('oc043-grouping-routing-preview',width);
  await openHistoryComparison(page);await page.getByLabel('Event JSON',{exact:true}).fill(JSON.stringify([rootEvent,joinedEvent]));await page.getByRole('button',{name:'Compare pasted events',exact:true}).click();const serviceReplay=page.getByRole('region',{name:'Replay comparison',exact:true});await serviceReplay.getByText(/Joined original event/).first().waitFor();await serviceReplay.getByText(/Historical urgency:/).first().waitFor();await serviceReplay.getByText(/Proposed urgency:/).first().waitFor();await serviceReplay.scrollIntoViewIfNeeded();await check('oc043-grouping-service-replay',width);await page.getByRole('button',{name:'Close comparison',exact:true}).click();
  await openWorkspaceSection(page,'services');
  // OC-043's existing routing screen exposes both stages before publication.
  const orchestrationId='synthetic-oncall-43-'+width,orchestrationKey=token(),policyBefore=(await request('/api/state')).policies.find(p=>p.service==='synthetic-oncall-1'&&p.severity==='warning');
  const window={start:new Date(Date.now()-60000).toISOString(),end:new Date(Date.now()+3600000).toISOString()};
  const policy=await request('/api/command',{type:'policy',service:'synthetic-oncall-1',severity:'warning',action:'suppress',owner:member.id,reason:'Synthetic planned maintenance',baseVersion:policyBefore?.version??0,suppressionWindow:window});
  await request('/api/routing/keys',{id:orchestrationId,name:'Synthetic maintenance '+width,provider:'native',scope:['synthetic-oncall-1'],owner:member.id,key:orchestrationKey,revision:0,rules:[],catchAll:'synthetic-oncall-1'});
  const observation={source:'intake:'+orchestrationId,eventId:orchestrationId,service:'synthetic-oncall-1',environment:'production',key:orchestrationId,generation:orchestrationId,intent:'trigger',severity:'warning',title:'Synthetic maintenance signal '+width,observedAt:new Date().toISOString(),evidence:''};
  const orchestrated=await context.request.post('/api/ingress/intake:'+orchestrationId,{headers:{authorization:'Bearer '+orchestrationKey},data:observation});assert.equal(orchestrated.status(),201);
  await page.reload();await openWorkspaceSection(page,'alerts');
  await page.locator('.alert-row').filter({hasText:observation.title}).click();
  const suppressedCard=page.getByRole('article',{name:'Alert details',exact:true});await suppressedCard.getByText('Event context',{exact:true}).click();await suppressedCard.getByText('Suppressed · Owner: '+member.name,{exact:false}).waitFor();await suppressedCard.scrollIntoViewIfNeeded();await check('oc043-owned-suppressed-alert',width);
  await openWorkspaceSection(page,'routing');await selectRoutedSource(page,orchestrationId);
  const maintenancePreview=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/preview')&&r.request().method()==='POST');await page.getByRole('button',{name:'Preview routing changes',exact:true}).click();
  const comparison=page.getByRole('region',{name:'Routing preview',exact:true});await comparison.getByText('1 retained events compared. No records changed.',{exact:true}).waitFor();
  await comparison.getByRole('heading',{name:observation.title,exact:true,level:4}).waitFor();
  await comparison.getByText('Proposed: routing v1 · service rule v'+policy.version+' · suppress · owner '+member.name+'.',{exact:true}).waitFor();
  const compared=(await (await maintenancePreview).json()).decisions[0];assert.equal(compared.historical.version,1);assert.equal(compared.proposed.version,1);assert.equal(compared.proposed.serviceDecision.version,policy.version);assert.equal(compared.proposed.serviceDecision.owner,member.id);assert.match(compared.proposed.serviceDecision.reason,/Maintenance active/);assert.ok(compared.proposed.serviceDecision.reason.includes(window.end));
  await comparison.scrollIntoViewIfNeeded();await check('oc043-maintenance-preview',width);
  const expired={start:'2020-01-01T00:00:00.000Z',end:'2020-01-02T00:00:00.000Z'};
  await request('/api/command',{type:'policy',service:'synthetic-oncall-1',severity:'warning',action:'suppress',owner:member.id,reason:'Synthetic completed maintenance',baseVersion:policy.version,suppressionWindow:expired});
  await page.reload();await selectRoutedSource(page,orchestrationId);const expiredPreview=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/preview')&&r.request().method()==='POST');await page.getByRole('button',{name:'Preview routing changes',exact:true}).click();
  await comparison.getByText('Proposed: routing v1 · service rule v'+(policy.version+1)+' · route · owner '+member.name+'.',{exact:true}).waitFor();
  const expiry=(await (await expiredPreview).json()).decisions[0];assert.equal(expiry.historical.serviceDecision.action,'suppress');assert.equal(expiry.proposed.serviceDecision.action,'route');assert.match(expiry.proposed.serviceDecision.reason,/Maintenance expired/);
  await comparison.scrollIntoViewIfNeeded();await check('oc043-maintenance-expired-preview',width);
  await page.goto(origin+'/settings/integrations/'+encodeURIComponent('intake:synthetic-oncall-grafana'));const panel=page.getByLabel('Grafana signature settings',{exact:true});await panel.locator('summary').click();await panel.getByText('Signature required with bearer authentication',{exact:true}).waitFor();
  await panel.getByRole('button',{name:'Disable signature check',exact:true}).click();await panel.getByRole('button',{name:'Disable check',exact:true}).click();await panel.getByText('Bearer authentication only',{exact:true}).waitFor();
  await panel.getByRole('button',{name:'Enable signature check',exact:true}).click();await panel.getByRole('button',{name:'Create signing key',exact:true}).click();assert.ok(await panel.getByLabel('Signing key',{exact:true}).inputValue());await panel.getByRole('button',{name:'Done',exact:true}).click();await panel.getByText('Signature required with bearer authentication',{exact:true}).waitFor();await page.reload();await panel.locator('summary').click();assert.equal(await panel.getByLabel('Signing key',{exact:true}).count(),0);await panel.scrollIntoViewIfNeeded();await check('oc030-signing',width);
  // Follow the served erasure guide, using the receipts just returned by the protected Worker.
  const captureErasureGuide=async(label,section)=>{
   const mask=[page.locator('.docs-article code').filter({hasText:/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i})];
   await section.scrollIntoViewIfNeeded();
   await check(label,width,mask);
   await page.setViewportSize({width:390,height:1000});
   await section.scrollIntoViewIfNeeded();
   await page.screenshot({path:`evidence/browser/${label}-390.png`,fullPage:true,mask});
   await page.setViewportSize({width,height:1000});
  };
  await page.goto(origin+'/docs/changes#erase-a-retained-change');
  const changeGuide=page.locator('.docs-article[data-doc="changes"]');
  const custodyLink=changeGuide.getByRole('link',{name:'Incident, member and integration erasure',exact:true});
  await custodyLink.waitFor();
  const changeText=await changeGuide.innerText();
  const changeStates=changeText.match(/local state:\s*(\w+)[^.]*standby:\s*([\w-]+)/i);
  assert.deepEqual(changeStates?.slice(1),[changeReceipt.state,changeReceipt.standby]);
  assert.match(changeText,/credentials (?:remain|in place)/i);
  const changeActions=await changeGuide.locator('strong').allTextContents();
  assert.ok(changeActions.includes(changeEventLabel)&&changeActions.includes(changeIntegrationLabel),'the guide points to both distinct Settings choices');
  await captureErasureGuide('oc040-043-docs-changes',changeGuide.locator('#erase-a-retained-change'));

  await custodyLink.click();
  assert.equal(page.url(),origin+'/docs/data#incident-member-and-integration-erasure');
  const dataGuide=page.locator('.docs-article[data-doc="data"]');
  const custodySection=dataGuide.locator('#incident-member-and-integration-erasure');
  await custodySection.waitFor();
  for(const [name,scope] of [
   ['Incident',/incident timeline.*notes/i],
   ['Integration',/signing custody.*incumbent credentials/i],
   [/^native contact.*member$/i,/password credentials.*sessions/i],
  ]){
   const heading=dataGuide.getByRole('heading',{name,exact:true});
   const [local,retention]=await heading.locator('xpath=following-sibling::p[position() <= 2]').allTextContents();
   assert.match(local,scope);
   assert.match(retention,/until explicit erasure/i);
  }
  const custodyReceipt=await dataGuide.locator('p').filter({hasText:/count-only receipt.*standby:/i}).innerText();
  const custodyStates=custodyReceipt.match(/local\s+(\w+)\s+and\s+standby:\s*([\w-]+)/i);
  for(const receipt of [incidentReceipt,memberReceipt,integrationReceipt]){
   assert.deepEqual(custodyStates?.slice(1),[receipt.state,receipt.standby]);
   assert.equal(receipt.state,'complete');assert.equal(receipt.standby,'not-reconciled');
  }
  assert.equal(memberReceipt.outstanding.length,1);
  assert.equal(memberReceipt.outstanding[0].state,'not-requested');
  const externalProcedure=await dataGuide.locator('p').filter({hasText:/ask the named recipient and provider/i}).innerText();
  assert.match(externalProcedure,/ask the named recipient and provider to delete.*record their response separately/i);
  assert.match(externalProcedure,/request deletion of offline exports and copied text from their holders/i);
  await captureErasureGuide('oc040-043-docs-data',custodySection);
  console.log('PROBE OC-040: followed Change erasure to Data custody; category retention and scope, local completion, unreconciled standby and separate external deletion agree with the protected receipts; both guides captured at 1440 and 390');

  for(const [slug,section] of [['routed-intake','event-time-correlation-and-flapping'],['urgency','']]){await page.goto(new URL(page.url()).origin+'/docs/'+slug+(section?'#'+section:''));await page.locator('.docs-article').waitFor();if(section)await page.locator('#'+section).scrollIntoViewIfNeeded();await check('oc040-043-docs-'+slug,width);}
  for(const slug of docSlugs.filter(slug=>!['changes','routed-intake','data','urgency'].includes(slug))){await page.goto(new URL(page.url()).origin+'/docs/'+slug);await page.locator('.docs-article').waitFor();if(slug==='limits')await limitationsBrowser(page,context);else await check('oc040-043-docs-'+slug,width);}
  await page.goto(new URL(page.url()).origin);
 }
 await senderSetupBrowser(page,context,origin,request,token);
 console.log('PASS OC-065/030 templates, dependency, retention and protected signing settings at 1440; overflow, axe and hydration');
}

// Execute the displayed recipe in a sender shell with only its documented tools.
// The bin contains no node, npx or package manager, even on hosts with system Node.
async function runSenderRecipe(sample,key,commands='sh send.sh',files={}) {
 const {tmpdir}=await import('node:os'),{spawn,execFileSync}=await import('node:child_process');
 const {mkdtemp,writeFile,symlink,rm}=await import('node:fs/promises'),{join}=await import('node:path');
 const dir=await mkdtemp(join(tmpdir(),'oncall-send-'));
 try {
  for(const name of ['sh','curl','openssl','date','od','tr','awk','cat'])await symlink(execFileSync('/usr/bin/which',[name],{encoding:'utf8'}).trim(),join(dir,name));
  await writeFile(join(dir,'send.sh'),sample);
  for(const [name,body] of Object.entries(files))await writeFile(join(dir,name),body);
  // Substitute only the private environment setting, as the sender does. Run the copied invocation unchanged.
  commands=commands.replace(/^export ONCALL_SOURCE_KEY=.*\n/,'');
  return await new Promise((resolve,reject)=>{
   const child=spawn('/bin/sh',['-eu','-c',commands],{cwd:dir,env:{...process.env,PATH:dir,ONCALL_SOURCE_KEY:key}});let out='';
   child.stdout.on('data',d=>out+=d);child.stderr.resume();child.on('error',reject);
   child.on('close',code=>code===0?resolve(out):reject(Error('Copied sender recipe failed with no Node on PATH: '+code)));
  });
 } finally {await rm(dir,{recursive:true,force:true});}
}

// A newcomer finishes sender setup from the page alone: the change-event recipe runs as written, and a refused
// Alertmanager batch is explained, counted and fixable on the integration page without leaving it.
async function senderSetupBrowser(page,context,origin,request,token){
 await context.grantPermissions(['clipboard-read','clipboard-write']);
 const proof=async(label)=>{
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:1000});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' fits '+width);
   const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[],label+' has no WCAG axe violations at '+width);
   await page.screenshot({path:`evidence/browser/${label}-${width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:1440,height:1000});
 };
 // Change events: the sample is a recipe, and the saved file runs with only the documented steps.
 const changeKey=token(),changeId='synthetic-oncall-recipe';
 await request('/api/changes/sources',{id:changeId,name:'Synthetic recipe source',provider:'native',service:'synthetic-oncall-1',repository:'',mode:'signed',revision:0,key:changeKey});
 await page.goto(origin+'/settings/integrations/'+encodeURIComponent('change:'+changeId));
 await page.getByText('Sample request',{exact:true}).click();
 const sample=await page.getByLabel('Sample request',{exact:true}).inputValue();assert.ok(!sample.includes(changeKey),'sample never embeds the secret');
 await page.getByRole('button',{name:'Copy sample request',exact:true}).click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),sample);
 await page.getByRole('button',{name:'Copy run commands',exact:true}).click();const commands=await page.evaluate(()=>navigator.clipboard.readText());
 const receipt=JSON.parse(await runSenderRecipe(sample,changeKey,commands));assert.ok(receipt.id,'the copied recipe sends one change with no Node on PATH');assert.equal(receipt.duplicate,false);assert.equal(receipt.service,'synthetic-oncall-1');
 assert.ok((await request('/api/state')).changes.some(change=>change.id===receipt.id),'the accepted change is retained');
 await page.reload();await page.getByText('Sample request',{exact:true}).click();await proof('sender-change-recipe');
 // Alertmanager: a 200-alert group exceeds the default event allowance, is counted, and is fixed from its own page.
 const key=token(),id='synthetic-oncall-batch',now=new Date().toISOString();
 await request('/api/intake/sources',{id,name:'Synthetic batch Alertmanager',provider:'alertmanager',service:'synthetic-oncall-1',key,revision:0});
 const batch={version:'4',receiver:'oncall',status:'firing',groupKey:'branches',groupLabels:{},commonLabels:{},commonAnnotations:{},alerts:Array.from({length:200},(_,i)=>({status:'firing',labels:{alertname:'BranchDown',branch:'branch-'+i,severity:'warning'},annotations:{summary:'Branch '+i+' unreachable'},startsAt:now,endsAt:'0001-01-01T00:00:00Z',fingerprint:'branch-'+i,generatorURL:''}))};
 const send=()=>context.request.post('/api/monitoring/'+id,{headers:{'content-type':'application/json',authorization:'Bearer '+key},data:JSON.stringify(batch)});
 const refused=await send();assert.equal(refused.status(),429);assert.equal((await refused.json()).rateLimit.code,'batch_exceeds_allowance');
 await page.goto(origin+'/settings/integrations/'+encodeURIComponent('intake:'+id));
 await page.getByText('Rejected requests (1)',{exact:true}).waitFor();
 const allowance=page.locator('#key-allowance');assert.equal(await allowance.getAttribute('open'),'','the allowance editor is open beside a refused request');
 await page.getByText('Rejected requests (1)',{exact:true}).click();
 const refusals=page.getByRole('list',{name:'Allowance refusals',exact:true});await refusals.getByRole('link',{name:'Raise this key’s allowance'}).waitFor();assert.match(await refusals.innerText(),/200 new events requested/);
 await proof('sender-alertmanager-refused');
 const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/intake/allowances'&&r.request().method()==='POST');
 const events=allowance.getByLabel('New events per minute',{exact:true});await events.fill('300');await events.blur();assert.equal((await saved).status(),200);
 assert.ok((await request('/api/state')).audit.some(a=>a.kind==='key-allowance'&&a.text.includes('intake:'+id)&&a.text.includes('300 new events')),'the edit is audited like the routed-key editor');
 const admitted=await send();assert.ok(admitted.ok(),'the same 200-alert group is admitted after the allowance is raised: '+admitted.status());
 await page.reload();await page.getByText('Rejected requests (1)',{exact:true}).waitFor();await proof('sender-alertmanager-raised');
}

// The screen, API and downloaded CSV observe one frozen, populated night cohort.
async function responseReportBrowser(browser) {
 const w=await localWorker({}, {clock:true});let context
 try {
  const scenario=await nightResponseScenario(w),origin=w.origin
  context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:1000},timezoneId:'America/New_York',extraHTTPHeaders:{connection:'close'}})
  await context.addCookies(scenario.headers.getSetCookie().map(line=>{const pair=line.split(';')[0],at=pair.indexOf('=');return {name:pair.slice(0,at),value:pair.slice(at+1),url:origin,httpOnly:true,sameSite:'Lax'}}))
  const page=await context.newPage();await page.clock.setFixedTime(new Date(scenario.observed))
  const errors=[];page.on('pageerror',error=>errors.push(error.message))
  await page.goto(origin+'/reviews');await page.getByText('Response numbers',{exact:true}).click()
  const panel=page.locator('.response-report');await panel.getByLabel('Period',{exact:true}).selectOption('custom')
  await panel.getByLabel('From date',{exact:true}).fill('2030-10-28')
  await panel.getByLabel('Until date (excluded)',{exact:true}).fill('2030-10-30')
  const response=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/reports/response'&&u.searchParams.get('service')===scenario.service&&u.searchParams.get('from')==='2030-10-28T04:00:00.000Z'&&u.searchParams.get('to')==='2030-10-30T04:00:00.000Z'})
  await panel.getByLabel('Service',{exact:true}).selectOption(scenario.service)
  const reply=await response;assert.equal(reply.status(),200);const snapshot=await reply.json()
  assertNightResponse(snapshot,scenario,{from:'2030-10-28T04:00:00.000Z',to:'2030-10-30T04:00:00.000Z',uncovered:23*3600})
  await expect(panel).toHaveAttribute('aria-busy','false')
  await expect(panel.locator('.review-snapshot strong')).toHaveText('5 incidents')
  const metric=label=>panel.locator('article.response-metric').filter({has:page.getByRole('heading',{name:label,exact:true,level:3})})
  const stat=async(card,label,value)=>expect(card.locator('dl > div').filter({has:page.locator('dt').filter({hasText:new RegExp('^'+label+'$')})}).locator('dd')).toHaveText(value)
  const elapsed=value=>value===null?'No samples':value<3600?new Intl.NumberFormat('en',{maximumFractionDigits:1}).format(value / 60)+' min':new Intl.NumberFormat('en',{maximumFractionDigits:1}).format(value / 3600)+' h'
  for(const [key,label] of [['mtta','Acknowledgement'],['mttr','Resolution'],['recovery','Human recovery attestation'],['sourceRecovery','Source-reported recovery']]) {
   const card=metric(label),aggregate=snapshot.aggregates[key]
   for(const [name,caption] of [['mean','Average'],['p50','p50'],['p90','p90'],['p95','p95']])await stat(card,caption,elapsed(aggregate[name]))
   await expect(card.locator(':scope > .review-meta')).toHaveText(`Total ${aggregate.total} · measured ${aggregate.measured} · censored ${aggregate.censored} · unknown ${aggregate.unknown}`)
  }
  await stat(metric('Acknowledgement'),'Average','38.3 min');await stat(metric('Acknowledgement'),'p50','15 min');await stat(metric('Acknowledgement'),'p95','1.6 h')
  await metric('Acknowledgement').getByText('Distribution',{exact:true}).click()
  assert.deepEqual(await metric('Acknowledgement').locator('.response-distribution strong').allTextContents(),['0','0','1','1','1','0','0'])
  const load=panel.locator('.coverage-load').filter({has:page.getByRole('heading',{name:'Load by scheduled coverage',exact:true})})
  await expect(load).toContainText('Synthetic New York night (America/New_York)')
  const person=name=>load.locator('article').filter({has:page.getByRole('heading',{name,exact:true,level:5})})
  await stat(person(scenario.night.name),'Primary','6 h');await stat(person(scenario.night.name),'Acknowledged','2');await stat(person(scenario.night.name),'Per 24 primary hours','8')
  await expect(person(scenario.night.name)).toContainText('Acknowledgement share 66.7% · primary-hour share 75% · load to coverage 0.89')
  await expect(person(scenario.night.name)).toContainText('Outside scheduled coverage 1')
  await stat(person(scenario.relief.name),'Primary','2 h');await stat(person(scenario.relief.name),'Acknowledged','1');await stat(person(scenario.relief.name),'Per 24 primary hours','12')
  await expect(person(scenario.relief.name)).toContainText('Acknowledgement share 33.3% · primary-hour share 25% · load to coverage 1.33')
  await stat(person(scenario.owner.name),'Backup','8 h')
  await stat(person('Synthetic night response'),'Primary covered','8 h');await stat(person('Synthetic night response'),'Primary uncovered','23 h')
  await stat(person('Synthetic night response'),'Incidents per 24 covered hours','15')
  await expect(load).toContainText('Synthetic New York night (America/New_York), revision 1')
  const noise=panel.locator('.alert-noise-stats')
  for(const [label,value] of [['Alerts triggered','1'],['Trigger events','2'],['Repeated alerts','1'],['Noisy keys','1']])await stat(noise.locator('..'),label,value)
  await panel.getByText('How these are counted',{exact:true}).click()
  await expect(panel).toContainText('Exact UTC bounds: Mon, 28 Oct 2030 04:00:00 GMT inclusive to Wed, 30 Oct 2030 04:00:00 GMT exclusive.')
  await expect(panel).toContainText(`Observed through ${snapshot.generatedAt} · workspace revision ${snapshot.revision} · scheduling revision ${snapshot.load.schedulingRevision}`)
  await expect(panel).toContainText('They are scheduled hours, not worked hours.')
  await panel.getByText('Incidents in this period (5)',{exact:true}).click()
  const late=panel.locator('.review-record').filter({has:page.getByRole('link',{name:scenario.late.title,exact:true})})
  await expect(late.locator('section').filter({has:page.getByRole('heading',{name:'Acknowledgement',exact:true,level:4})})).toContainText('1.6 h · measured')
  const frozen=new URLSearchParams({from:snapshot.cohort.from,to:snapshot.cohort.to,service:scenario.service,at:snapshot.generatedAt,revision:String(snapshot.revision),schedulingRevision:String(snapshot.load.schedulingRevision)})
  assert.deepEqual(await scenario.req('/api/reports/response?'+frozen),snapshot)
  const csv=await scenario.req('/api/reports/response.csv?'+frozen),table=responseCsvRows(csv),column=name=>table[0].indexOf(name)
  for(const row of snapshot.incidents) {
   const exported=table.find(r=>r[column('incidentId')]===row.id);assert.ok(exported)
   for(const key of ['mtta','mttr','recovery','sourceRecovery'])for(const field of ['status','seconds','sourceAt','sourceEntryId'])assert.equal(exported[column(key+'.'+field)],row[key][field]===null?'':String(row[key][field]))
   assert.equal(exported[column('cohortCount')],'5');assert.equal(exported[column('generatedAt')],snapshot.generatedAt)
  }
  for(const row of snapshot.load.responders) {
   const exported=table.find(r=>r[0]==='responder-load'&&r[column('loadSubjectId')]===row.member)
   for(const [csvField,field] of [['scheduledPrimarySeconds','primarySeconds'],['scheduledBackupSeconds','backupSeconds'],['loadAcknowledgements','acknowledgements'],['acknowledgementsOutsideCoverage','outsideCoverage'],['acknowledgementShare','acknowledgementShare'],['primaryHourShare','primaryShare'],['loadToCoverage','loadToCoverage']])assert.equal(exported[column(csvField)],row[field]===null?'':String(row[field]))
  }
  const download=page.waitForEvent('download'),exportResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/reports/response.csv')
  await panel.getByRole('button',{name:'Export CSV',exact:true}).click();const downloaded=await download
  const exported=await exportResponse;assert.equal(exported.status(),200);assert.equal(await readFile(await downloaded.path(),'utf8'),csv)
  const exportQuery=new URL(exported.url()).searchParams;for(const [key,value] of frozen)assert.equal(exportQuery.get(key),value)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations.filter(row=>['serious','critical'].includes(row.impact)),[])
  assert.deepEqual(errors,[])
  const directory=process.env.ONCALL_BROWSER_EVIDENCE??'./evidence/browser';await mkdir(directory,{recursive:true})
  for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`${directory}/oc037-response-report-${width}.png`,fullPage:true})}
  // End at local midnight. The 04:05Z acknowledgement is still on duty, five minutes beyond the cut.
  await page.setViewportSize({width:1440,height:1000})
  const cut=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/reports/response'&&u.searchParams.get('to')==='2030-10-29T04:00:00.000Z'})
  await panel.getByLabel('Until date (excluded)',{exact:true}).fill('2030-10-29')
  const shorter=await (await cut).json(),answered=shorter.incidents.find(row=>row.id===scenario.late.id).mtta
  assert.deepEqual([shorter.cohort.count,shorter.load.acknowledged,answered.sourceAt],[1,1,scenario.acknowledgement.at])
  assert.ok(Date.parse(answered.sourceAt)>Date.parse(shorter.cohort.to))
  await expect(panel.locator('.review-snapshot strong')).toHaveText('1 incident')
  await stat(metric('Acknowledgement'),'Average','1.6 h')
  await stat(person(scenario.night.name),'Primary','2 h')
  await expect(person(scenario.night.name)).toContainText('Outside scheduled coverage 0')
  await stat(person(scenario.night.name),'Acknowledged','1')
  const answeredAt=new Date(scenario.acknowledgement.at).toLocaleString('en-US',{timeZone:scenario.zone,month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit'})
  await expect(late.locator('section').filter({has:page.getByRole('heading',{name:'Acknowledgement',exact:true,level:4})})).toContainText('Source time: '+answeredAt)
  assert.deepEqual(errors,[])
  console.log('PROBE OC-037 dashboard: emitted Reviews at 1440 -> measured mean 38.3 minutes, p50 15 minutes, p95 1.6 hours, 5-case cohort and load for 6 and 2 scheduled hours match frozen API and downloaded CSV; visual proof once at 1440 and 390')
 } finally {try{await context?.close()}finally{await w.close()}}
}

// OC-054 uses the real read door. Assertions run at 1440; 390 is visual proof only.
async function readinessBrowser(page,context,unattended=false) {
 const origin=new URL(page.url()).origin;
 const request=async(path,data)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data});
  assert.ok(response.ok(),`readiness fixture ${path}: ${response.status()}`);return response.json();
 };
 const {member}=await request('/api/session'),source='synthetic-oncall-540-browser',key=randomBytes(32).toString('hex');
 await request('/api/command',{type:'service',id:source,name:'Checkout readiness',environment:'production',owner:member.id,runbook:['Confirm the existing pager remains authoritative.'],pager:''});
 await request('/api/sources',{id:source,key,scopes:[source]});
 const intake=await context.request.post('/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:{source,eventId:source,service:source,environment:'production',key:source,generation:source,intent:'trigger',severity:unattended?'critical':'warning',title:'Checkout response latency',observedAt:new Date().toISOString(),evidence:''}});assert.equal(intake.status(),201);
 await page.setViewportSize({width:1440,height:1000});
 await page.goto(origin);await page.locator('.oncall-frame').waitFor();
 await openWorkspaceSection(page,'services');
 await page.getByRole('navigation',{name:'Settings',exact:true}).getByRole('link',{name:'Readiness',exact:true}).click();
 await page.locator('.readiness [data-readiness-row]').first().waitFor();
 const before=durableSnapshot(worker),outbound=await worker.outboundRequests();
 const report=await request('/api/readiness');await assertInstallationChecklist(report);
 const checklist=page.getByRole('region',{name:'US installation and dependency checklist',exact:true});
 const assertChecklistPage=async report=>{
 assert.equal(await checklist.locator('[data-installation-item]').count(),report.installation.items.length);
 assert.ok((await checklist.innerText()).includes(report.installation.reviewedOn));
 assert.equal(await checklist.locator('input,button,select,textarea').count(),0,'checklist has no self-attestation or provider action control');
 for(const item of report.installation.items){
  const row=checklist.locator('[data-installation-item="'+item.id+'"]'),text=await row.innerText();
  assert.ok(text.includes(item.name));
  if(item.checks){
   assert.ok(text.includes(item.checks.identity.detail));
   assert.equal(await row.locator('[data-state]').count(),0,'hosting has no aggregate readiness badge');
  } else {
   if(item.id!=='mail')assert.equal(await row.locator('[data-state]').getAttribute('data-state'),item.state);
   assert.ok(text.includes(item.requirement));
  }
  assert.doesNotMatch(text,/\bOC-\d+\b|\bR-\d+\b|tests\/[\w-]+\.mjs/,'checklist names no internal contract id, field-proof id or test path');
  if(item.id==='mail')assert.doesNotMatch(text,/Hosted sign-in mail: Unproven live/i,'the mail checklist row reports installation status without a second state');
  else if(!item.checks)for(const matrix of item.matrix){
   const capability=report.matrix.find(row=>row.id===matrix.id),state={'working-here':'Working here',off:'Off','not-built':'Not built','unproven-live':'Unproven live'}[matrix.state];
   assert.ok(text.includes(capability.area+': '+state),'each constituent release state is readable beside its dependency');
  }
  if(!item.fieldProof.length)assert.ok(text.includes('No field-proof row recorded'),'absent external evidence is explicit');
  for(const proof of item.fieldProof)assert.ok((await row.locator('[data-field-proof="'+proof.id+'"]').innerText()).includes(proof.state==='passed'?'Passed on '+proof.date:'Not run'));
 }
 };
 await assertChecklistPage(report);
 const visible=await page.locator('.readiness').innerText();
 assert.doesNotMatch(visible,/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|tests\//,'readiness presents readable dates without repository paths');
 assert.doesNotMatch(await page.locator('[data-readiness-row]').allTextContents().then(rows=>rows.join(' ')),/\b[A-Z]{2,}-\d{3}\b/,'release readiness matrix presents plain limitations without clause codes');
 const zone=await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone);
 for(const time of await page.locator('.readiness time').allTextContents())assert.ok(time.includes(zone),'readiness observation times identify the local clock');
 assert.ok(report.matrix.some(row=>row.evidence.reference?.includes('tests/')),'internal journey references remain available through the protected API');
 assert.equal(new URL(page.url()).pathname,'/settings/readiness');
 assert.equal(await page.locator('.readiness [data-coverage]').getAttribute('data-coverage'),report.pagerCoverage.state);
 assert.equal(await page.locator('[data-readiness-row]').count(),report.matrix.length);
 for(const row of report.matrix)assert.equal(await page.locator(`[data-readiness-row="${row.id}"] [data-state]`).getAttribute('data-state'),row.state);
 for(const signal of report.signals)assert.equal(await page.locator(`[data-readiness-signal="${signal.id}"] [data-state]`).getAttribute('data-state'),signal.state);
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/readiness'&&response.request().method()==='GET');
 await page.getByRole('button',{name:'Refresh readiness',exact:true}).click();
 const refreshResponse=await refreshed;assert.equal(refreshResponse.status(),200);
 const refreshReport=await refreshResponse.json();await assertInstallationChecklist(refreshReport);
 await page.locator('.readiness [data-readiness-row]').first().waitFor();
 await assertChecklistPage(refreshReport);
 assert.deepEqual(durableSnapshot(worker),before,'reading and refreshing the populated checklist writes no durable rows, paging records, revisions or audit');
 assert.deepEqual(await worker.outboundRequests(),outbound,'reading and refreshing sends no outbound request');
 assert.deepEqual(outbound,[],'the native checklist journey makes zero outbound requests');
 assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0,'readiness has no hydration mismatch');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'readiness fits the desktop viewport');
 const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
 assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[],'readiness has no serious or critical accessibility violation');
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(directory,{recursive:true});
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:1000});await page.screenshot({path:`${directory}/oc054-readiness-${width}.png`,fullPage:true});
  console.log('CHECKLIST_LAYOUT '+JSON.stringify({width,...await checklist.evaluate(node=>({viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,minimumTextSize:Math.min(...[...node.querySelectorAll('h3,p,strong,span')].map(element=>parseFloat(getComputedStyle(element).fontSize)))}))}));
  await checklist.scrollIntoViewIfNeeded();await page.screenshot({path:`${directory}/oc044-checklist-${width}.png`,fullPage:false});
 }
 // The address for a monitor outside Oncall is shown, renewed and hidden here, and the monitor asks it without a session.
 const monitor=page.getByRole('region',{name:'Watch Oncall from outside',exact:true}),shown=monitor.getByLabel('Address for your monitor',{exact:true});
 // The shared workspace already contains urgent alerts. Age a known one past the grace
 // period so the expected status does not depend on how long the browser journey took.
 if(unattended)await worker.time(Date.now()+4*60_000);
 const expected=unattended?'pages-unanswered':'pages-ok';
 const answers=async address=>{const answer=await fetch(address);return [answer.status,(await answer.json()).status??null];};
 await monitor.getByRole('button',{name:'Show address',exact:true}).click();const first=await shown.inputValue();
 assert.deepEqual(await answers(first),[200,expected]);
 await monitor.getByRole('button',{name:'Renew address',exact:true}).click();
 assert.ok(await shown.inputValue()===first,'nothing changes before the renewal is confirmed');
 await monitor.scrollIntoViewIfNeeded();await page.screenshot({path:`${directory}/readiness-monitor-390.png`,fullPage:false,mask:[shown]});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'the address fits a phone');
 await monitor.getByRole('button',{name:'Renew address now',exact:true}).click();
 await page.waitForFunction(old=>{const input=document.querySelector('.readiness-monitor input');return input&&input.value!==old;},first);
 const second=await shown.inputValue();
 assert.deepEqual([await answers(first),await answers(second)],[[404,null],[200,expected]]);
 if(unattended)await worker.time(null);
 await page.setViewportSize({width:1440,height:1000});await monitor.scrollIntoViewIfNeeded();await page.screenshot({path:`${directory}/readiness-monitor-1440.png`,fullPage:false,mask:[shown]});
 const panelAxe=await new AxeBuilder({page}).include('.readiness-monitor').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
 assert.deepEqual(panelAxe.violations.filter(v=>['serious','critical'].includes(v.impact)),[]);
 await monitor.getByRole('button',{name:'Done',exact:true}).click();assert.equal(await shown.count(),0);
 console.log('PASS the address for an outside monitor is shown, renewed and hidden on Readiness');
 console.log('PROBE OC-044 acceptance 1 checklist: emitted Settings Readiness -> protected API and all rendered dependency states, owners, field-proof dates and not-done labels agree; refresh preserves durable and paging records with zero outbound requests; desktop axe and overflow pass; screenshots at 1440 and 390');
 console.log('INSTALLATION_RECEIPT '+JSON.stringify({observedAt:report.observedAt,release:report.release,installation:report.installation}));
 console.log('PASS OC-054 Readiness Settings navigation, real matrix/signal rendering, pager refusal, refresh, axe/overflow/hydration at 1440; Readiness visual proof once at 1440/390');
}

// OC-001: a sender can leave for Alerts and return to recover the same generation.
async function eventsSourceBrowser(page,context) {
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';
 const sourceContext=await context.browser().newContext({baseURL:origin,storageState:await context.storageState(),viewport:{width:1440,height:1000},locale:'en-US',timezoneId:'Australia/Brisbane',extraHTTPHeaders:{connection:'close'}});
 try {
 context=sourceContext;page=await context.newPage();const sourceErrors=[];page.on('pageerror',error=>sourceErrors.push(error.message));await page.goto(origin);
 await page.setViewportSize({width:1440,height:1000});
 await mkdir(directory,{recursive:true});await context.grantPermissions(['clipboard-read','clipboard-write']);
 const request=async(path,data,status=200)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data});
  assert.equal(response.status(),status,`Events source ${path}`);return response.json();
 };
 const member=(await request('/api/session')).member,service='synthetic-oncall-238',serviceName='Checkout events';
 await request('/api/command',{type:'service',id:service,name:serviceName,environment:'production',owner:member.id,runbook:[],pager:''});
 const proof=async(name)=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' fits desktop');
  for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`${directory}/events-${name}-${width}.png`,fullPage:true,mask:[page.locator('.one-time-secret input'),page.locator('input[type="password"]')]});}
  await page.setViewportSize({width:1440,height:1000});
 };
 const create=async(mode)=>{
  await page.goto(origin+'/settings/integrations/new/events');
  await page.getByLabel('Name',{exact:true}).fill('Synthetic events '+mode);
  const select=page.getByLabel('Service',{exact:true});if(await select.count())await select.selectOption(service);
  await page.getByLabel('Authentication',{exact:true}).selectOption(mode);
  await page.getByRole('button',{name:'Create source',exact:true}).click();
  const key=await page.getByLabel('Private key',{exact:true}).inputValue();assert.ok(key);
  await expect(page.getByRole('button',{name:'Copy ingress URL',exact:true})).toBeEnabled();
  const url=await page.getByLabel('Ingress URL',{exact:true}).inputValue();
  assert.equal(new URL(url).origin,origin);assert.ok(new URL(url).pathname.startsWith('/api/ingress/'));
  await page.getByRole('button',{name:'Copy ingress URL',exact:true}).click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),url);
  const example=await page.getByLabel('Sample request',{exact:true}).inputValue();assert.ok(!example.includes(key),'sample never embeds the secret');
  assert.ok(!(await page.locator('.integrations').innerText()).includes(service),'source-created recipe names its service without exposing its internal identity');
  assert.equal(await page.getByLabel('Sample request',{exact:true}).isVisible(),false,'raw request code opens deliberately');
  assert.ok(!example.includes(service),'the copied request can use the credential’s service without an internal ID');
  await page.getByRole('button',{name:'Copy sample request',exact:true}).click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),example);
  if(mode==='bearer')await proof('created');
  const path=new URL(await page.getByRole('link',{name:'Open source',exact:true}).getAttribute('href'),origin).pathname;
  const name=await page.getByRole('heading',{level:2}).innerText(),source=decodeURIComponent(new URL(url).pathname.split('/').at(-1));
  assert.equal(source.replaceAll('-',' '),name,'the ingress address names the source');
  assert.ok(path.endsWith(encodeURIComponent(source))&&!path.includes('%3A'),'the settings link uses the readable source address');
  return {key,url,example,path,name,source};
 };
 // Compatible samples execute through the public receiver without Node on PATH.
 const compatibleSample=async(key,kind)=>{
  await page.getByText('Sample request',{exact:true}).click();
  const sample=await page.getByLabel('Sample request',{exact:true}).inputValue();
  assert.ok(!sample.includes(key),'compatible sample never embeds the private key');
  await page.getByRole('button',{name:'Copy sample request',exact:true}).click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),sample);
  const response=JSON.parse(await runSenderRecipe(sample,key));
  assert.ok(kind==='opsgenie'?response.requestId:kind==='splunk'?response.result==='success':response.status==='success','copied sample receives an incumbent-shaped success');
  const state=await request('/api/state'),source=decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)).replace(/^intake:/,'');
  assert.ok(state.events.some(event=>(event.source===source||event.source==='intake:'+source)&&event.service===service&&event.title==='Service latency is above normal'),'sample creates the event on its bound source and service');
  await proof('compatible-sample-'+kind);
 };
 for(const kind of ['pagerduty','opsgenie','splunk']){
  await page.goto(origin+'/settings/integrations/new/'+kind);
  await page.getByLabel('Name',{exact:true}).fill('Synthetic compatible '+kind);
  const select=page.getByLabel('Service',{exact:true});if(await select.count())await select.selectOption(service);
  await page.getByRole('button',{name:'Create source',exact:true}).click();
  const key=await page.getByLabel('Private key',{exact:true}).inputValue();
  await page.getByRole('link',{name:'Open source',exact:true}).click();
  await compatibleSample(key,kind);
 }
 // Extend this existing source lifecycle journey through the compatible form.
 await page.goto(origin+'/settings/integrations/new/pagerduty');
 await page.getByLabel('Name',{exact:true}).fill('Harbour Checkout compatible');
 const compatibleService=page.getByLabel('Service',{exact:true});if(await compatibleService.count())await compatibleService.selectOption(service);
 await page.getByRole('button',{name:'Create source',exact:true}).click();
 const compatibleKey=await page.getByLabel('Private key',{exact:true}).inputValue();
 const compatiblePath=await page.getByRole('link',{name:'Open source',exact:true}).getAttribute('href');
 const compatibleId=decodeURIComponent(compatiblePath.split('/').at(-1));
 await page.getByRole('link',{name:'Open source',exact:true}).click();await page.getByText('Send a test event',{exact:true}).click();
 await page.getByLabel('Private key',{exact:true}).fill(compatibleKey);await page.getByLabel('Title',{exact:true}).fill('Checkout gateway connection saturation');
 const sendCompatible=async(status=202)=>{
  const pending=page.waitForResponse(r=>new URL(r.url()).pathname==='/v2/enqueue'&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Send test event',exact:true}).click();const response=await pending;
  assert.equal(response.status(),status);if(response.ok())await expect.poll(()=>page.locator('.notice').innerText()).toBe('Test event accepted');else await page.locator('.failure-line').waitFor();await expect(page.getByRole('button',{name:'Send test event',exact:true})).toBeEnabled();return response.json();
 };
 const compatibleTrigger=await sendCompatible();
 assert.equal(await page.getByLabel('Private key',{exact:true}).inputValue(),compatibleKey,'test sends retain the private key in the mounted form');
 assert.equal(await page.getByLabel('Alert key (dedup key)',{exact:true}).inputValue(),compatibleTrigger.dedup_key,'the form exposes the actual compatible outage key');
 await page.getByLabel('Intent',{exact:true}).selectOption('recover');await sendCompatible();
 let compatibleState=await request('/api/state'),compatibleAlerts=compatibleState.alerts.filter(a=>a.source===compatibleId);
 assert.equal(compatibleAlerts.length,1);assert.equal(compatibleAlerts[0].state,'recovered');
 assert.equal(compatibleState.intakeReceipts.at(-1).outcome,'recovered','the test recovery has an effect on its trigger');
 // Reopen the same explicit outage key, visit Alerts, then return to recover it.
 await page.getByLabel('Intent',{exact:true}).selectOption('trigger');const reopened=await sendCompatible();assert.equal(reopened.dedup_key,compatibleTrigger.dedup_key);
 await page.goto(origin+'/alerts');await page.locator('.alert-row').filter({hasText:'Checkout gateway connection saturation'}).first().waitFor();
 await page.goto(origin+compatiblePath);await page.getByText('Send a test event',{exact:true}).click();
 assert.equal(await page.getByLabel('Alert key (dedup key)',{exact:true}).inputValue(),reopened.dedup_key,'returning to the compatible source restores the trigger key');
 assert.equal(await page.getByLabel('Private key',{exact:true}).inputValue(),'','navigation does not persist the private key');
 await page.getByLabel('Private key',{exact:true}).fill(compatibleKey);await page.getByLabel('Intent',{exact:true}).selectOption('recover');
 await proof('compatible-recover-form');await sendCompatible();compatibleState=await request('/api/state');
 compatibleAlerts=compatibleState.alerts.filter(a=>a.source===compatibleId);assert.equal(compatibleAlerts.length,2);
 assert.ok(compatibleAlerts.every(a=>a.state==='recovered'),'no compatible test alert remains active');
 await page.goto(origin+'/alerts');const recoveredRows=page.locator('.alert-row').filter({hasText:'Checkout gateway connection saturation'});await expect(recoveredRows).toHaveCount(2);
 for(const row of await recoveredRows.all())assert.equal(await row.locator('xpath=..').getByRole('heading',{name:'Recovered',exact:true}).count(),1);
 await proof('compatible-recovered-list');
 // A wrong compatible credential uses its provider error envelope (HTTP 400).
 await page.goto(origin+compatiblePath);await page.getByText('Send a test event',{exact:true}).click();
 await page.getByLabel('Private key',{exact:true}).fill(randomBytes(32).toString('hex'));await sendCompatible(400);
 await page.locator('.failure-line').waitFor();const keyFailure=await page.locator('.failure-line').innerText();
 assert.match(keyFailure,/key|credential/i);assert.doesNotMatch(keyFailure,/allowance/i);await proof('compatible-key-refused');
 const source=await create('bearer');await page.getByRole('link',{name:'Open source',exact:true}).click();
 await page.getByLabel('Ingress URL',{exact:true}).waitFor();assert.equal(await page.locator('.ingress-example').getAttribute('open'),'','empty source opens its sample');
 await proof('empty-source');await page.getByText('Send a test event',{exact:true}).click();
 await page.getByLabel('Private key',{exact:true}).fill(source.key);await page.getByLabel('Title',{exact:true}).fill('Checkout API latency above 2 seconds');
 await page.getByLabel('Severity',{exact:true}).selectOption('critical');
 const key=await page.getByLabel('Alert key (dedup key)',{exact:true}).inputValue(),generation=await page.getByLabel('Lifecycle generation',{exact:true}).inputValue();
 const send=async()=>{const pending=page.waitForResponse(r=>r.url()===source.url&&r.request().method()==='POST');await page.getByRole('button',{name:'Send test event',exact:true}).click();assert.equal((await pending).status(),201);await page.getByRole('button',{name:'Send test event',exact:true}).waitFor();};
 await send();await page.goto(origin+'/alerts');
 let state=await request('/api/state'),alerts=state.alerts.filter(a=>a.source===source.source);assert.equal(alerts.length,1);assert.equal(alerts[0].state,'active');
 const alert=alerts[0],nav=()=>page.locator('a[href="/alerts"] .nav-count').first();
 const row=page.locator('.alert-row').filter({hasText:'Checkout API latency above 2 seconds'});await expect(row).toHaveCount(1);assert.match(await row.innerText(),/critical/);
 await expect(nav()).toHaveText(String(state.alerts.filter(a=>a.state==='active').length));
 await row.click();await page.getByRole('button',{name:'Declare incident from alert',exact:true}).click();
 await page.locator('.incident-page h1').waitFor();
 const incident=(await request('/api/state')).incidents.find(item=>item.alerts.includes(alert.id));assert.ok(incident);
 await page.locator('.incident-page').getByRole('button',{name:'Acknowledge',exact:true}).click();
 await page.locator('.incident-state.state-acknowledged').waitFor();
 await page.goto(origin+source.path);await page.getByText('Send a test event',{exact:true}).click();
 assert.equal(await page.getByLabel('Alert key (dedup key)',{exact:true}).inputValue(),key);assert.equal(await page.getByLabel('Lifecycle generation',{exact:true}).inputValue(),generation);
 assert.equal(await page.getByLabel('Title',{exact:true}).inputValue(),'Checkout API latency above 2 seconds');
 await page.getByLabel('Intent',{exact:true}).selectOption('recover');assert.equal(await page.getByLabel('Severity',{exact:true}).inputValue(),'warning');
 await proof('recover-form');await page.getByLabel('Private key',{exact:true}).fill(source.key);await send();
 state=await request('/api/state');alerts=state.alerts.filter(a=>a.source===source.source);assert.equal(alerts.length,1);assert.equal(alerts[0].id,alert.id);assert.equal(alerts[0].state,'recovered');assert.equal(alerts[0].events.length,2);
 assert.equal(state.incidents.find(i=>i.id===incident.id).state,'acknowledged','source recovery keeps the acknowledged incident open');
 const events=state.events.filter(e=>e.source===source.source);assert.deepEqual(events.map(e=>[e.intent,e.key,e.generation,e.severity]),[['trigger',key,generation,'critical'],['recover',key,generation,'warning']]);
 await page.goto(origin+'/alerts');await expect(row).toHaveCount(1);assert.equal(await row.locator('xpath=..').getByRole('heading',{name:'Recovered',exact:true}).count(),1);
 assert.equal(await nav().innerText(),String(state.alerts.filter(a=>a.state==='active').length));await proof('recovered-list');
 await row.click();await page.getByRole('article',{name:'Alert details',exact:true}).waitFor();assert.match(await page.locator('.alert-meta').innerText(),/critical.*recovered/);await proof('recovered-alert');
 // Extend this source-recovery journey: readable history at desktop width and
 // the long-zone timestamp boundary at phone width, without rewriting records.
 await page.goto(origin+'/incidents/'+incident.id);
 const timeline=page.getByRole('region',{name:'Timeline',exact:true});await timeline.locator('.event').last().waitFor();
 const earlier=timeline.getByRole('button',{name:/^Earlier entries/});if(await earlier.count())await earlier.click();
 const stored=state.incidents.find(i=>i.id===incident.id).timeline;
 const text=await timeline.innerText();
 assert.doesNotMatch(text,/\b[A-Z]{2,}-\d{3}\b/,'generated timeline copy contains no internal clause code');
 assert.ok(!text.includes(source.source),'the generated source identifier is not a display name');
 assert.ok((await timeline.locator('.event small').allTextContents()).includes('Source: '+source.name),'recovery names the source its owner created');
 assert.equal(state.incidents.find(i=>i.id===incident.id).sourceRecovery.reminder.automatic,false,'the recorded reminder is not automatic delivery');
 assert.ok((await timeline.locator('time').allTextContents()).every(text=>text.includes('Australia/Brisbane')),'timeline timestamps retain the browser zone');
 await timeline.scrollIntoViewIfNeeded();await timeline.screenshot({path:`${directory}/timeline-recovery-1440.png`});
 await page.setViewportSize({width:390,height:1000});
 const bounds=await timeline.evaluate(card=>{
  const bounds=card.getBoundingClientRect();
  return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,times:[...card.querySelectorAll('time')].map(time=>{
   const range=document.createRange();range.selectNodeContents(time);
   return {text:time.textContent,inside:[...range.getClientRects()].every(rect=>rect.left>=bounds.left&&rect.right<=bounds.right),fits:time.scrollWidth<=time.clientWidth};
  })};
 });
 assert.ok(bounds.times.length>=3,'declared, acknowledged and source recovery times are visible');
 assert.ok(bounds.times.every(time=>time.inside&&time.fits),'every timestamp line stays inside the phone timeline card without clipping');
 assert.ok(bounds.scrollWidth<=bounds.viewport,'phone timeline has no sideways scroll');
 await timeline.screenshot({path:`${directory}/timeline-recovery-390.png`});
 await page.setViewportSize({width:1440,height:1000});
 assert.deepEqual((await request('/api/state')).incidents.find(i=>i.id===incident.id).timeline,stored,'reading and formatting retained history never changes it');
 await writeFile(`${directory}/timeline-receipt.json`,JSON.stringify({journey:'eventsSourceBrowser',desktop:{width:1440,sourceName:source.name,internalCodes:0,storedHistoryUnchanged:true},phone:bounds},null,2)+'\n');
 console.log('PASS source recovery timeline: owner-given source name, no internal codes and unchanged stored history at 1440; all Australia/Brisbane timestamp lines inside the card without clipping or sideways scroll at 390');
 // Read each detail page, copy its command unchanged and send it through the
 // public HTTP door. Human names must retain the same stored identity as IDs.
 for(const sample of [source,await create('signed')]){
  await page.goto(origin+sample.path);
  assert.equal(await page.getByRole('region',{name:'Integration source',exact:true}).getByRole('heading',{level:2}).innerText(),sample.name,'the existing source link names its source plainly');
  const details=page.locator('.ingress-example');if(await details.getAttribute('open')===null)await details.locator(':scope > summary').click();
  assert.equal(await page.getByLabel('Ingress URL',{exact:true}).inputValue(),sample.url,'existing ingress address is unchanged');
  const example=await page.getByLabel('Sample request',{exact:true}).inputValue();
  const body=JSON.parse(example.match(/'({\n[\s\S]*\n})'/)[1].replaceAll("'\\''","'"));
  assert.equal(body.source,sample.name,'sample uses the source name shown on its page');
  assert.equal(body.service,undefined,'the source scope supplies the service for this sample');
  assert.ok(body.key.includes(serviceName)&&!body.key.includes(service),'dedup key describes the named service');
  assert.ok(body.generation.includes(body.observedAt)&&body.eventId.includes(body.generation),'sample observation and lifecycle IDs use a readable timestamp');
  assert.ok(!body.eventId.includes(service)&&!/[a-f0-9]{8}-[a-f0-9]{4}-/i.test(body.eventId),'event identity contains no internal UUID');
  assert.equal(await details.getByLabel('Sample request',{exact:true}).isVisible(),false,'raw request code is deliberate');
  await details.getByText('View request code',{exact:true}).click();
  assert.equal(await details.getByLabel('Sample request',{exact:true}).isVisible(),true,'advanced request code is available for inspection');
  await details.getByText('View request code',{exact:true}).click();
  const setupText=await details.innerText();
  assert.ok(setupText.includes(serviceName),'the ready-to-copy sample names its service');
  assert.ok(!setupText.includes(service)&&!setupText.includes(sample.source),'default explanation omits internal identities');
  assert.ok(!setupText.includes('internal ID'),'setup does not ask the person to look up an internal ID');
  await page.getByRole('button',{name:'Copy sample request',exact:true}).click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),example);
  await proof(sample===source?'readable-bearer-source':'readable-signed-source');
  const output=await runSenderRecipe(example,sample.key);
  const receipt=JSON.parse(output);assert.equal(receipt.service,service);assert.ok(receipt.id);
  if(sample!==source){
   await request('/api/sources',{id:'monitoring',key:sample.key,mode:'signed',scopes:[service]});
   await page.goto(origin+'/docs/incidents');
   const recipe=await page.locator('pre code').filter({hasText:'ONCALL_SIGNATURE='}).innerText();
   // Supply only the documented origin, source ID, key and exact file, including its trailing newline.
   const documented=await runSenderRecipe('ONCALL_ORIGIN='+JSON.stringify(origin)+'\nONCALL_SOURCE_ID=monitoring\n'+recipe,sample.key,'sh send.sh',{'event.json':JSON.stringify({...body,source:'monitoring',eventId:body.eventId+'-reference'})+'\n'});
   assert.equal(JSON.parse(documented).service,service,'the published HMAC reference accepts exact file bytes without global Node');
   await proof('hmac-reference');
  }
  const sendBody=async(value)=>{
   const raw=JSON.stringify(value),headers={'content-type':'application/json'};
   if(sample===source)headers.authorization='Bearer '+sample.key;
   else {const timestamp=String(Math.floor(Date.now()/1000));headers['x-oncall-timestamp']=timestamp;headers['x-oncall-signature']=createHmac('sha256',sample.key).update(timestamp+'.'+raw).digest('hex');}
   const response=await context.request.post(sample.url,{headers,data:raw});return {status:response.status(),value:await response.json()};
  };
  const legacy=await sendBody({...body,source:sample.source,service});assert.equal(legacy.status,200);assert.equal(legacy.value.id,receipt.id);assert.equal(legacy.value.duplicate,true,'explicit source and service ID retries share the named sample receipt');
  const accepted=await request('/api/state'),event=accepted.events.find(event=>event.id===receipt.id),alert=accepted.alerts.find(alert=>alert.events.includes(receipt.id));
  assert.equal(event.source,sample.source,'stored event keeps the established source identity');assert.equal(event.key,body.key);assert.equal(alert.state,'active');assert.equal(alert.service,service);
  assert.equal((await sendBody({...body,source:'Another source',eventId:body.eventId+'-wrong-source'})).status,403,'a display name cannot select another source');
  assert.equal((await sendBody({...body,service:serviceName,eventId:body.eventId+'-wrong-service'})).status,403,'service names cannot bypass the explicit ID scope');
  const unchanged=await request('/api/state');assert.deepEqual(unchanged.events,accepted.events);assert.deepEqual(unchanged.alerts,accepted.alerts,'refused identities create no accepted event or alert');
  await page.goto(origin+'/alerts');const opened=page.locator('.alert-row').filter({hasText:body.title});await expect(opened.first(),'the sent sample opens an alert visible in Alerts').toBeVisible();
  await page.locator('.alert-row[href="/alerts/'+encodeURIComponent(alert.id)+'"]').click();
  await page.getByRole('article',{name:'Alert details',exact:true}).waitFor();
  await page.goto(origin+sample.path);assert.equal(await page.getByRole('region',{name:'Integration source',exact:true}).getByRole('heading',{level:2}).innerText(),sample.name,'the original page URL still works after sending');
 }

 // The same form diagnoses a valid key's event allowance, including rotation.
 await page.goto(origin+source.path);await page.getByText('Send a test event',{exact:true}).click();
 let limited=await request('/api/state');await request('/api/intake/allowances',{id:'source:'+source.source,requests:600,events:1,revision:limited.revision});
 const refusalBefore=await request('/api/state');
 await page.getByLabel('Private key',{exact:true}).fill(source.key);await page.getByLabel('Intent',{exact:true}).selectOption('recover');
 const refuse=async()=>{const pending=page.waitForResponse(r=>r.url()===source.url&&r.request().method()==='POST');await page.getByRole('button',{name:'Send test event',exact:true}).click();const response=await pending;assert.equal(response.status(),429);assert.ok(Number(response.headers()['retry-after'])>0);await page.locator('.failure-line').waitFor();await page.getByRole('button',{name:'Send test event',exact:true}).waitFor();return page.locator('.failure-line').innerText();};
 const allowanceFailure=await refuse();
 assert.match(allowanceFailure,/event.*allowance/i);assert.match(allowanceFailure,/retry|wait/i);assert.match(allowanceFailure,/New events per minute/);
 assert.doesNotMatch(allowanceFailure,/private key|credential|sender settings/i,'an allowance refusal must not blame a valid key');
 await page.locator('summary').filter({hasText:/^Rejected requests /}).click();
 const retainedNotice=await page.getByRole('list',{name:'Allowance refusals',exact:true}).innerText();
 assert.ok(retainedNotice.includes(allowanceFailure.split(' Retry')[0]),'the immediate result uses the retained refusal explanation');
 assert.equal(await page.getByLabel('Private key',{exact:true}).inputValue(),source.key);await proof('allowance-refused');
 const rotatedKey=randomBytes(32).toString('hex');await request('/api/sources',{id:source.source,key:rotatedKey,mode:'bearer',scopes:[service]});
 await page.getByLabel('Private key',{exact:true}).fill(rotatedKey);const rotatedFailure=await refuse();
 assert.match(rotatedFailure,/event.*allowance/i);assert.doesNotMatch(rotatedFailure,/private key|credential/i);
 const refusalAfter=await request('/api/state');assert.deepEqual(refusalAfter.events,refusalBefore.events);assert.deepEqual(refusalAfter.alerts,refusalBefore.alerts,'allowance refusals preserve the alert lifecycle');
 await page.getByLabel('Private key',{exact:true}).fill(source.key);
 const badKey=page.waitForResponse(r=>r.url()===source.url&&r.request().method()==='POST');await page.getByRole('button',{name:'Send test event',exact:true}).click();assert.equal((await badKey).status(),401);
 await expect.poll(()=>page.locator('.failure-line').innerText()).toMatch(/private key/i);
 assert.doesNotMatch(await page.locator('.failure-line').innerText(),/allowance/i);
 await writeFile(`${directory}/test-event-receipt.json`,JSON.stringify({journey:'eventsSourceBrowser',width:1440,compatible:{sameMountedFormRecovered:true,returnedFormRecovered:true,activeAlerts:compatibleAlerts.filter(a=>a.state==='active').length,generations:compatibleAlerts.length,keyVisible:true,keyRetainedBetweenSends:true,keyNotPersistedAcrossNavigation:true},allowance:{status:429,reason:allowanceFailure,rotatedReason:rotatedFailure,unchangedAlertsAndEvents:true},authentication:{compatibleStatus:400,nativeStatus:401,reason:keyFailure},screenshots:[1440,390]},null,2)+'\n');
 console.log('PASS test-event results: compatible same-form and returned-form recoveries leave zero active alerts, explicit outage key and in-memory private key retained; native allowance and rotated key refusals explain retry or allowance settings, wrong keys explain authentication, refused requests preserve events and alerts; changed screens captured at 1440/390.');
 await readableNamesBrowser(page,context,{source:{...source,key:rotatedKey},service,serviceName});
 console.log('PASS OC-001 Events source recovery: Critical Trigger -> navigate Alerts -> Warning Recover with retained key/generation; one recovered alert, active 1 to 0, nav/list/detail agree, declared incident stays open. Detail-page readable source samples copied and executed for bearer and signed, alerts visible, legacy ID retries deduplicated and mismatched identities refused; changed screens captured once at 1440/390.');
 assert.deepEqual(sourceErrors,[],'source recovery has no browser application errors');
 } finally {await sourceContext.close();}
}

// Production Worker + real local D1, without starting a managed rer dev server.
// CI separates settings and agent browser work; an unselected local run keeps all.
const productPart=process.env.ONCALL_PRODUCT_PART;
if(productPart&&!['core','settings'].includes(productPart))throw Error('Unknown product browser part');
if(productPart&&process.env.ONCALL_PRODUCT_JOURNEY)throw Error('Choose a product browser part or focused journey, not both');
const worker=await localWorker({INBOUND_EMAIL_DOMAIN:'inbound.example.test'},{clock:true,outboundLedger:true})
const credentials={name:'Product browser owner',password:randomBytes(32).toString('hex')}
async function ownerContext(browser,runtime,timezoneId='UTC') {
 const owner=await runtime.request('/api/setup',credentials)
 assert.equal(owner.status,200,'the public setup door creates the local browser owner')
 // The journey pauses for D1 reads and held responses. Match localWorker's
 // one-request connections so Playwright cannot reuse a Worker-idle socket.
 const context=await browser.newContext({baseURL:runtime.origin,viewport:{width:1440,height:1000},locale:'en-US',timezoneId,extraHTTPHeaders:{connection:'close'}})
 await context.addCookies(owner.headers.getSetCookie().map(line=>{
  const pair=line.split(';')[0],at=pair.indexOf('=')
  return {name:pair.slice(0,at),value:pair.slice(at+1),url:runtime.origin,httpOnly:true,sameSite:'Lax'}
 }))
 return context
}
let browser,page
try {
 await mkdir('evidence/browser',{recursive:true})
 await mkdir('.rer/local',{recursive:true,mode:0o700})
 browser=await chromium.launch({headless:true,executablePath:process.env.ONCALL_CHROMIUM_PATH??process.env.CHROMIUM_EXECUTABLE_PATH,args:['--no-sandbox','--use-mock-keychain','--password-store=basic']})
 const context=await ownerContext(browser,worker,process.env.ONCALL_PRODUCT_JOURNEY==='readable-times'?'Australia/Brisbane':'UTC')
 page=await context.newPage()
 const errors=[];page.on('pageerror',error=>errors.push(error.message))
 await page.goto(worker.origin)
 await page.locator('.oncall-frame').waitFor({timeout:60000})
 if(productPart==='settings'){
  await changeAndSigningBrowser(page,context);
  assert.deepEqual(errors,[],'settings browser has no application errors');
 }else if(process.env.ONCALL_PRODUCT_JOURNEY==='unmatched-alerts'){
  const width=process.env.ONCALL_PRODUCT_WIDTH==='390'?390:1440;
  await unmatchedAlertQueue(page,context,{snapshot:()=>durableSnapshot(worker),outbound:()=>worker.outboundRequests()},width);
  assert.deepEqual(errors,[],'the unmatched alerts journey has no application errors');
 }else{
 let selectedTime=null
 const openSession=async(second,secondPage)=>{
  // oc_current_sessions also checks SQLite's wall clock. Issue the independent
  // session at real time, then resume the journey clock; a historical login
  // would already be expired in that view once its twelve-hour window passes.
  await worker.time(null)
  try {
  const login=await second.request.post('/api/login',{headers:{origin:worker.origin},data:credentials})
  assert.equal(login.status(),200,'the second browser context signs in through the real login door')
  await secondPage?.goto(worker.origin)
  } finally { await worker.time(selectedTime) }
 }
 const focused=process.env.ONCALL_PRODUCT_JOURNEY;
 if(focused&&!['sender-setup','response-policy','imported-email','events-source','readiness','accessibility','triage','limitations','roles','move-in-guide','support-start','readable-times','rota-timeline','owner-faults','move-in','workspace-links','alert-run'].includes(focused))throw Error('Unknown focused product journey');
 const triageProof={snapshot:()=>durableSnapshot(worker),outbound:()=>worker.outboundRequests()};
 const setTime=async at=>{selectedTime=at;await worker.time(at);if(at===null)await page.clock.setSystemTime(new Date());else await page.clock.setFixedTime(new Date(at));};
 if(focused==='workspace-links'){
  const request=async(path,data)=>{
   const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin:worker.origin},data});
   assert.equal(response.status(),200,'workspace-links fixture '+path);return response.json();
  };
  const session=await request('/api/session'),service='synthetic-workspace-links';
  await request('/api/command',{type:'service',id:service,name:'Synthetic workspace links',environment:'test',owner:session.member.id,runbook:[],pager:''});
  await request('/api/command',{type:'declare',service,title:'Synthetic shared incident',summary:'Synthetic coordination incident for shared workspace links',severity:'warning'});
  await sharedIncidentLinks(page,context);
 }
 if(focused==='move-in'){
  const session=await (await context.request.get('/api/session')).json();
  await context.request.post('/api/command',{headers:{origin:worker.origin},data:{type:'service',name:'Checkout',environment:'test',owner:session.member.id,runbook:[],pager:''}});
  const {productImport}=await import('./product-browser-journey.mjs');await productImport(page,context,1440,session,triageProof);
 }
 if(focused==='alert-run')await alertNotificationRunBrowser(page,context,{worker,setTime});
 if(focused==='owner-faults')await ownerFaultsBrowser(page,context,worker);
 if(focused==='rota-timeline'){
  const session=await (await context.request.get('/api/session')).json();
  await context.request.post('/api/command',{headers:{origin:worker.origin},data:{type:'service',id:'synthetic-oncall-1',name:'Checkout',environment:'test',owner:session.member.id,runbook:[],pager:''}});
  const {productSchedule}=await import('./product-browser-journey.mjs');
  for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await productSchedule(page,context,width,session,{openSession,selectedOnly:true,setTime,worker});}
 }
 if(focused==='readable-times'){
  const session=await (await context.request.get('/api/session')).json();
  await context.request.post('/api/command',{headers:{origin:worker.origin},data:{type:'service',id:'synthetic-oncall-1',name:'Checkout',environment:'test',owner:session.member.id,runbook:[],pager:''}});
  await keyboardCoordination(page,context,1440,{openSession,worker});
  await scheduleCoordinationBrowser(page,context,1440,session,{setTime,worker});
  await coverageRulesBrowser(page,context,1440,session,{setTime});
  await readinessBrowser(page,context);
 }
 if(focused==='imported-email')await importedEmailBrowser(page,context,worker);
 if(focused==='events-source')await eventsSourceBrowser(page,context);
 if(focused==='sender-setup'){
  const request=async(path,data)=>{const r=await worker.request(path,data,owner.cookie);assert.ok(r.status>=200&&r.status<300,JSON.stringify(r.value));return r.value;};
  const actor=(await request('/api/session')).member;
  await request('/api/command',{type:'service',id:'synthetic-oncall-1',name:'Synthetic checkout',environment:'test',owner:actor.id,runbook:[],pager:''});
  await senderSetupBrowser(page,context,worker.origin,request,()=>randomBytes(32).toString('hex'));
 }
 if(focused==='response-policy'){await incompleteIntakeBrowser(page,context);await responsePolicyBrowser(page,context);}
 if(focused==='support-start')await supportStartBrowser(page,context,{setTime,proof:triageProof});
 if(focused==='roles'){
  const member=(await (await context.request.get('/api/session')).json()).member;
  const baseline=await context.request.post('/api/command',{headers:{origin:worker.origin},data:{type:'service',name:'Synthetic existing service',environment:'test',owner:member.id,runbook:[],pager:''}});assert.equal(baseline.status(),200);
  await incidentWorkflowBrowser(page,context,triageProof);
 }
 if(focused==='move-in-guide')await providerExport(page,context,1440,triageProof);
 if(['limitations','readiness'].includes(focused))await limitationsBrowser(page,context);
 if(focused==='triage')await triageFiltersBrowser(page,context,{setTime,proof:triageProof,stormWidth:process.env.ONCALL_PRODUCT_WIDTH==='390'?390:1440});
 if(!['sender-setup','response-policy','imported-email','events-source','readiness','triage','limitations','roles','move-in-guide','support-start','readable-times','rota-timeline','owner-faults','move-in','workspace-links','alert-run'].includes(focused)){
 await productBrowserJourney(page,context,{openSession,accessibilityOnly:focused==='accessibility',setTime,triageProof,worker})
 if(focused!=='accessibility'){
 await incompleteIntakeBrowser(page,context)
 console.log('PASS OC-059 incomplete intake browser: high owner obligation in alerts and routing at 1440; overflow, axe and hydration checked')
 await responsePolicyBrowser(page,context)
 await setTime(null);await incidentWorkflowBrowser(page,context,triageProof)
 if(productPart!=='core')await changeAndSigningBrowser(page,context)
 console.log('PASS OC-056 source recovery browser: versioned policy, stopped alert, awaiting-resolution incident, commander reminder, required-summary refusal and focused tooltips at 1440; overflow, axe and hydration checked')
 }
 }
 if(!['sender-setup','response-policy','imported-email','events-source','accessibility','triage','limitations','roles','move-in-guide','support-start','readable-times','rota-timeline','owner-faults','move-in','workspace-links','alert-run'].includes(focused))await readinessBrowser(page,context,!focused)
 if(!focused||focused==='readiness')await shiftStart(browser)
 if(!focused)await importedEmailBrowser(page,context,worker)
 if(!focused)await responseReportBrowser(browser)
 if(!focused)await eventsSourceBrowser(page,context)
 assert.deepEqual(errors,[],'no browser application errors')
 if(!focused){
  await setTime(null)
  // Earlier journeys intentionally change retained PagerDuty data. The shared
  // adoption fixture exercises a new plan in its own workspace.
  const faultWorker=await localWorker({}, {clock:true,outboundLedger:true})
  let faultContext
  try {
   faultContext=await ownerContext(browser,faultWorker)
   const faultPage=await faultContext.newPage(),faultErrors=[]
   faultPage.on('pageerror',error=>faultErrors.push(error.message))
   await ownerFaultsBrowser(faultPage,faultContext,faultWorker)
   assert.deepEqual(faultErrors,[],'owner fault journey has no browser application errors')
  } finally {
   await faultContext?.close()
   await faultWorker.close()
  }
  await alertNotificationRunBrowser(page,context,{worker,setTime})
  assert.deepEqual(errors,[],'alert notification run has no browser application errors')
 }
 console.log(focused==='alert-run'?'Emitted Worker alert notification run passed: assertions at 1440, changed screens at 1440/390; paging OFF and zero outbound':focused==='workspace-links'?'Emitted Worker workspace-links journey passed: 19 canonical entries and five hostile legacy fragments; no external document navigation, encoded unknown-workspace HTTP 404s; assertions at 1440, captures at 1440 and 390':focused==='owner-faults'?'Emitted Worker owner faults passed: admin key readback, person contacts/rules, shared PagerDuty mapping/adoption, bounded past coverage; paging OFF, zero outbound, proof at 1440/390':focused==='sender-setup'?'Emitted Worker sender setup journey passed at 1440; screens captured at 1440 and 390':focused==='response-policy'?'Emitted Worker response-policy journey passed at 1440':focused==='imported-email'?'Emitted Worker saved email import journey passed at 1440; changed states captured at 1440 and 390':focused==='rota-timeline'?'Emitted Worker rota timeline passed: readable phone lists and compact accessible desktop slices on overview and rota pages':focused==='readable-times'?'Emitted Worker readable-times journey passed at 1440 in Australia/Brisbane with an America/New_York rota; changed rota and readiness screens captured at 1440 and 390':focused==='events-source'?'Emitted Worker Events source journey passed at 1440; screens captured at 1440 and 390':focused==='support-start'?'Emitted Worker support-start browser journey passed at 1440; screens captured at 1440 and 390':focused==='move-in-guide'?'Emitted Worker move-in guide and exporter journey passed; changed screens captured at 1440 and 390':focused==='roles'?'Emitted Worker role and workflow browser journey passed at 1440; role screens captured at 1440 and 390':focused==='readiness'?'Emitted Worker readiness browser journey passed at 1440':focused==='triage'?'Emitted Worker triage browser journey passed at 1440; changed screens captured at 1440 and 390':'Emitted Worker product browser journey passed at 1440 with the selected OC-009 keyboard leg at 390')
 }
 if(productPart)console.log('Product browser part completed: '+productPart);
} catch(error) {
 if(page){
  await page.screenshot({path:'evidence/browser/product-failure.png',fullPage:true,mask:[page.locator('[aria-label="New private calendar URL"]'),page.locator('.one-time-secret input')]})
  console.error('Product browser failure at',new URL(page.url()).pathname)
  console.error(redact((await page.locator('body').innerText()).slice(0,1800)))
 }
 throw error
} finally {
 try {await browser?.close()} finally {await worker.close()}
}
if(!productPart&&!['sender-setup','response-policy','imported-email','events-source','readiness','accessibility','triage','limitations','roles','move-in-guide','support-start','readable-times','rota-timeline','owner-faults','move-in','workspace-links','alert-run','unmatched-alerts'].includes(process.env.ONCALL_PRODUCT_JOURNEY))await import('./agent-door-browser.mjs');
