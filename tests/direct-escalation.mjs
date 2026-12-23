import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {automationRuntime,ownerDoor} from './worker.mjs'

const reference=(type,id)=>({type:type+'_reference',id})
// PagerDuty's API names Responder limited_user. Tori is level 2 only, so adoption depends on that role.
const people=['Jules','Tori','Leah'].map((name,i)=>({id:'PU'+i,name,email:name.toLowerCase()+'@example.invalid',role:i===1?'limited_user':'user',type:'user',invitation_sent:false}))
const services=['Search','Billing','Registry','Edge','Directory'].map((name,i)=>({id:'PS'+i,name,type:'service',escalation_policy:reference('escalation_policy','PE1')}))
export function directAccount(repeats=0){
  const policy={type:'escalation_policy',id:'PE1',name:'Central response',num_loops:repeats,
    services:services.map(s=>reference('service',s.id)),escalation_rules:[
      {id:'LR0',escalation_delay_in_minutes:4,targets:[reference('user','PU0')]},
      {id:'LR1',escalation_delay_in_minutes:12,targets:['PU1','PU0','PU2'].map(id=>reference('user',id))},
    ]}
  return structuredClone({users:{users:people},services:{services},escalation_policies:{escalation_policy:policy}})
}

export async function directEscalation(){
  const clock=Date.now(),token=randomUUID(),key=randomUUID(),relay='https://relay.example.invalid/api/managed-mail/send'
  const links=[], deliveries=[],texts=[],textRelay='https://relay.example.invalid/api/managed-mail/text'
  const w=await automationRuntime(async request=>{
    if(request.method!=='POST'||request.headers.get('authorization')!=='Bearer '+key)return new Response(null,{status:403})
    if(request.url===textRelay){
      texts.push(await request.json())
      return Response.json({code:'managed_text_limited'},{status:429,headers:{'Retry-After':'421'}})
    }
    if(request.url===new URL('reach',relay).href){const {to}=await request.json();return Response.json({reachable:people.some(p=>p.email===to)})}
    if(request.url!==relay)return new Response(null,{status:403})
    const {to,text}=await request.json()
    if(text.includes('/email-choice#'))links.push({to,link:new URL(text.split('\n').at(-1))})
    else deliveries.push({to,text})
    return Response.json({queued:true,accepted:true,messageId:'<'+randomUUID()+'@relay.example.invalid>'},{status:202})
  },{clock,bindings:()=>({SETUP_TOKEN:token,OWNER_EMAIL:people[0].email,MAIL_PROVIDER:'rer',MAIL_FROM:'Oncall <app@example.invalid>',MAIL_API_KEY:key,MAIL_RELAY_URL:relay,TEXT_RELAY_URL:textRelay})})
  const ok=(r,status=200)=>{assert.equal(r.status,status,r.value?.error??'Unexpected status');return r.value}
  const native=id=>'pagerduty:'+id
  try{
    const boot=await fetch(w.origin+'/auth/bootstrap',{redirect:'manual',method:'POST',headers:{origin:w.origin,'content-type':'application/json'},body:JSON.stringify({token,displayName:'Morgan Lee'})})
    assert.equal(boot.status,303)
    const cookie=boot.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')
    await boot.body?.cancel()
    const api=async(path,body,status)=>ok(await w.request('/api/'+path,body,cookie),status)
    const door=ownerDoor(w,cookie),vendor='pagerduty'
    const call=async(action,input,status)=>ok(await door.call(vendor,action,input),status)
    const preview=async source=>door.preview(vendor,Buffer.from(JSON.stringify(source)))
    const account=directAccount(1)
    const before=await api('state')
    for(const bad of ['missing','duplicate','foreign','strategy','role']){
      const data=structuredClone(account),p=data.escalation_policies.escalation_policy
      if(bad==='missing')p.services.pop()
      if(bad==='duplicate')p.services[0]=p.services[1]
      if(bad==='foreign')p.escalation_rules[1].targets[0].id='unknown'
      if(bad==='strategy')p.escalation_rules[0].escalation_rule_assignment_strategy='unknown'
      if(bad==='role')data.users.users[1].role='restricted_access'
      const response=await preview(data)
      const plan=ok(response)
      const refusal=await call('account-preview',{planId:plan.planId,reviewedFingerprint:plan.fingerprint},400)
      if(bad==='role')assert.match(refusal.error,/eligible exported user/)
      await call('discard',{planId:plan.planId})
    }
    const plan=ok(await preview(account)),base={planId:plan.planId,reviewedFingerprint:plan.fingerprint,peopleLinks:{PU0:(await api('session')).member.id}}
    const report=await call('account-preview',base)
    ok(await door.apply(vendor,plan))
    assert.ok((await call('reconcile',{planId:plan.planId})).ok)
    assert.deepEqual(await api('state'),before)
    const command={...base,workspaceFingerprint:report.workspaceFingerprint}
    await call('account-adopt',{...command,peopleLinks:{}},409)
    const adopted=await call('account-adopt',command)
    const read=async()=>(await api('move-in/adoption')).directPolicies
    const [policy]=await read()
    assert.deepEqual(adopted.directPolicies,[policy])
    assert.equal(policy.active,false)
    assert.deepEqual(policy.data.services,services.map(s=>native(s.id)))
    const ids=[base.peopleLinks.PU0,native('PU1'),native('PU2')]
    assert.deepEqual(policy.data.levels.map(l=>l.targets.map(t=>t.member)),[[ids[0]],[ids[1],ids[0],ids[2]]])
    const state=await api('state')
    assert.ok((await call('account-adopt',command)).alreadyAdopted)
    assert.deepEqual(await api('state'),state)
    const secrets=services.map(()=>randomUUID())
    for(const [i,service] of services.entries())await api('intake/sources',{id:'health'+i,provider:'cloudflare',name:service.name,service:native(service.id),key:secrets[i],revision:0},201)
    const correlations=new Map()
    const event=async(i,id,kind='START')=>{
      if(!correlations.has(id))correlations.set(id,randomUUID())
      const payload={name:services[i].name,text:'Origin health',data:{},ts:Math.floor(clock/1000)+(kind==='END'?1:0),alert_type:'http_alert_origin_error',alert_correlation_id:correlations.get(id),alert_event:'ALERT_STATE_EVENT_'+kind}
      return ok(await w.request('/api/monitoring/health'+i,payload,'',{'cf-webhook-auth':secrets[i]}),202)
    }
    const tick=async minutes=>{
      await w.time(clock+minutes*60000)
      const r=await fetch(w.origin+'/cdn-cgi/local/scheduled')
      assert.equal(r.status,200);await r.body?.cancel()
    }
    for(const [i,id] of ids.entries())await api('members/'+id+'/notification-rules',{revision:0,contacts:[{id:'work',type:'email',label:'Dispatch',address:people[i].email,countryCode:null}],rules:[{id:'now',contact:'work',delayMinutes:0,urgency:'high'}]})
    await event(0,'held')
    await tick(0)
    assert.deepEqual(await w.outboundRequests(),[])
    for(const i of [1,2]){
      await api('members/'+ids[i]+'/request-email-choice',{revision:1,rule:'now'},202)
      const {to,link}=links.at(-1)
      assert.equal(to,people[i].email)
      ok(await w.request(link.pathname,{token:link.hash.slice(1),choice:'on'}))
    }
    const control={action:'direct-escalation',id:policy.id,revision:policy.revision,active:true,strategies:['assign_to_everyone','assign_to_everyone']}
    const route='schedule-coordination'
    await api(route,{...control,strategies:[]},400)
    await api(route,{...control,id:'foreign'},409)
    assert.deepEqual(await read(),[policy])
    const enabled=(await api(route,control)).record
    await api(route,control,409)
    for(const i of services.keys())await event(i,'active-'+i)
    await event(0,'active-0')
    await tick(0)
    assert.deepEqual(deliveries.map(d=>d.to),services.map(()=>people[0].email))
    for(const service of services)assert.ok(deliveries.some(d=>d.text.includes('Service: '+service.name)))
    await event(4,'active-4','END')
    await tick(4)
    await tick(4)
    assert.equal(deliveries.length,17)
    // Level 1 comes first. The people of level 2 are paged side by side, so their mails may arrive in any order.
    for(const s of services.slice(0,4)){
      const [first,...second]=deliveries.filter(d=>d.text.includes('Service: '+s.name)).map(d=>d.to)
      assert.equal(first,people[0].email)
      assert.deepEqual(second.sort(),people.map(p=>p.email).sort())
    }
    await tick(16)
    assert.equal(deliveries.length,21)
    await api('archive')
    await api(route,{...control,active:false,revision:enabled.revision,strategies:[]})
    await tick(20)
    assert.equal(deliveries.length,21)
    assert.equal((await w.outboundRequests()).filter(r=>r.url===relay).length,23)
    assert.equal((await w.outboundRequests()).filter(r=>r.url!==relay && r.url!==new URL('reach',relay).href).length,0)
    assert.ok((await api('state')).alerts.every(a=>a.onCall?.state!=='running'))
    // On the last repeated level, Retry-After lands a second past the end.
    // Completion leaves that text owed until somebody answers. Pause ends it, and
    // reactivation must never revive it.
    await api('members/'+ids[0]+'/notification-rules',{revision:1,
      contacts:[{id:'mobile',type:'sms',label:'Account',address:'',countryCode:null}],
      rules:[{id:'text',contact:'mobile',delayMinutes:5,urgency:'high'}]})
    const change=async active=>api(route,{...control,active,revision:(await read())[0].revision,strategies:active?control.strategies:[]})
    await change(true)
    await event(4,'final')
    await tick(45)
    const alert=(await api('state')).alerts.find(a=>a.onCall?.state==='running')
    const page=async()=>(await api('on-call/notifications?alert='+alert.id)).runs[0].pages.find(p=>p.channel==='sms')
    assert.equal(texts.length,1)
    assert.deepEqual(Object.keys(texts[0]),['text'])
    const last=await page()
    assert.deepEqual([last.step,last.attempts,last.status,last.nextAttempt],[4,1,'retry',clock+52*60000+1000])
    await tick(52)
    assert.ok((await api('state')).alerts.every(a=>a.onCall?.state!=='running'))
    assert.deepEqual(await page(),last)
    await change(false)
    const stopped=await page()
    assert.deepEqual([stopped.step,stopped.attempts,stopped.status],[4,1,'failed'])
    await change(true)
    await tick(53)
    assert.equal(texts.length,1)
    assert.deepEqual(await page(),stopped)
    console.log('PASS five service links, reviewed people, direct groups, held import, timed repeats, recovery, pause and a final retry that pause ends.')
  } finally {await w.close()}
}
