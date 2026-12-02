import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {localWorker,ownerDoor} from './worker.mjs'

export async function pagerDutyWorkspace() {
  const w=await localWorker({},{outboundLedger:true})
  const ok=(r,status=200)=>{assert.equal(r.status,status,r.value?.error??'Unexpected HTTP status');return r.value}
  try {
    const owner=await w.request('/api/setup',{name:'Quay owner',password:'synthetic-quay-owner-pass'})
    ok(owner)
    const read=async path=>ok(await w.request(path,undefined,owner.cookie))
    const door=ownerDoor(w,owner.cookie),call=(action,input)=>door.call('pagerduty',action,input)
    const bytes=await readFile('tests/fixtures/pagerduty-aster-quay.json'),source=JSON.parse(bytes)
    const viewer=ok(await w.request('/api/members',{name:'Reviewer',role:'viewer',password:'synthetic-quay-read-pass'},owner.cookie),201)
    const limited=await w.request('/api/login',{name:viewer.name,password:'synthetic-quay-read-pass'});ok(limited)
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
    assert.ok(gaps.some(g=>g.id==='PRT0002'&&g.reason.includes('final coverage differs')))
    assert.ok(gaps.some(g=>g.id==='PRT0003'&&g.reason.includes('minute precision')))
    ok(await call('discard',{planId:unsafe.planId}))
    const plan=ok(await door.preview('pagerduty',bytes)),base={planId:plan.planId,reviewedFingerprint:plan.fingerprint}
    assert.equal(ok(await call('account-preview',base)).source,plan.items.length)
    ok(await door.apply('pagerduty',plan))
    ok(await call('account-preview',base),409)
    assert.ok(ok(await call('reconcile',{planId:plan.planId})).ok)
    const before=await read('/api/state'),priorPaging=await read('/api/paging/state'),ledger=await w.outboundRequests()
    const preview=ok(await call('account-preview',base)),apply={...base,workspaceFingerprint:preview.workspaceFingerprint}
    assert.deepEqual(await read('/api/state'),before)
    ok(await door.call('pagerduty','account-adopt',apply,null),401)
    ok(await door.call('pagerduty','account-adopt',apply,limited.cookie),403)
    const revoked=await w.request('/api/login',{name:'Quay owner',password:'synthetic-quay-owner-pass'});ok(revoked)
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
    assert.deepEqual(receipt.applied,{users:36,audit_records:1,teams:4,members:36,contact_methods:72,notification_rules:34,services:4,
      schedules:4,overrides:4,escalation_policies:4,maintenance_windows:4,incidents:12,log_entries:32,business_services:1,subscribers:5,relationships:1})
    assert.ok(receipt.differences.some(d=>d.kind==='log_entries'&&d.field==='contexts'))
    const inspected=ok(await call('account-records',{...base,kind:'users',id:'PUS0002'}))
    assert.equal(inspected.records.length,plan.items.length)
    assert.ok(inspected.fields.some(f=>f.field==='time_zone'&&f.value===source.users[0].users[2].time_zone))
    ok(await door.call('pagerduty','account-records',base,limited.cookie),403)
    w.sql("UPDATE sessions SET expires=0 WHERE member=(SELECT id FROM oc_members WHERE json_extract(data,'$.name')='Reviewer')")
    ok(await door.call('pagerduty','account-adopt',apply,limited.cookie),401)
    const state=await read('/api/state'),paging=await read('/api/paging/state'),status=(await read('/api/status')).services[0]
    const id=value=>'pagerduty:'+value
    const users=source.users.flatMap(page=>page.users)
    for(const u of users){
      const person=state.members.find(m=>m.id===id(u.id))
      assert.equal(person.active,!u.invitation_sent&&u.id!==users.at(-1).id)
      assert.equal(person.role,({user:'responder',admin:'admin',observer:'viewer'})[u.role])
      assert.equal(person.name,u===users[1]?u.name+' ('+u.id+')':u.name)
      assert.ok(state.teams.find(t=>t.id===id(u.teams[0].id)).members.includes(person.id))
    }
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
    assert.deepEqual(prefs.rules,[{id:rawRule.id,contact:rawContact.id,urgency:rawRule.urgency,delayMinutes:rawRule.start_delay_in_minutes}])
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
    console.log('PagerDuty workspace adoption passed: native records, active and inactive subscriptions, transactional rollback, concurrency, replay, no outbound requests')
  }finally{await w.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await pagerDutyWorkspace()
