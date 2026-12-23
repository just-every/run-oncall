import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {localWorker,ownerDoor} from './worker.mjs'

export async function pagerDutyWorkspace() {
  const w=await localWorker({},{outboundLedger:true})
  const ok=(r,status=200)=>{assert.equal(r.status,status,r.value?.error??'Unexpected HTTP status');return r.value}
  try {
    const ownerName='Élodie Vale'
    const owner=await w.request('/api/setup',{name:ownerName,password:'synthetic-quay-owner-pass'})
    ok(owner)
    const read=async path=>ok(await w.request(path,undefined,owner.cookie))
    const door=ownerDoor(w,owner.cookie),call=(action,input)=>door.call('pagerduty',action,input)
    const bytes=await readFile('tests/fixtures/pagerduty-aster-quay.json'),source=JSON.parse(bytes)
    const ownerId=(await read('/api/state')).members.find(m=>m.name===ownerName).id
    const sourceOwner=source.users[0].users[0].id
    const peopleLinks={[sourceOwner]:ownerId}
    const viewer=ok(await w.request('/api/members',{name:'Reviewer',role:'viewer',password:'synthetic-quay-read-pass'},owner.cookie),201)
    const limited=await w.request('/api/login',{name:viewer.name,password:'synthetic-quay-read-pass'});ok(limited)
    const truncated=await door.preview('pagerduty',Buffer.from(JSON.stringify({users:[source.users[0]]})))
    assert.equal(truncated.status,400)
    assert.match(truncated.value.error,/pagination/)
    const mixed=ok(await door.preview('pagerduty',await readFile('tests/fixtures/pagerduty-account.json')))
    const incomplete=ok(await call('account-preview',{planId:mixed.planId,reviewedFingerprint:mixed.fingerprint}),400)
    assert.match(incomplete.error,/Incomplete PagerDuty users pagination/)
    ok(await call('discard',{planId:mixed.planId}))
    const broken=structuredClone(source);broken.users[0].users[1].id=broken.users[0].users[0].id
    assert.ok((await door.preview('pagerduty',Buffer.from(JSON.stringify(broken)))).status>=400)
    // The clock and roster used for adoption must match those the workspace actually serves.
    const privateScope=structuredClone(source)
    delete privateScope.teams[0].teams[0].default_role
    const restricted=ok(await door.preview('pagerduty',Buffer.from(JSON.stringify(privateScope))))
    const refused=await call('account-preview',{planId:restricted.planId,reviewedFingerprint:restricted.fingerprint})
    assert.equal(refused.status,400);assert.match(refused.value.error,/visibility is unknown/)
    ok(await call('discard',{planId:restricted.planId}))
    const shifted=structuredClone(source)
    shifted.schedules[3].schedule.schedule_layers[0].rotation_virtual_start='2026-11-01T00:00:30Z'
    const responder=shifted.schedules[2].schedule.final_schedule.rendered_schedule_entries[0].user.id
    shifted.users.flatMap(p=>p.users).find(u=>u.id===responder).invitation_sent=true
    const unsafe=ok(await door.preview('pagerduty',Buffer.from(JSON.stringify(shifted))))
    const gaps=ok(await call('account-preview',{planId:unsafe.planId,reviewedFingerprint:unsafe.fingerprint})).differences
    // A person PagerDuty still holds as invited cannot carry their coverage onto an active member.
    const uninvited=ok(await call('account-preview',{planId:unsafe.planId,reviewedFingerprint:unsafe.fingerprint,peopleLinks:{[responder]:ownerId}}),400)
    assert.ok(uninvited.error.includes(responder)&&uninvited.error.includes('has not accepted an invitation'))
    assert.ok(gaps.some(g=>g.id==='PRT0002'&&g.reason.includes('final coverage differs')))
    assert.ok(gaps.some(g=>g.id==='PRT0003'&&g.reason.includes('minute precision')))
    ok(await call('discard',{planId:unsafe.planId}))
    // The night half of a follow-the-sun rota runs past local midnight.
    const night=structuredClone(source),nights=night.schedules[2].schedule
    nights.schedule_layers[1].restrictions=[{type:'weekly_restriction',start_day_of_week:1,start_time_of_day:'21:00:00',duration_seconds:43200}]
    const [first,second]=nights.final_schedule.rendered_schedule_entries.filter((_,i)=>i!==1)
    nights.final_schedule.rendered_schedule_entries=[{...first,end:'2026-11-03T02:00:00Z'},
      {start:'2026-11-03T02:00:00Z',end:'2026-11-03T14:00:00Z',user:nights.schedule_layers[1].users[0].user},
      {...second,start:'2026-11-03T14:00:00Z'},nights.final_schedule.rendered_schedule_entries[3]]
    const overnight=ok(await door.preview('pagerduty',Buffer.from(JSON.stringify(night))))
    const carried=ok(await call('account-preview',{planId:overnight.planId,reviewedFingerprint:overnight.fingerprint}))
    assert.deepEqual(carried.differences.filter(d=>d.id==='PRT0002'&&d.kind==='schedules'&&d.field==='*'),[])
    assert.equal(carried.applied.schedules,4)
    ok(await call('discard',{planId:overnight.planId}))
    const plan=ok(await door.preview('pagerduty',bytes)),base={planId:plan.planId,reviewedFingerprint:plan.fingerprint}
    const unmatched=ok(await call('account-preview',base))
    const linked=ok(await call('account-preview',{...base,peopleLinks}))
    assert.equal(linked.source,plan.items.length)
    assert.equal(unmatched.people.find(p=>p.pagerdutyUserId===sourceOwner).member,null)
    assert.deepEqual(linked.people.find(p=>p.pagerdutyUserId===sourceOwner).member,{id:ownerId,name:ownerName})
    assert.equal(linked.applied.users,unmatched.applied.users-1)
    assert.ok(linked.differences.some(d=>d.kind==='notification_rules'&&d.reason.includes('Held until')))
    ok(await door.apply('pagerduty',plan))
    ok(await call('account-preview',base),409)
    assert.ok(ok(await call('reconcile',{planId:plan.planId})).ok)
    const before=await read('/api/state'),priorPaging=await read('/api/paging/state'),ledger=await w.outboundRequests()
    const preview=ok(await call('account-preview',{...base,peopleLinks}))
    const apply={...base,peopleLinks,workspaceFingerprint:preview.workspaceFingerprint}
    const badLink=ok(await call('account-adopt',{...apply,peopleLinks:{[sourceOwner]:'removed-member'}}),400)
    assert.ok(badLink.error.includes('removed-member')&&badLink.error.includes(sourceOwner))
    ok(await call('account-adopt',{...apply,peopleLinks:{}}),409)
    assert.deepEqual(await read('/api/state'),before)
    ok(await w.request('/api/operator/import/account-adopt',apply,owner.cookie,{'X-Import-Source':'pagerduty',Origin:'https://other.example.org'}),403)
    ok(await door.call('pagerduty','account-adopt',apply,null),401)
    ok(await door.call('pagerduty','account-adopt',apply,limited.cookie),403)
    const revoked=await w.request('/api/login',{name:ownerName,password:'synthetic-quay-owner-pass'});ok(revoked)
    ok(await w.request('/api/logout',{},revoked.cookie))
    ok(await door.call('pagerduty','account-adopt',apply,revoked.cookie),401)
    ok(await call('account-adopt',{...apply,workspaceFingerprint:'0'.repeat(64)}),409)
    w.sql("CREATE TRIGGER refuse_quay_member BEFORE INSERT ON oc_members WHEN NEW.id LIKE 'pagerduty:%' BEGIN SELECT RAISE(ABORT,'test rollback'); END")
    ok(await call('account-adopt',apply),503)
    assert.deepEqual(await read('/api/state'),before)
    assert.deepEqual(await read('/api/paging/state'),priorPaging)
    w.sql('DROP TRIGGER refuse_quay_member')
    const results=await Promise.all([call('account-adopt',apply),call('account-adopt',apply)])
    assert.equal(results.filter(r=>r.status===200&&r.value.alreadyAdopted===false).length,1)
    assert.ok(results.every(r=>r.status===200||r.status===409))
    const receipt=results.find(r=>r.value.alreadyAdopted===false).value
    assert.deepEqual(receipt.applied,{users:35,audit_records:1,teams:4,members:36,contact_methods:72,notification_rules:34,services:4,
      schedules:4,overrides:4,escalation_policies:4,maintenance_windows:4,incidents:12,log_entries:32,business_services:1,subscribers:5,relationships:1})
    assert.ok(receipt.differences.some(d=>d.kind==='log_entries'&&d.field==='contexts'))
    const inspected=ok(await call('account',{}))
    const personDetail=ok(await call('account',{planId:plan.planId,kind:'users',id:'PUS0002'})).detail
    assert.equal(inspected.records.length,plan.items.length)
    assert.deepEqual(personDetail.source,source.users[0].users[2])
    ok(await door.call('pagerduty','account',{},limited.cookie),403)
    w.sql("UPDATE sessions SET expires=0 WHERE member=(SELECT id FROM oc_members WHERE json_extract(data,'$.name')='Reviewer')")
    ok(await door.call('pagerduty','account-adopt',apply,limited.cookie),401)
    const state=await read('/api/state'),paging=await read('/api/paging/state'),status=(await read('/api/status')).services[0]
    const id=value=>value===sourceOwner?ownerId:'pagerduty:'+value
    const users=source.users.flatMap(page=>page.users)
    for(const u of users){
      const person=state.members.find(m=>m.id===id(u.id))
      assert.equal(person.active,!u.invitation_sent&&u.id!==users.at(-1).id)
      assert.equal(person.role,({user:'responder',admin:'admin',observer:'viewer'})[u.role])
      assert.equal(person.name,u===users[1]?u.name+' ('+u.id+')':u.name)
      assert.ok(state.teams.find(t=>t.id===id(u.teams[0].id)).members.includes(person.id))
    }
    // Count through the product's read APIs independently of the adoption receipt.
    const imported=rows=>rows.filter(row=>row.id.startsWith('pagerduty:'))
    const expected=plan.counts.byKind
    for(const [kind,rows] of Object.entries({users:state.members,teams:state.teams,services:state.services,
      incidents:state.incidents,schedules:paging.schedules,escalation_policies:paging.policies,maintenance_windows:state.policies})){
      assert.equal(imported(rows).length,expected[kind]-(kind==='users'?1:0),kind)
    }
    assert.equal(imported(state.teams).flatMap(t=>t.members).length,expected.members)
    assert.equal(imported(paging.schedules).flatMap(s=>s.overrides).length,expected.overrides)
    assert.equal(imported(state.incidents).flatMap(i=>i.timeline).length,expected.log_entries)
    assert.equal(status.subscriptions.length,expected.subscribers)
    assert.equal(status.supporting.length,expected.relationships)
    assert.equal((await read('/api/status')).services.filter(s=>s.id.startsWith('pagerduty:')).length,expected.business_services)
    assert.equal((await read('/api/move-in/objects')).filter(r=>r.targetKind==='integration').length,expected.integrations)
    let contacts=0,rules=0
    assert.ok(!state.members.some(m=>m.id==='pagerduty:'+sourceOwner||m.name===ownerName+' ('+sourceOwner+')'))
    const retainedOwner=(await read('/api/move-in/objects')).find(row=>row.targetKind==='user'&&row.value.sourceId===sourceOwner)
    assert.equal(retainedOwner.value.adopted.memberId,ownerId)
    const ownerRules=await read('/api/members/'+ownerId+'/notification-rules')
    assert.ok(ownerRules.rules.length)
    for(const member of [state.members.find(m=>m.id===ownerId),...imported(state.members)]){
      const saved=await read('/api/members/'+member.id+'/notification-rules')
      assert.ok(saved.rules.every(rule=>rule.enabled===false))
      contacts+=saved.contacts.length;rules+=saved.rules.length
    }
    assert.equal(contacts,expected.contact_methods)
    const retainedRules=new Set(receipt.differences.filter(d=>d.kind==='notification_rules'&&d.field==='*').map(d=>d.id))
    assert.equal(rules+retainedRules.size,expected.notification_rules)
    assert.equal(status.subscriptions.filter(s=>s.active).length,4)
    assert.ok(status.subscriptions.find(s=>s.member===id(users[2].id)).active)
    assert.equal(status.subscriptions.find(s=>s.member===id(users.at(-1).id)).active,false)
    assert.ok(!status.subscriptions.some(s=>s.member===id(users[4].id)))
    const rota=paging.schedules.find(s=>s.id===id('PRT0002')),layer=source.schedules[2].schedule.schedule_layers[1]
    assert.equal(rota.timezone,'America/New_York');assert.equal(rota.layers[0].name,layer.name)
    assert.deepEqual(rota.layers[0].weekdays,[1]);assert.equal(rota.layers[0].startHour,9);assert.equal(rota.layers[0].endHour,17)
    assert.deepEqual(rota.layers[0].rotation.members,layer.users.map(p=>id(p.user.id)))
    const previewAt=async at=>ok(await w.request('/api/paging/preview',{scheduleId:rota.id,from:Date.parse(at),to:Date.parse(at)+60000},owner.cookie))[0].primary
    // New York has moved back to EST. Its Monday 09:00 layer starts at
    // 14:00 UTC. The underlying seven-day turn still changes at 00:00 UTC.
    assert.equal(await previewAt('2026-11-02T13:59:00Z'),id('PUS0004'))
    assert.equal(await previewAt('2026-11-02T14:00:00Z'),id('PUS0020'))
    assert.equal(await previewAt('2026-11-02T22:00:00Z'),id('PUS0004'))
    assert.equal(await previewAt('2026-11-08T00:00:00Z'),id('PUS0008'))
    assert.equal(await previewAt('2026-12-02T01:00:00Z'),id('PUS0025'))
    assert.equal(rota.overrides[0].member,id(source.overrides[2].overrides[0].user.id))
    const prefs=await read('/api/members/'+id('PUS0003')+'/notification-rules')
    const rawContact=source.contact_methods[3].contact_methods[1], rawRule=source.notification_rules[3].notification_rules[0]
    assert.deepEqual(prefs.contacts[1],{id:rawContact.id,type:'sms',label:rawContact.label,address:rawContact.address,countryCode:rawContact.country_code})
    assert.deepEqual(prefs.rules,[{id:rawRule.id,contact:rawContact.id,urgency:rawRule.urgency,delayMinutes:rawRule.start_delay_in_minutes,enabled:false}])
    assert.deepEqual(await read('/api/members/'+id(users.at(-1).id)+'/notification-rules').then(r=>r.rules),[])
    const incident=state.incidents.find(i=>i.id===id('PIC0000')),logs=source.log_entries[0].log_entries
    assert.equal(incident.title,source.incidents[0].incidents[0].title)
    assert.equal(incident.state,'declared');assert.equal(incident.timeline[1].text,logs[0].note)
    assert.equal(incident.timeline[1].actor,id(logs[0].agent.id));assert.equal(incident.timeline[1].at,logs[0].created_at)
    assert.equal(paging.policies.find(p=>p.scheduleId===rota.id).primaryWaitSeconds,420)
    const maintenance=state.policies.find(p=>p.service===rota.service)
    assert.equal(maintenance.reason,source.maintenance_windows[0].maintenance_windows[2].description)
    assert.deepEqual(maintenance.suppressionWindow,{start:'2026-12-05T03:00:00.000Z',end:'2026-12-05T04:30:00.000Z'})
    assert.equal(paging.jobs.length,priorPaging.jobs.length);assert.equal(paging.receipts.length,priorPaging.receipts.length)
    assert.equal(status.notices.length,0);assert.deepEqual(await w.outboundRequests(),ledger)
    await w.stop();await w.start()
    const repeat=ok(await door.preview('pagerduty',bytes));assert.equal(repeat.planId,plan.planId)
    assert.ok(ok(await call('account-adopt',apply)).alreadyAdopted)
    assert.deepEqual(await read('/api/state'),state);assert.deepEqual(await read('/api/paging/state'),paging)
    ok(await call('undo',{planId:plan.planId}),409)
    // Provision a separate local sign-in only after measuring adoption and replay.
    // The subscriber can see their own existing subscription on first sign-in.
    const subscriber=users[2],password='synthetic-local-member-password'
    ok(await w.request('/api/login',{name:subscriber.name,password}),401)
    ok(await w.request('/api/password',{member:id(subscriber.id),password},owner.cookie))
    const signedIn=await w.request('/api/login',{name:subscriber.name,password});ok(signedIn)
    const prefsPath='/api/members/'+id(subscriber.id)+'/notification-rules'
    const ownPrefs=await read(prefsPath)
    const enable={revision:ownPrefs.revision,contacts:ownPrefs.contacts,rules:ownPrefs.rules.map((rule,index)=>index===0?{...rule,enabled:true}:rule)}
    assert.ok(enable.rules.length)
    ok(await w.request(prefsPath,enable,owner.cookie),403)
    assert.equal(ok(await w.request(prefsPath,enable,signedIn.cookie)).rules[0].enabled,true)
    const ownStatus=ok(await w.request('/api/status',undefined,signedIn.cookie)).services[0]
    assert.equal(ownStatus.subscription.member,id(subscriber.id))
    assert.equal(ownStatus.subscription.active,true)
    ok(await w.request('/api/password',{member:id(users.at(-1).id),password},owner.cookie),400)
    ok(await w.request('/api/status'),401)
    // The imported window is over, so an alarm belongs to the rota and never to the window's author.
    const routing_key='synthetic-quay-monitor-'.padEnd(40,'0')
    ok(await w.request('/api/intake/sources',{id:'quay-monitor',name:'Quay monitor',provider:'pagerduty',service:rota.service,key:routing_key,revision:0},owner.cookie),201)
    const duty=await previewAt(new Date().toISOString())
    ok(await w.request('/v2/enqueue',{routing_key,event_action:'trigger',dedup_key:'quay-link',payload:{summary:'Quay link down',source:'monitor',severity:'critical'}}),202)
    const alarm=(await read('/api/state')).alerts.find(row=>row.key==='quay-link')
    assert.ok(duty);assert.notEqual(duty,maintenance.owner)
    assert.deepEqual([alarm.owner,alarm.suppressed],[duty,false])
    console.log('PagerDuty workspace adoption passed: native records, active and inactive subscriptions, transactional rollback, concurrency, replay, no outbound requests')
  }finally{await w.close()}
  await directoryAdoption()
  await mixedPolicyAdoption()
  await accountInputReview()
  await adoptedCatchup()
  await retainedScheduleAccount()
  await accountActivityReadback()
  await directoryErasure()
}
// REST and SCIM identify people in different namespaces. Exercise the join
// through the public file door, including an ambiguous address and a nonmember.
async function directoryAdoption() {
  const w=await localWorker({},{outboundLedger:true})
  try {
    const owner=await w.request('/api/setup',{name:'Directory owner',password:'synthetic-directory-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie)
    const source=JSON.parse(await readFile('tests/fixtures/pagerduty-aster-quay.json'))
    const users=source.users[0].users.slice(0,5).map(({id,name,email,role,type})=>({id,name,email,role,type,invitation_sent:false}))
    const directory=(index,active,suffix='')=>({id:'dir-'+index+suffix,userName:users[index].email.toUpperCase(),active})
    const resources=[directory(0,true),directory(1,false),directory(2,true),directory(2,false,'b'),directory(4,true)]
    const service=source.services[0].services[0],team=source.teams[0].teams[0]
    const subscribers=users.slice(0,4).map(user=>({subscriber_id:user.id,subscriber_type:'user'}))
    const sample={users:{users},scim_users:{Resources:resources,totalResults:resources.length,startIndex:1,itemsPerPage:resources.length},
      teams:{teams:[team]},services:{services:[{id:service.id,name:service.name,type:'service'}]},
      audit_records:source.audit_records,business_services:source.business_services,relationships:source.relationships,subscribers:{subscribers},
      _bindings:subscribers.map((_,i)=>({pointer:'/subscribers/subscribers/'+i,parentKind:'business_services',parentId:'PBS0001'}))}
    const plan=await door.preview('pagerduty',Buffer.from(JSON.stringify(sample)))
    assert.equal(plan.status,200,plan.value.error)
    const base={planId:plan.value.planId,reviewedFingerprint:plan.value.fingerprint}
    const call=async(action,input)=>{const r=await door.call('pagerduty',action,input);assert.equal(r.status,200,r.value.error);return r.value}
    assert.equal((await door.apply('pagerduty',plan.value)).status,200)
    assert.ok((await call('reconcile',{planId:base.planId})).ok)
    const preview=await call('account-preview',base)
    const result=await call('account-adopt',{...base,workspaceFingerprint:preview.workspaceFingerprint})
    assert.equal(result.applied.users,5)
    assert.ok(result.differences.some(d=>d.kind==='audit_records'&&d.reason.includes('former user')))
    const {members}= (await w.request('/api/state',undefined,owner.cookie)).value
    const {subscriptions}=(await w.request('/api/status',undefined,owner.cookie)).value.services[0]
    for(const [index,user] of users.entries()){
      const id='pagerduty:'+user.id,active=index===0||index===4
      assert.equal(members.find(m=>m.id===id).active,active)
      assert.equal(subscriptions.find(s=>s.member===id)?.active,index===4?undefined:active)
    }
    assert.equal((await w.outboundRequests()).length,0)
  }finally{await w.close()}
}
// A policy that pages a rota and then a person stays out by name. The rest of the account comes in.
async function mixedPolicyAdoption() {
  const w=await localWorker({},{outboundLedger:true})
  try {
    const owner=await w.request('/api/setup',{name:'Mixed owner',password:'synthetic-mixed-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie)
    const call=async(action,input)=>{const r=await door.call('pagerduty',action,input);assert.equal(r.status,200,r.value.error);return r.value}
    const full=JSON.parse(await readFile('tests/fixtures/pagerduty-aster-quay.json'))
    const schedules=full.schedules.slice(0,2),rotas=schedules.map(page=>page.schedule),onRota=JSON.stringify(rotas)
    const escalation_policies=full.escalation_policies.flatMap(page=>page.escalation_policies).filter(p=>rotas.some(r=>r.id===p.escalation_rules[0].targets[0].id))
    const services=full.services.flatMap(page=>page.services).filter(s=>escalation_policies.some(p=>p.id===s.escalation_policy.id)).map(({teams,integrations,...service})=>service)
    const users=full.users.flatMap(page=>page.users).filter(u=>onRota.includes('"'+u.id+'"')).map(({id,name,email,role,type})=>({id,name,email,role,type,invitation_sent:false}))
    const source={users:{users},services:{services},schedules,escalation_policies:{escalation_policies}}
    const [policy]=escalation_policies,covered=services.filter(service=>service.escalation_policy.id===policy.id)
    policy.num_loops=1
    policy.services=covered.map(service=>({type:'service_reference',id:service.id}))
    policy.escalation_rules.push({id:'PERMIXED',escalation_delay_in_minutes:10,targets:[{type:'user_reference',id:'PUS0002'}]})
    const plan=await door.preview('pagerduty',Buffer.from(JSON.stringify(source)))
    assert.equal(plan.status,200,plan.value.error)
    const base={planId:plan.value.planId,reviewedFingerprint:plan.value.fingerprint}
    assert.equal((await door.apply('pagerduty',plan.value)).status,200)
    assert.ok((await call('reconcile',{planId:base.planId})).ok)
    const preview=await call('account-preview',base)
    const {applied,differences}=await call('account-adopt',{...base,workspaceFingerprint:preview.workspaceFingerprint})
    assert.deepEqual(applied,{users:users.length,services:services.length,schedules:2,escalation_policies:1})
    const [refused,...others]=differences.filter(d=>d.kind==='escalation_policies'&&d.field==='*')
    assert.equal(others.length,0);assert.equal(refused.id,policy.id)
    for(const words of [policy.name,covered[0].name,'a rota and a named person','Different backup order'])assert.ok(refused.reason.includes(words),words)
    const paging=(await w.request('/api/paging/state',undefined,owner.cookie)).value,service='pagerduty:'+covered[0].id
    assert.ok(!paging.policies.some(p=>p.service===service))
    // By hand: the person becomes the backup of that rota, and the service gets its own waits.
    const rota=paging.schedules.find(s=>(s.services??[s.service]).includes(service)),from=Date.now(),to=from+86_400_000
    const post=async(path,input)=>{const r=await w.request(path,input,owner.cookie);assert.equal(r.status,200,r.value.error);return r.value}
    const schedule={...rota,backup:{...rota.backup,members:['pagerduty:PUS0002']}},path='/api/schedules/'+encodeURIComponent(rota.id)
    const review=await post(path+'/review',{schedule,from,to})
    await post(path+'/apply',{schedule,from,to,digest:review.digest,confirmed:true})
    const saved=await post('/api/paging/policies',{service,scheduleId:rota.id,secondStep:'backup',revision:0,primaryWaitSeconds:300,backupWaitSeconds:600,retrySeconds:10,maxAttempts:1})
    assert.deepEqual([saved.service,saved.secondStep],[service,'backup'])
    assert.equal((await w.outboundRequests()).length,0)
  }finally{await w.close()}
}
// Check source evidence that two independently collected endpoint responses disagree on.
export async function accountInputReview() {
  const w=await localWorker({},{outboundLedger:true})
  try {
    const owner=await w.request('/api/setup',{name:'Review owner',password:'synthetic-review-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie),raw=JSON.parse(await readFile('tests/fixtures/pagerduty-aster-quay.json'))
    const {id,name,email,role,type}=raw.users[0].users[0]
    const user={id,name,email,role,type,invitation_sent:false}
    const team=raw.teams[0].teams[0],teamRef={type:'team_reference',id:team.id}
    const before=(await w.request('/api/state',undefined,owner.cookie)).value
    async function adoptionResponse(file) {
      const staged=await door.preview('pagerduty',JSON.stringify(file))
      assert.equal(staged.status,200,staged.value.error)
      const {planId,fingerprint}=staged.value
      const review=await door.call('pagerduty','account-preview',{planId,reviewedFingerprint:fingerprint})
      assert.equal((await door.call('pagerduty','discard',{planId})).status,200)
      return review
    }
    const memberships=async (teams,members)=>adoptionResponse({
      users:{users:[{...user,teams}]},teams:{teams:[team]},
      members:{members,limit:25,offset:0,more:false,total:members.length},
      _bindings:[{pointer:'/members',parentKind:'teams',parentId:team.id}],
    })
    const empty=await memberships([teamRef],[])
    const extra=await memberships([],[{user:{type:'user_reference',id},role:'manager'}])
    // A terminal page for another schedule cannot finish the first schedule's override list.
    const override=(scheduleId,n,more)=>({schedule_id:scheduleId,limit:1,offset:0,more,
      overrides:[{id:'PO'+n,user:{id,type:'user_reference'},start:'2026-12-01T00:00:00Z',end:'2026-12-02T00:00:00Z'}]})
    const scoped=await adoptionResponse({users:{users:[user]},overrides:[override('PS1',1,true),override('PS2',2,false)]})
    const chunks=()=>w.sql('SELECT count(*) AS n FROM ik_door_chunks')[0].n
    const beforeSuffix=chunks()
    const suffix=await door.preview('pagerduty',JSON.stringify({users:{users:[user]},audit_records:{records:[
      {id:'history',action:'update',method:{type:'token',truncated_token:'fixture-only'}}]}}))
    assert.deepEqual({emptyRoster:empty.status,explicitNonmember:extra.status,partialOverrides:scoped.status,auditCredential:suffix.status},
      {emptyRoster:400,explicitNonmember:400,partialOverrides:400,auditCredential:400})
    for(const result of [empty,extra])assert.match(result.value.error,/team membership/i)
    assert.match(scoped.value.error,/overrides pagination/i)
    assert.match(suffix.value.error,/truncated_token/)
    assert.equal(chunks(),beforeSuffix,'refused audit credentials leave no saved file chunks')
    assert.deepEqual((await w.request('/api/state',undefined,owner.cookie)).value,before)
    assert.deepEqual(await w.outboundRequests(),[])
  }finally{await w.close()}
}

export async function adoptedCatchup() {
  const w=await localWorker({},{outboundLedger:true})
  try {
    const owner=await w.request('/api/setup',{name:'Catch-up owner',password:'synthetic-catchup-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie)
    const file={users:{users:[{id:'PU1',type:'user',role:'user',name:'River',email:'river@example.org',invitation_sent:false}]}}
    async function stage(input) {
      const plan=await door.preview('pagerduty',JSON.stringify(input))
      assert.equal(plan.status,200,plan.value.error)
      assert.equal((await door.apply('pagerduty',plan.value)).status,200)
      const check=await door.call('pagerduty','reconcile',{planId:plan.value.planId})
      assert.equal(check.value.ok,true)
      return {planId:plan.value.planId,reviewedFingerprint:plan.value.fingerprint}
    }
    await stage(file)
    const head=await stage({...file,services:{services:[{id:'PS1',name:'Dock',type:'service'}]}})
    const preview=await door.call('pagerduty','account-preview',head)
    assert.equal(preview.status,200,preview.value.error)
    const adopted=await door.call('pagerduty','account-adopt',{...head,workspaceFingerprint:preview.value.workspaceFingerprint})
    assert.equal(adopted.status,200,adopted.value.error)
    const password='synthetic-second-admin-pass'
    const other=await w.request('/api/members',{name:'Second reviewer',role:'admin',password},owner.cookie)
    assert.equal(other.status,201)
    const reviewer=await w.request('/api/login',{name:'Second reviewer',password})
    assert.equal(reviewer.status,200)
    // The custody check precedes lookup even for a record that doesn't exist.
    const privateRead=await door.call('pagerduty','account',{planId:head.planId,kind:'users',id:'absent'},reviewer.cookie)
    assert.equal(privateRead.status,403,'the other administrator has journal check access only')
    const inventory=await w.request('/api/move-in/objects',undefined,owner.cookie)
    const member=inventory.value.find(row=>row.targetId==='river@example.org')
    const undo=await door.undo('pagerduty',head.planId)
    assert.deepEqual({link:member?.value.adopted?.memberId,undo:undo.status},{link:'pagerduty:PU1',undo:409})
    assert.equal((await door.call('pagerduty','account',{})).value.planId,head.planId)
    assert.deepEqual(await w.outboundRequests(),[])
  }finally{await w.close()}
}
// The schedule-only catch-up arrives after verification but before first adoption.
export async function retainedScheduleAccount() {
  const list=(n,fn)=>Array.from({length:n},(_,i)=>fn(i))
  const ref=(kind,id)=>({type:kind+'_reference',id})
  const users=list(2,i=>({id:'PU'+i,type:'user',name:'Test User '+i,email:'test'+i+'@example.invalid',
    role:'user',invitation_sent:false,
    contact_methods:list(4,j=>ref('email_contact_method','PC'+i+j)),
    notification_rules:list(10-i,j=>ref('assignment_notification_rule','PN'+i+j))}))
  const contact_methods=users.flatMap(u=>u.contact_methods.map(({id})=>({id,type:'email_contact_method',
    label:'Mail '+id,address:id+'@example.invalid',enabled:true})))
  const notification_rules=users.flatMap(u=>u.notification_rules.map(({id},j)=>({id,
    type:'assignment_notification_rule',contact_method:u.contact_methods[j%4],urgency:'high',start_delay_in_minutes:j})))
  const services=list(6,i=>({id:'PS'+i,type:'service',name:'Service '+i,escalation_policy:ref('escalation_policy','PE'+i%2),
    integrations:(i===0?[0,6]:[i]).map(j=>({type:'vendor_inbound_integration',id:'PI'+j,
      service:ref('service','PS'+i),name:'Shared label'}))}))
  const escalation_policies=list(2,i=>({id:'PE'+i,type:'escalation_policy',name:'Policy '+i,num_loops:0,
    services:services.filter(s=>s.escalation_policy.id==='PE'+i).map(s=>ref('service',s.id)),
    escalation_rules:[{id:'PL'+i,escalation_delay_in_minutes:5,targets:[ref('user','PU'+i)]}]}))
  const account={users:{users},contact_methods:{contact_methods},notification_rules:{notification_rules},
    services:{services},escalation_policies:{escalation_policies}}
  const start='2026-11-01T00:00:00Z'
  const schedule={type:'schedule',id:'PR0',name:'Example rota',time_zone:'UTC',
    schedule_layers:[{id:'LY0',name:'Day',start,end:null,rotation_virtual_start:start,rotation_turn_length_seconds:86400,
      users:users.map(u=>({user:ref('user',u.id)})),restrictions:[]}]}
  await adoptAfterSchedule(account,{schedules:{schedule}})
  // The layer schedule stays in the journal. A v3 shift also creates a paused native target.
  const [shift]=JSON.parse(await readFile('tests/fixtures/pagerduty-schedules-v3.json')).schedules_v3
  await adoptAfterSchedule(account,{schedules_v3:[shift]})
}

async function adoptAfterSchedule(account,extra) {
  const w=await localWorker({},{outboundLedger:true})
  try {
    const owner=await w.request('/api/setup',{name:'Import owner',password:'synthetic-import-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie)
    const call=(action,args)=>door.call('pagerduty',action,args)
    async function checked(file,counts) {
      const {value:plan}=await door.preview('pagerduty',JSON.stringify(file))
      assert.deepEqual(plan.counts.byKind,counts)
      assert.equal((await door.apply('pagerduty',plan)).value.job.state,'completed')
      assert.equal((await call('reconcile',{planId:plan.planId})).value.ok,true)
      return plan
    }
    const first=await checked(account,{users:2,contact_methods:8,notification_rules:19,escalation_policies:2,services:6,integrations:7})
    const before=await call('account-preview',{planId:first.planId,reviewedFingerprint:first.fingerprint,peopleLinks:{}})
    assert.equal(before.status,200,before.value.error)
    assert.ok(before.value.workspaceFingerprint)
    const head=await checked(extra,extra.schedules_v3?{schedules_v3:1}:{schedules:1})
    await w.stop()
    await w.start()
    const jobs=await w.request('/api/move-in/jobs?vendor=pagerduty',undefined,owner.cookie)
    assert.equal(jobs.value.length,2)
    for(const [job,plan,total] of [[jobs.value[0],head,1],[jobs.value[1],first,44]]) {
      assert.equal(job.state,'completed')
      assert.ok(!job.checkOnly&&!job.needsCheck&&!job.checkUnavailable)
      assert.deepEqual([job.door.planId,job.door.fingerprint,job.total],[plan.planId,plan.fingerprint,total])
    }
    const original=jobs.value[1].door
    const input={planId:original.planId,reviewedFingerprint:original.fingerprint,peopleLinks:{}}
    const objects=async()=>(await w.request('/api/move-in/objects',undefined,owner.cookie)).value
    const links=async()=>(await objects()).filter(r=>r.targetKind==='user').map(r=>r.value.adopted?.memberId).sort()
    assert.deepEqual(await links(),[undefined,undefined])
    const schedule=async()=>(await objects()).find(row=>row.targetKind==='pagerduty_schedule_v3')
    const paused=await schedule()
    if(extra.schedules_v3)assert.equal(paused.value.paused,true)
    assert.equal((await call('account',{})).value.planId,head.planId)
    const {status,value:review}=await call('account-preview',input)
    assert.equal(status,200,review.error)
    assert.equal(review.source,44)
    assert.equal(review.retained.headPlanId,head.planId)
    assert.equal(review.retained.headFingerprint,head.fingerprint)
    assert.equal(review.retained.integrations.length,7)
    assert.equal((await door.undo('pagerduty',input.planId)).status,409)
    assert.equal((await call('account-adopt',{...input,workspaceFingerprint:before.value.workspaceFingerprint})).status,409)
    const receipt=await call('account-adopt',{...input,peopleLinks:review.peopleLinks,workspaceFingerprint:review.workspaceFingerprint})
    assert.equal(receipt.status,200,receipt.value.error)
    assert.equal(receipt.value.alreadyAdopted,false)
    assert.deepEqual(await links(),['pagerduty:PU0','pagerduty:PU1'])
    assert.deepEqual(await schedule(),paused)
    assert.equal((await call('account',{})).value.planId,head.planId)
    assert.equal((await door.undo('pagerduty',head.planId)).value.job.state,'undone')
    assert.equal((await door.undo('pagerduty',input.planId)).status,409)
    assert.deepEqual(await w.outboundRequests(),[])
  } finally { await w.close() }
}

export async function accountActivityReadback() {
  const w=await localWorker({},{outboundLedger:true})
  try {
    const owner=await w.request('/api/setup',{name:'Activity owner',password:'synthetic-activity-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie),raw=JSON.parse(await readFile('tests/fixtures/pagerduty-aster-quay.json'))
    const users=raw.users[0].users.slice(0,4).map(({id,name,email,role,type},i)=>({id,name,email,role,type,invitation_sent:i===2}))
    const service={id:'PBS1',name:'Transit',type:'business_service'}
    const file={users:{users},business_services:{business_services:[service]},
      audit_records:{records:[{id:'AUD1',action:'delete',root_resource:{id:users[1].id,type:'user_reference'}}]},
      subscribers:{subscribers:[{subscriber_id:users[0].id,subscriber_type:'user'}],limit:25,offset:0,more:false,total:1},
      _bindings:[{pointer:'/subscribers/subscribers/0',parentKind:'business_services',parentId:service.id}]}
    async function readback(input) {
      const plan=await door.preview('pagerduty',JSON.stringify(input))
      assert.equal(plan.status,200,plan.value.error)
      assert.equal((await door.apply('pagerduty',plan.value)).status,200)
      const {planId}=plan.value
      const objects=(await w.request('/api/move-in/objects',undefined,owner.cookie)).value
      const people=[]
      for(const user of users){
        const detail=await door.call('pagerduty','account',{planId,kind:'users',id:user.id})
        assert.equal(detail.status,200)
        const paused=objects.find(r=>r.targetKind==='user' && r.targetId===user.email)
        people.push([detail.value.detail.activity.state,paused.value.sourceActivity,detail.value.detail.subscriptions[0]?.state])
      }
      return people
    }
    const rest=await readback(file)
    const directory=await readback({...file,scim_users:{Resources:users.map(u=>({id:'directory-'+u.id,userName:u.email,active:true})),
      startIndex:1,totalResults:users.length,itemsPerPage:users.length}})
    const expected=users.map((_,i)=>[i===1||i===2?'inactive':'active',i===1||i===2?'inactive':'active',i===0?'subscribed':'not listed'])
    assert.deepEqual({rest,directory},{rest:expected,directory:expected})
    assert.deepEqual(await w.outboundRequests(),[])
  }finally{await w.close()}
}
export async function directoryErasure() {
  const w=await localWorker()
  try {
    const owner=await w.request('/api/setup',{name:'Archive owner',password:'synthetic-erasure-owner-pass'})
    assert.equal(owner.status,200)
    const door=ownerDoor(w,owner.cookie)
    const users=['North','South'].map((name,i)=>({id:'PU'+i,type:'user',name,email:name.toLowerCase()+'@example.org',role:'user',invitation_sent:false}))
    // The provisioning directory happens to use the other person's REST ID.
    const directory={id:users[1].id,userName:users[0].email,active:true}
    const file={users:{users},scim_users:{Resources:[directory],totalResults:1,startIndex:1,itemsPerPage:1},
      business_services:{business_services:[{id:'PB1',type:'business_service',name:'Harbour'}]},
      subscribers:{subscribers:users.map(u=>({subscriber_type:'user',subscriber_id:u.id})),limit:25,offset:0,more:false,total:2},
      _bindings:[{pointer:'/subscribers',parentKind:'business_services',parentId:'PB1'}]}
    const plan=await door.preview('pagerduty',JSON.stringify(file))
    assert.equal(plan.status,200,plan.value.error)
    assert.equal((await door.apply('pagerduty',plan.value)).status,200)
    const retained=()=>w.sql(`SELECT json_extract(e.value,'$.source.kind') AS kind,json_extract(e.value,'$.source.sourceId') AS id
      FROM ik_jobs j,json_each(j.plan_json,'$.entries') e WHERE json_extract(e.value,'$.erased') IS NOT 1 ORDER BY kind,id`)
    const before=retained()
    assert.equal(before.length,6)
    const erased=await w.request('/api/move-in/erase',{email:users[0].email,confirmation:'erase '+users[0].email},owner.cookie)
    assert.equal(erased.status,200,erased.value.error)
    assert.deepEqual(retained(),before.filter(r=>r.kind==='business_services'||r.kind==='users'&&r.id===users[1].id||
      r.kind==='subscribers'&&r.id==='PB1:user:'+users[1].id))
  }finally{await w.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await pagerDutyWorkspace()
