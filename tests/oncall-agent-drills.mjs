import assert from 'node:assert/strict'
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto'
import {agentRuntime} from './agent-door-runtime.mjs'

export async function drillJourney() {
  const mail='https://relay.example.test/api/managed-mail/send', sms='https://relay.example.test/api/managed-mail/text'
  const stamp=Date.now(), synthetic=()=>randomBytes(32).toString('hex')
  const edge=[]
  const w=await agentRuntime({clock:stamp,pagingRecorder:{
    bindings:{MAIL_PROVIDER:'rer', MAIL_RECIPIENTS:'owner',MAIL_API_KEY:synthetic(),MAIL_FROM:'Oncall <oncall@example.test>',
      MAIL_RELAY_URL:mail,TEXT_RELAY_URL:sms},
    async fetch(request) {
      if(request.url===new URL('reach',mail).href)return Response.json({reachable:(await request.json()).to===w.context.person.email})
      assert.ok([mail,sms].includes(request.url),'Only the local paging recorder may receive requests')
      edge.push({url:request.url,body:await request.json()})
      return Response.json({accepted:true,queued:true,textId:'text-test',messageId:'<test@relay.example.test>'},{status:202})
    },
  }})
  try {
    const json=async(path,input,status=200)=>{
      const res=await w.http(path,input)
      assert.equal(res.status,status,path)
      return res.json()
    }
    let manager={}
    const call=(op,args,overrides={},bearer)=>w.tool('oncall.drills.'+op,
      {...args,...(op==='inspect'?{}:{idempotency_key:randomUUID()})},{...manager,...overrides},bearer)
    const success=async(op,args)=>{
      const reply=await call(op,args)
      assert.equal(reply.result?.isError,false,JSON.stringify(reply.result?._meta?.['com.runeditrun/error']??reply.body.error))
      return reply.result.structuredContent
    }
    const refused=async(p,expected)=>{
      const reply=await p
      assert.equal(reply.result?.structuredContent,undefined)
      assert.equal(reply.result?._meta?.['com.runeditrun/error']?.code??reply.body.error?.data?.code,expected)
    }
    const cron=async(at)=>{
      await w.time(at)
      const res=await w.request(w.origin+'/cdn-cgi/local/scheduled')
      assert.equal(res.status,200);await res.text()
    }
    const adopted=await w.adopt();assert.equal(adopted.status,200,adopted.ok?'':await adopted.text())
    const owner=(await json('/api/workspace')).member.id, service='agent-service', foreign='agent-foreign-service'
    const member=(await w.memberSession('Drill operator','admin')).member, businessId=randomUUID(), email='drill-operator@example.invalid'
    await w.settings([{id:businessId,email,name:member.name,role:'admin',invite:1}],2)
    assert.equal((await w.http('/api/rer/people-link',{businessId,memberId:member.id,revision:2})).status,303)
    manager={sub:businessId,email}
    await json('/api/members/'+owner+'/notification-rules',{revision:0,contacts:[
      {id:'e',type:'email',label:'Work',address:w.context.person.email,countryCode:null},
      {id:'s',type:'sms',label:'Mobile',address:'',countryCode:null}],
      rules:['e','s'].map(contact=>({id:contact,contact,urgency:'high',delayMinutes:0}))})
    await json('/api/command',{type:'policy',id:'ordinary',severity:'*',action:'route',owner,service,reason:'Page service owner'})
    const verifier=key=>createHash('sha256').update(key).digest('hex')
    const drillKey=synthetic(),sourceKey=synthetic(), sourceId='shared-ordinary', target={service,source:'intake:'+sourceId}
    await json('/api/routing/keys',{id:sourceId,name:'Shared intake',provider:'pagerduty',scope:[service,foreign],owner,
      key:sourceKey,revision:0,rules:[],catchAll:service},201)
    const send=(path,key,action='trigger',credential=drillKey)=>w.request(w.origin+path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({routing_key:credential,event_action:action,dedup_key:key,...(action==='trigger'?{payload:{summary:'Signal '+key,source:'fixture',severity:'critical'}}:{})})})
    const localKey=synthetic()
    await json('/api/automation/clients',{name:'One service',services:[service],permissions:['integrations:read','services:write'],key:localKey},201)
    await refused(call('inspect',target,{},localKey),'insufficient_scope')
    await refused(call('prepare',{...target,credential_sha256:verifier(drillKey)},{scope:'integrations:read'}),'insufficient_scope')
    await refused(call('prepare',{...target,credential_sha256:verifier(sourceKey)}),'revision_conflict')
    const {id}=await success('prepare',{...target,credential_sha256:verifier(drillKey)}), args={...target,id}, view=await success('inspect',args)
    assert.equal(view.ordinary.routing.fallback,service)
    assert.deepEqual(view.ordinary.scope,[service,foreign])
    assert.equal(view.ordinary.coordination[0].owner,owner)
    assert.deepEqual(view.ordinary.notifications.find(r=>r.member===owner).rules.map(r=>r.channel),['email','sms'])
    assert.deepEqual([view.route.enabled,view.route.alert],[false,null])
    assert.deepEqual(view.policy,{action:'suppress',fallback:'reject',recipients:[],escalation:'none',reminders:'silent',recovery:'silent',automaticIncident:false})
    const endpoint=view.route.endpoint
    assert.equal((await send(endpoint,id)).status,400)
    const other={act:{sub:'another-manager-agent',name:'Another manager',specialist:'oncall-responder'}}
    await refused(call('inspect',args,other),'not_found')
    await refused(call('retire',args,other),'not_found')
    await json('/api/response/services/'+service,{baseVersion:0,defaultMode:'incident',recoveredNotice:'notified',rules:[],reason:'Ordinary response policy'},201)
    await refused(call('enable',{...args,digest:view.digest}),'revision_conflict')
    const reviewed=await success('inspect',args)
    assert.equal(reviewed.ordinary.recovery,'notified')
    // Advance just the signed policy. The same manager, consent and intake configuration remain current.
    assert.equal((await w.adopt()).status,200)
    await refused(call('enable',{...args,digest:reviewed.digest}),'revision_conflict')
    assert.equal((await send(endpoint,id)).status,400)
    const fresh=await success('inspect',args)
    assert.deepEqual(fresh.ordinary,reviewed.ordinary)
    assert.equal(fresh.route.enabled,false)
    assert.equal(fresh.route.alert,null)
    assert.ok(fresh.policyRevision>reviewed.policyRevision)
    assert.notEqual(fresh.digest,reviewed.digest)
    await refused(call('acknowledge',args),'drill_not_enabled')
    assert.equal((await success('enable',{...args,digest:fresh.digest})).state,'enabled')
    assert.equal((await success('inspect',args)).route.admitting,true)
    assert.equal((await call('inspect',args,{business:'foreign-business'})).status,401)
    assert.equal((await w.adopt(undefined,{revoked:{agents:[],consents:[w.context.consent]}})).status,200)
    assert.equal((await send(endpoint,id)).status,400)
    manager={...manager,consent:randomUUID()}
    await refused(call('enable',{...args,digest:fresh.digest}),'revision_conflict')
    const suspended=await success('inspect',args)
    assert.equal(suspended.route.admitting,false)
    assert.equal(suspended.route.alert,null)
    await success('enable',{...args,digest:suspended.digest})
    assert.equal((await send(endpoint,randomUUID())).status,400)
    assert.equal((await send(endpoint,id,'trigger',synthetic())).status,400)
    const ordinaryBefore=await json('/api/state')
    assert.equal((await send(endpoint,id)).status,202)
    const opened=(await success('inspect',args)).route.alert
    assert.deepEqual((await success('inspect',args)).route.paging,{queuedRuns:0,deliveryRecords:0})
    assert.equal(opened.state,'active');assert.equal(opened.suppressed,true)
    assert.equal((await success('inspect',args)).route.acknowledgedAt,null)
    await refused(call('acknowledge',args,other),'not_found')
    assert.equal((await success('acknowledge',args)).state,'acknowledged')
    const acknowledged=(await success('inspect',args)).route
    assert.ok(acknowledged.acknowledgedAt>=opened.openedAt,'the drill records the manager acknowledgment after the alert opened')
    assert.deepEqual([acknowledged.alert.id,acknowledged.alert.state,acknowledged.paging],[opened.id,'active',{queuedRuns:0,deliveryRecords:0}])
    assert.equal((await success('acknowledge',args)).state,'acknowledged')
    assert.equal((await success('inspect',args)).route.acknowledgedAt,acknowledged.acknowledgedAt,'a repeated acknowledgment keeps the first time')
    assert.equal((await send(endpoint,id)).status,202)
    await cron(stamp+60000)
    assert.equal(edge.length,0)
    assert.equal((await send(endpoint,id,'resolve')).status,202)
    assert.equal((await send(endpoint,id)).status,202)
    await cron(stamp+120000)
    const recoveredRoute=(await success('inspect',args)).route, recovered=recoveredRoute.alert
    assert.deepEqual([recovered.id,recovered.state,recoveredRoute.acknowledgedAt],[opened.id,'recovered',acknowledged.acknowledgedAt])
    assert.equal(edge.length,0)
    const state=await json('/api/state')
    for (const family of ['services','policies','intakeSources','events','alerts','incidents','apiOutbox'])
      assert.deepEqual(state[family],ordinaryBefore[family],family)
    const control='ordinary-control'
    assert.equal((await send('/v2/enqueue',control,'trigger',sourceKey)).status,202)
    await cron(stamp+121000)
    assert.deepEqual(edge.filter(e=>[mail,sms].includes(e.url)).map(e=>e.url),[mail,sms])
    assert.ok(edge.every(e=>JSON.stringify(e.body).includes(control)))
    const real=(await json('/api/state')).alerts.find(a=>a.key===control)
    assert.ok(real && !real.suppressed)
    await refused(call('retire',{...target,id:real.id}),'not_found')
    await refused(call('retire',args,{sub:w.context.person.sub,email:w.context.person.email,act:{sub:'owner-drill-agent',name:'Owner assistant'}}),'not_found')
    assert.equal((await success('retire',args)).state,'retired')
    await refused(call('inspect',args),'not_found')
    assert.equal((await send(endpoint,id,'resolve')).status,400)
    assert.equal((await json('/api/state')).alerts.find(a=>a.id===real.id).state,'active')
    assert.equal((await w.db.prepare('SELECT COUNT(*) AS n FROM oc_page_deliveries WHERE alert=?').bind(opened.id).first()).n,0)
    assert.equal((await w.db.prepare('SELECT COUNT(*) AS n FROM oc_intake_drills WHERE alert=? OR id=?').bind(opened.id,id).first()).n,0)
    for (const routed of [false,true]) {
      const parent=routed?'signed-drill-source':'direct-drill-source', source=(routed?'intake:':'native:')+parent
      const key=synthetic()
      if (routed) await json('/api/routing/keys',{id:parent,name:'Signed routed sender',provider:'native',authentication:'signed',
        scope:[service],owner,key,revision:0,rules:[],catchAll:service},201)
      else await json('/api/sources',{id:parent,key,scopes:[service]})
      await refused(call('inspect',{source,service:foreign}),'not_found')
      const child=synthetic(), {id}=await success('prepare',{source,service,credential_sha256:verifier(child)}), args={source,service,id}
      const plan=await success('inspect',args), path=plan.route.endpoint
      await success('enable',{...args,digest:plan.digest})
      async function publish(intent,overrides={},sign=routed) {
        const data=JSON.stringify({source:'intake:drill:'+id,eventId:randomUUID(),service,environment:'production',
          key:id,generation:id,intent,severity:'critical',title:'Local rehearsal',observedAt:new Date(w.context.now()).toISOString(),...overrides})
        const timestamp=String(Math.floor(w.context.now()/1000))
        const auth=sign?{authorization:'Bearer '+child,'x-oncall-timestamp':timestamp,'x-oncall-signature':createHmac('sha256',key).update(timestamp+'.'+data).digest('hex')}:{authorization:'Bearer '+child}
        return w.request(w.origin+path,{method:'POST',headers:{'content-type':'application/json',...auth},body:data})
      }
      if(routed)assert.equal((await publish('trigger',{},false)).status,401)
      assert.equal((await publish('trigger',{service:foreign})).status,400)
      assert.equal((await publish('trigger',{title:''})).status,400)
      const first=await publish('trigger');assert.equal(first.status,200)
      const {id:alert}=await first.json()
      assert.equal((await publish('recover')).status,200)
      const result=(await success('inspect',args)).route
      assert.deepEqual([result.alert.id,result.alert.state,result.paging.deliveryRecords],[alert,'recovered',0])
      if(!routed)await json('/api/sources/'+parent+'/revoke',{})
      await success('retire',args)
      assert.equal((await publish('trigger')).status,401)
    }
    await cron(stamp+182000)
    assert.deepEqual(edge.map(e=>e.url),[mail,sms])
    console.log('PASS native single-service and signed routed drills: exact scope, separate sender authentication, recovery, revoked-source retirement, late input refused')
    console.log('PASS isolated PagerDuty drill: scoped Business MCP, reviewed fallback, denied mutations, suppressed trigger/acknowledgment/reminder/recovery, retirement; 2 ordinary recorder pages, 0 drill pages')
  } finally {await w.close()}
}
