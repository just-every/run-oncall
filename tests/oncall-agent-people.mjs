import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {agentRuntime} from './agent-door-runtime.mjs'
import {heldPolicy} from '../src/modules/agent-door/conformance/crypto.mjs'

const relayMail='https://relay.example.test/api/managed-mail/send',relayText='https://relay.example.test/api/managed-mail/text',resend='https://api.resend.com/emails'
const reach=new URL('reach',relayMail).href
const code=reply=>reply.result?._meta?.['com.runeditrun/error']?.code??reply.body?.error?.data?.code
const saved=reply=>{assert.equal(reply.result?.isError,false,code(reply));return reply.result.structuredContent}
const refused=(reply,expected)=>{assert.equal(code(reply),expected,JSON.stringify(reply.result?.content?.[0]?.text??reply.body));assert.equal(reply.result?.structuredContent,undefined)}
const reason=reply=>JSON.parse(reply.result.content[0].text).reason
const asList=to=>[to].flat().filter(Boolean).map(String)

/**
 * A company's agent manager, through the agent door with a native admin sponsor, adds a person to be paged,
 * attaches a service and saves a two-level escalation. The only substitute is the mail edge, kept as a ledger.
 * `owner` is the stock Business sender (also checks each team destination); `any` is an installation with its own provider.
 */
export async function peopleJourney() {
  for (const mode of ['owner','any'])await scenario(mode)
}

async function scenario(mode) {
  // The relay takes the second person's first page and its receipt gets lost, so that page is sent again.
  let allowed=false, meanwhile=null, choiceText, link, pagePass, earlierPass, receiptLost=mode==='owner'
  const ledger=[],stamp=Date.now(),key=randomBytes(32).toString('hex')
  const bindings=mode==='owner'
    ?{MAIL_PROVIDER:'rer',MAIL_RECIPIENTS:'owner',MAIL_API_KEY:key,MAIL_FROM:'Oncall <oncall@example.test>',MAIL_RELAY_URL:relayMail,TEXT_RELAY_URL:relayText}
    :{MAIL_PROVIDER:'resend',MAIL_RECIPIENTS:'any',MAIL_API_KEY:key,MAIL_FROM:'Oncall <oncall@example.test>'}
  const w=await agentRuntime({clock:stamp,pagingRecorder:{bindings,async fetch(request) {
    if(request.url===reach){
      assert.equal(request.headers.get('Authorization'),'Bearer '+key)
      const {to}=await request.json(),save=meanwhile
      meanwhile=null;await save?.()
      return Response.json({reachable:to===w.context.person.email || (allowed && ['riley.second@example.invalid','dana.deep@example.invalid'].includes(to))})
    }
    assert.ok([relayMail,resend].includes(request.url),'Only the mail edge may receive requests: '+request.url)
    const body=await request.json()
    if(body.text.includes('/email-choice#')){
      assert.ok(['riley.second@example.invalid','dana.deep@example.invalid'].includes(asList(body.to)[0]));assert.equal(asList(body.to).length,1)
      choiceText=body.text
      for(const words of [body.text,body.html])assert.ok(words.includes('Pages come from the address that sent this email'),'The person learns which sender must make a sound')
      link=new URL(body.text.split('\n').at(-1))
    }else{
      ledger.push({url:request.url,to:asList(body.to),text:body.text,html:body.html})
      if(receiptLost&&body.to==='riley.second@example.invalid'){receiptLost=false;return Response.json({},{status:202})}
    }
    return request.url===resend?Response.json({id:'synthetic-resend-id'}):Response.json({accepted:true,queued:true,messageId:'<test@relay.example.test>'},{status:202})
  }}})
  try {
    const json=async(path,input,status=200)=>{const r=await w.http(path,input);assert.equal(r.status,status,path+' '+await r.clone().text());return r.json()}
    const call=(name,args,overrides)=>w.tool(name,{...args,...(/read(_rota)?$/.test(name)?{}:{idempotency_key:randomUUID()})},overrides)
    const rows=async(sql,...values)=>(await w.db.prepare(sql).bind(...values).all()).results
    assert.equal((await w.adopt()).status,200)
    const owner=(await json('/api/workspace')).member,ownerEmail=w.context.person.email

    // The tools are offered through the signed door.
    const listed=(await w.mcp('tools/list')).result.tools.map(tool=>tool.name)
    for(const name of ['oncall.responders.create','oncall.services.create','oncall.policies.save_rota','oncall.policies.read_rota','oncall.policies.request_email_choice','oncall.integrations.create_source'])assert.ok(listed.includes(name),name)

    // The owner is level one: an email rule through the person door.
    await json('/api/members/'+owner.id+'/notification-rules',{revision:0,contacts:[{id:'e',type:'email',label:'Work',address:ownerEmail,countryCode:null}],
      rules:[{id:'page',contact:'e',urgency:'high',delayMinutes:0}]})

    // Guards on the person to be paged.
    const person={id:'riley-second',name:'Riley Second',email:'riley.second@example.invalid',revision:0,
      agreement:{confirmed:true,evidence:'Riley said yes in the on-call thread on 17 December'}}
    const {agreement:_,...unagreed}=person
    refused(await call('oncall.responders.create',unagreed),'invalid_arguments')
    refused(await call('oncall.responders.create',{...person,agreement:{confirmed:false,evidence:'someone else said so'}}),'invalid_arguments')
    refused(await call('oncall.responders.create',{...person,email:'not-an-address'}),'invalid_arguments')
    refused(await call('oncall.responders.create',person,{scope:'access:read'}),'insufficient_scope')
    refused(await call('oncall.responders.create',{...person,id:'rival',name:' '+owner.name.toUpperCase()+' '}),'duplicate_name')
    refused(await call('oncall.responders.create',{...person,id:'rival',email:ownerEmail.toUpperCase()}),'duplicate_destination')
    assert.equal((await rows('SELECT id FROM oc_members WHERE id IN (?,?)',person.id,'rival')).length,0,'Refusals create nobody')

    // A person with no password: undeclared role, password and text are refused by name and recorded, never stored.
    const credentials=async()=>(await rows('SELECT count(*) n FROM credentials'))[0].n,beforeCredentials=await credentials()
    const extra=await call('oncall.responders.create',{...person,role:'admin',password:'synthetic-secret-password-123',sms:'+15551234567'})
    refused(extra,'undeclared_arguments')
    const told=extra.result._meta['com.runeditrun/error']
    assert.deepEqual([...told.arguments].sort(),['password','role','sms'])
    for(const name of Object.keys(person))assert.ok(told.accepts.includes(name),name+' is offered instead')
    assert.ok(!JSON.stringify(extra.body).includes('synthetic-secret-password-123'),'The refusal repeats no value')
    assert.equal((await rows('SELECT id FROM oc_members WHERE id=?',person.id)).length,0,'An undeclared argument creates nobody')
    const created=saved(await call('oncall.responders.create',person))
    assert.deepEqual([created.id,created.role,created.active,created.signIn],[person.id,'responder',true,false])
    assert.equal(created.agreement.evidence,person.agreement.evidence)
    assert.equal(created.reach.ok,mode==='any')
    assert.match(created.ignored,/refused by name/)
    // The answer says what is true for the mail service in use, and what to do about it.
    assert.match(created.howToSignIn,mode==='any'?/cannot sign in to answer.*confirm their mailbox.*administrator sets a password/:/until they opt in from their own mailbox/)
    assert.deepEqual(created.next,{tool:'oncall.policies.request_email_choice',arguments:{member:person.id,rule:'page-1',revision:1}})
    const door=(await rows('SELECT row FROM agent_door_audit')).map(r=>JSON.parse(r.row)).find(r=>r.ignored_arguments?.length&&r.tool==='oncall.responders.create')
    assert.deepEqual(door.ignored_arguments,['password','role','sms'])
    assert.equal(await credentials(),beforeCredentials,'No credential is created')
    const login=await w.request(w.origin+'/api/login',{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({name:person.name,password:'synthetic-secret-password-123'})})
    assert.ok(login.status>=400,'The person cannot sign in');await login.body?.cancel()
    assert.deepEqual(JSON.parse((await rows('SELECT data FROM oc_members WHERE id=?',person.id))[0].data),{id:person.id,name:person.name,role:'responder',active:true},'The member record stays in the archive shape')
    const lines=(await json('/api/state')).audit.filter(row=>row.kind==='member'&&row.text.includes('agreed to be paged'))
    assert.ok(lines.some(row=>row.actor===w.context.agentId&&row.text.includes(person.agreement.evidence)&&row.text.includes(person.email)&&row.text.includes(owner.id)),
      'The audit line names the agent, the sponsor, the address and where the person agreed')
    assert.deepEqual([created.agreement.sponsor,created.agreement.agent,created.agreement.evidence],[owner.id,w.context.agentId,person.agreement.evidence])
    assert.ok((await json('/api/archive')).audit.some(row=>row.text.includes(person.agreement.evidence)),'The attestation survives an archive export')
    assert.ok(JSON.stringify(await rows('SELECT * FROM oc_audit')).indexOf('synthetic-secret-password-123')<0)
    assert.ok(saved(await w.tool('oncall.responders.list',{})).data.some(row=>row.id===person.id))
    refused(await call('oncall.responders.create',person),'revision_conflict')

    // A service to attach to.
    const service={id:'checkout',name:'Checkout',environment:'production',owner:owner.id,runbook:['Check the dashboards'],pager:'',revision:0}
    saved(await call('oncall.services.create',service))
    refused(await call('oncall.services.create',service),'revision_conflict')
    refused(await call('oncall.services.create',{...service,id:'ghost',owner:'nobody'}),'native_request_invalid')
    refused(await call('oncall.services.create',{...service,id:'linked',pager:'javascript:alert(1)'}),'native_request_invalid')
    assert.ok(saved(await w.tool('oncall.services.list',{})).data.some(row=>row.id===service.id))

    // A rota whose primary is the owner and backup the new person, then the two-level escalation.
    const start=new Date(stamp-86400000).toISOString(),side=member=>({anchorLocal:start.slice(0,16),periodDays:1,members:[member],ambiguity:'earlier'})
    const {notices}=saved(await call('oncall.schedules.create',{schedule:{id:'checkout-rota',name:'Checkout rota',service:service.id,revision:0,timezone:'UTC',validFrom:start,validUntil:null,
      primary:side(owner.id),backup:side(person.id),overrides:[]}}))
    // Each person's duty notice is one record, and the change itself has one line of history.
    const recorded=await json('/api/state')
    assert.deepEqual(recorded.scheduleRecords.filter(row=>notices.includes(row.id)).map(row=>row.member).sort(),[owner.id,person.id].sort())
    assert.deepEqual(recorded.audit.filter(row=>row.text.includes('Checkout rota')||notices.some(id=>row.text.includes(id))).map(row=>row.kind),['schedule-change'])
    const policy={service:service.id,scheduleId:'checkout-rota',revision:0,secondStep:'backup',primaryWaitSeconds:60,backupWaitSeconds:60,retrySeconds:60,maxAttempts:3}
    refused(await call('oncall.policies.save_rota',policy,{scope:'policies:read'}),'insufficient_scope')
    refused(await call('oncall.policies.save_rota',{...policy,scheduleId:'nope'}),'not_found')
    refused(await call('oncall.policies.save_rota',{...policy,revision:5}),'revision_conflict')
    refused(await call('oncall.policies.save_rota',{...policy,secondStep:'none'}),'invalid_arguments')
    const policies=async()=>(await json('/api/paging/state')).policies
    if(mode==='owner') {
      const refusal=await call('oncall.policies.save_rota',policy)
      refused(refusal,'responder_unreachable')
      assert.deepEqual(refusal.result._meta['com.runeditrun/error'].details?.unreachable?.map(x=>x.member)??JSON.parse(refusal.result.content[0].text).unreachable?.map(x=>x.member),[person.id])
      refused(await call('oncall.policies.save_rota',{...policy,acceptUnreachable:[owner.id]}),'responder_unreachable')
      assert.deepEqual(await policies(),[],'A refused save leaves no policy')
    }
    if(mode==='owner'){
      const ask='/api/members/'+person.id+'/request-email-choice', request={rule:'page-1',revision:1}
      await json(ask,request,409)
      const askTool=()=>call('oncall.policies.request_email_choice',{member:person.id,...request})
      const early=await askTool()
      refused(early,'email_choice_unavailable')
      assert.equal(reason(early),'address_not_confirmed_in_business')
      assert.equal(link,undefined)
      allowed=true
      refused(await call('oncall.policies.add_notifications',{member:person.id,revision:1,texting:false,contacts:[],
        rules:[{id:'also',contact:'email-1',urgency:'high',delayMinutes:1,enabled:true}]}),'native_authority_required')
      refused(await call('oncall.policies.save_rota',policy),'responder_unreachable')
      const path='/api/members/'+person.id+'/notification-rules'
      const {contacts,rules,revision}=await json(path)
      assert.equal(rules[0].enabled,false)
      await json(path,{contacts,revision,rules:[{...rules[0],enabled:true}]},403)
      // The agent asks. Only the mailbox receives the link, and one request a day is enough.
      const asked=await askTool()
      assert.equal(saved(asked).requested,true)
      assert.ok(link)
      assert.ok(!JSON.stringify(asked.result).includes(link.hash.slice(1)),'The agent never sees the private link')
      const again=await askTool()
      refused(again,'email_choice_unavailable')
      assert.equal(reason(again),'already_asked')
      assert.equal((await json(path)).rules[0].enabled,false,'Asking turns nothing on')
      const choice=await w.request(w.origin+link.pathname,{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},
        body:JSON.stringify({token:link.hash.slice(1),choice:'on'})})
      assert.equal(choice.status,200)
      assert.equal(choice.headers.has('set-cookie'),false)
      assert.deepEqual(await choice.json(),{enabled:true})
      assert.equal((await json(path)).rules[0].enabled,true)
      assert.equal(await credentials(),beforeCredentials)
      assert.equal(ledger.length,0)
      allowed=false
    } else {
      // The company's own mail service pages at once. The owner sees who that would wake without a way in, until the person confirms their mailbox.
      const gaps=async()=>(await json('/api/paging/sign-in-gaps')).people
      assert.deepEqual(await gaps(),[{member:person.id,name:person.name,confirm:{rule:'page-1',revision:1,asked:false}}])
      const asked=await call(created.next.tool,created.next.arguments)
      assert.equal(saved(asked).requested,true)
      assert.ok(!JSON.stringify(asked.result).includes(link.hash.slice(1)),'The agent never sees the private link')
      assert.equal((await gaps())[0].confirm.asked,true,'Asking alone lets nobody in')
      const choice=await w.request(w.origin+link.pathname,{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},
        body:JSON.stringify({token:link.hash.slice(1),choice:'on'})})
      assert.equal(choice.status,200,await choice.clone().text());assert.equal(choice.headers.has('set-cookie'),false);await choice.body?.cancel()
      assert.deepEqual(await gaps(),[])
      assert.equal(await credentials(),beforeCredentials)
      const again=await call(created.next.tool,{...created.next.arguments,revision:2})
      refused(again,'email_choice_unavailable');assert.equal(reason(again),'already_on')
    }
    let rota=saved(await call('oncall.policies.save_rota',mode==='owner'?{...policy,acceptUnreachable:[person.id]}:policy))
    assert.deepEqual(rota.levels.map(level=>level.role),['primary','backup'])
    assert.deepEqual(rota.accepted,mode==='owner'?[person.id]:[])
    assert.ok(rota.levels.flatMap(level=>level.people).every(p=>p.signIn),'Both levels can sign in to answer')
    assert.equal((await policies()).length,1)
    assert.deepEqual(saved(await call('oncall.policies.read_rota',{service:service.id})).policy,rota.policy)
    assert.equal((await rows("SELECT 1 FROM oc_audit WHERE json_extract(data,'$.kind')='paging-policy'")).length,1)

    if(mode==='owner'){
      const live=async()=>saved(await call('oncall.policies.read_rota',{service:service.id})).levels.flatMap(l=>l.people.map(p=>p.ok))
      assert.deepEqual(await live(),[true,false])
      allowed=true
      rota=saved(await call('oncall.policies.save_rota',{...policy,revision:rota.policy.revision}))
      assert.deepEqual(rota.accepted,[])
      assert.deepEqual(await live(),[true,true])
      allowed=false
      assert.deepEqual(await live(),[true,false])
      // Something else is saved while the relay is asked. The read looks once more instead of refusing.
      const saving=async()=>(await json('/api/state')).revision,earlier=await saving()
      meanwhile=()=>json('/api/command',{type:'service',id:'meanwhile',name:'Meanwhile',environment:'production',owner:owner.id,runbook:['Check the dashboards'],pager:''})
      assert.deepEqual(await live(),[true,false])
      assert.ok(await saving()>earlier,'The save landed during the read')
      allowed=true
    }
    // The agent opens its own sender with a key digest; the alert then pages level one and, after the primary wait, the second person.
    const source={id:'probe-tracker',key:randomBytes(32).toString('hex')},sha256=createHash('sha256').update(source.key).digest('hex')
    const open={id:source.id,service:service.id,credential:{sha256},revision:0}
    refused(await call('oncall.integrations.create_source',open,{scope:'integrations:read'}),'insufficient_scope')
    refused(await call('oncall.integrations.create_source',{...open,credential:{sha256:source.key,key:source.key}}),'invalid_arguments')
    refused(await call('oncall.integrations.create_source',{...open,service:'nope'}),'not_found')
    assert.equal((await rows('SELECT 1 FROM sources WHERE id=?',source.id)).length,0,'Refusals open nothing')
    const opened=saved(await call('oncall.integrations.create_source',open))
    assert.equal(opened.endpoint,w.origin+'/api/ingress/'+source.id)
    const reused=await call('oncall.integrations.create_source',open)
    refused(reused,'revision_conflict');assert.match(reason(reused),/choose a new ID/)
    refused(await call('oncall.integrations.create_source',{...open,id:'same-key'}),'revision_conflict')
    assert.equal(ledger.length,0,'Opening a sender pages nobody')
    const send=async(event,status)=>{
      const response=await w.request(opened.endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+source.key},
        body:JSON.stringify({source:source.id,service:service.id,environment:'production',key:'checkout-errors',generation:'g1',severity:'critical',
          title:'Synthetic checkout failure',observedAt:new Date(stamp).toISOString(),...event})})
      assert.equal(response.status,status,await response.clone().text());return response.json()
    }
    // A relative link costs the link, never the alert; the sender can then supply the right one.
    const relative=await send({eventId:'checkout-failing',intent:'trigger',evidence:'/issues/42'},201)
    assert.match(relative.evidenceOmitted,/absolute HTTP or HTTPS URL/)
    // A recovery that is wrong is refused by name. It opens nothing, pages nobody and leaves the alert open.
    const alerts=async()=>(await rows('SELECT data FROM oc_alerts')).map(row=>JSON.parse(row.data)).filter(row=>row.service===service.id),receipts=async()=>(await rows('SELECT 1 FROM oc_intake_receipts')).length,kept=await receipts()
    assert.match((await send({eventId:'bad-link',intent:'recover',evidence:'/issues/42'},400)).error,/nobody was paged.*"evidence" must be an absolute/)
    assert.match((await send({eventId:'bad-title',intent:'recover',title:''},400)).error,/"title"/)
    assert.match((await send({eventId:'bad-intent',intent:'resolved'},400)).error,/"intent" must be "trigger" or "recover"/)
    assert.match((await send({eventId:'old-generation',intent:'recover',generation:'g0'},409)).error,/"generation" "g0".*Open now: "g1"/)
    assert.deepEqual([(await alerts()).map(row=>[row.generation,row.state]),await receipts()],[[['g1','active']],kept],'A refused recovery changes nothing')
    const evidence='https://tracker.example.invalid/issues/42?from=a&to=b'
    assert.equal((await send({eventId:'checkout-failing-link',intent:'trigger',evidence},201)).evidenceOmitted,undefined)
    const cron=async at=>{await w.time(at);const r=await w.request(w.origin+'/cdn-cgi/local/scheduled');assert.equal(r.status,200);await r.text()}
    // Who wakes people here follows what can be paged and what has been answered, not what is switched on.
    const standing=async()=>(await json('/api/paging/standing')).services.find(row=>row.name===service.name)
    await cron(stamp+1000);await cron(stamp+70_000);await cron(stamp+75_000)
    assert.deepEqual(await standing(),{name:service.name,by:['email'],answered:null},'A page nobody answered proves nothing')
    assert.match((await json('/api/readiness')).pagerCoverage.reason,/Keep your other pager/)
    if(mode==='owner'){await cron(stamp+130_000);await w.time(stamp+131_000);assert.equal((await w.adopt()).status,200)}
    const run=(await json('/api/on-call/notifications')).runs[0]
    assert.ok(run.records.some(r=>r.step===1&&r.person.id===owner.id),'Level one is the owner')
    const second=run.records.filter(r=>r.step===2&&r.person.id===person.id)
    assert.ok(second.length,'The second person has a page record at the backup step')
    const page=(run.pages??[]).find(p=>p.member===person.id)
    assert.deepEqual(ledger.map(m=>m.to),[[ownerEmail],[person.email],...(mode==='owner'?[[person.email]]:[])])
    assert.deepEqual([page?.status,page?.attempts],['sent',mode==='owner'?2:1])
    // The period report names the same two people the mail edge saw.
    const paged=saved(await call('oncall.analytics.read',{view:'pages',service:service.id})).data
    assert.deepEqual(paged.alerts[0].pages.map(p=>[p.member,p.handoff]),[[owner.id,'accepted'],[person.id,'accepted']])
    assert.deepEqual(paged.people.map(p=>[p.member,p.pages]).sort(),[[owner.id,1],[person.id,1]].sort())
    assert.equal(paged.alerts[0].outcome,'unanswered')
    for(const mail of ledger){
      assert.ok(mail.text.startsWith('Synthetic checkout failure\n'),'The page keeps the sender’s title')
      assert.ok(mail.text.endsWith('\nEvidence: '+evidence)&&mail.html.includes('href="'+evidence.replace('&','&amp;')+'"'),'Each page carries the evidence link')
    }
    {
      // The person the agent added opens the link in their own page and can act on it, with a responder's rights only.
      const signIn=mail=>new URL(mail.text.match(/Sign in and open: (\S+)/)[1])
      const private_=signIn(ledger.at(-1)),token=private_.hash.slice(1);pagePass=token
      if(mode==='owner')earlierPass=signIn(ledger[1]).hash.slice(1)
      assert.equal(private_.pathname,'/api/paging/sign-in')
      assert.ok(!ledger[0].text.includes('/api/paging/sign-in'),'An administrator signs in as before')
      const post=(path,body,cookie)=>w.request(w.origin+path,{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)})
      const opening=await w.request(private_.origin+private_.pathname);await opening.body?.cancel()
      assert.equal(opening.headers.has('set-cookie'),false,'A mail scanner that opens the link signs nobody in')
      const changed=await post(private_.pathname,{token:token.slice(0,-1)+(token.endsWith('0')?'1':'0')});assert.equal(changed.status,401);await changed.body?.cancel()
      const both=await Promise.all([post(private_.pathname,{token}),post(private_.pathname,{token})])
      assert.deepEqual(both.map(r=>r.status).sort(),[200,401],'One link opens one session')
      if(earlierPass){const late=await post(private_.pathname,{token:earlierPass});assert.equal(late.status,401,'The newest link ends the earlier one');await late.body?.cancel()}
      const signedIn=both.find(r=>r.status===200),cookie=signedIn.headers.getSetCookie().map(v=>v.split(';',1)[0]).join('; '),answer=await signedIn.json()
      assert.deepEqual([answer.member.id,answer.member.role,answer.open],[person.id,'responder','/alerts/'+run.alert])
      assert.equal((await w.request(w.origin+'/api/sources',{headers:{Origin:w.origin,Cookie:cookie}})).status,403)
      const revision=async()=>(await json('/api/state')).revision
      const declared=await post('/api/command',{type:'declare',service:service.id,title:'Checkout failure',severity:'critical',summary:'Declared from the page',alerts:[run.alert],workspaceRevision:await revision()},cookie)
      assert.equal(declared.status,200,await declared.clone().text())
      const incident=(await json('/api/state')).incidents.find(row=>row.alerts.includes(run.alert))
      const acknowledged=await post('/api/command',{type:'transition',incident:incident.id,revision:incident.revision,state:'acknowledged',summary:'I have it'},cookie)
      assert.equal(acknowledged.status,200,await acknowledged.clone().text())
      assert.equal((await json('/api/state')).incidents.find(row=>row.id===incident.id).commander,person.id)
      assert.ok((await standing()).answered,'The person Oncall paged answered')
      const refusedStanding=await w.request(w.origin+'/api/paging/standing');assert.equal(refusedStanding.status,401);await refusedStanding.body?.cancel()
    }
    // Only the agent that opened a source can change it. What the source opened stays open.
    assert.equal((await w.adopt()).status,200)
    const digest=key=>({sha256:createHash('sha256').update(key).digest('hex')}),oldKey=source.key,stranger={act:{sub:'another-agent',name:'Another agent',specialist:'oncall-responder'}}
    for(const [name,args] of [['revoke_source',{}],['rotate_source',{credential:digest('stolen '+oldKey)}]]) {
      const other=await call('oncall.integrations.'+name,{id:source.id,...args},stranger)
      refused(other,'native_authority_required');assert.match(reason(other),/Another agent, .*opened source/)
    }
    await json('/api/sources',{id:'typed-in-settings',key:randomBytes(32).toString('hex'),scopes:[service.id]})
    const human=await call('oncall.integrations.revoke_source',{id:'typed-in-settings'})
    refused(human,'native_authority_required');assert.match(reason(human),/A person holds source/)
    source.key=randomBytes(32).toString('hex')
    saved(await call('oncall.integrations.rotate_source',{id:source.id,credential:digest(source.key)}))
    const stale=await w.request(opened.endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+oldKey},body:'{}'});assert.equal(stale.status,401);await stale.body?.cancel()
    await send({eventId:'after-rotation',intent:'trigger'},201)
    const before=await alerts()
    assert.deepEqual(saved(await call('oncall.integrations.revoke_source',{id:source.id})).openAlerts,before.map(row=>row.id))
    assert.deepEqual((await alerts()).map(row=>[row.id,row.state]),before.map(row=>[row.id,row.state]))
    await send({eventId:'after-revoke',intent:'trigger'},401)
    refused(await call('oncall.integrations.create_source',{...open,credential:{sha256:createHash('sha256').update('another '+source.key).digest('hex')}}),'revision_conflict')
    // The agent reads who was paged from the alert itself, before any incident exists.
    assert.equal((await w.adopt()).status,200)
    const evidenceNow=saved(await w.tool('oncall.alerts.list',{service:service.id})).data.pageEvidence[0]
    assert.equal(evidenceNow.escalation.step,2)
    assert.deepEqual(evidenceNow.pages.map(p=>[p.member,p.step,p.channel,p.handoff]).sort((a,b)=>a[1]-b[1]),[[owner.id,1,'email','accepted'],[person.id,2,'email','accepted']])
    assert.equal(evidenceNow.delivery.confirmed,0,'An accepted handoff is not a delivery')
    {
      // The page's sign-in link, as if never opened: it works while pages are on, and not once Business stops or the person turns them off.
      const enter=async token=>{const r=await w.request(w.origin+'/api/paging/sign-in',{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({token})});await r.body?.cancel();return r.status}
      const unopened=async(token=pagePass)=>{
        await w.db.prepare("DELETE FROM oc_login_budget WHERE key LIKE 'page-link:%'").run()
        return enter(token)
      }
      if(earlierPass)assert.deepEqual([await unopened(earlierPass),await enter(earlierPass),await enter(pagePass),await enter(earlierPass)],[200,401,200,401],'The mail that comes last signs in, also after the first was used')
      assert.equal(await unopened(),200)
      // A role change ends the person's opt-in, so the sponsor reads that before approving it.
      assert.equal((await w.adopt(heldPolicy())).status,200)
      const demoted=await call('oncall.access.update',{id:person.id,revision:(await json('/api/state')).revision,role:'viewer',active:true})
      const asked=(await json('/agents/api/approvals/'+demoted.result._meta['com.runeditrun/approval'].id)).approval
      assert.ok(asked.summary.items.some(item=>item.startsWith('Oncall stops emailing pages to '+person.name)),JSON.stringify(asked.summary))
      assert.equal((await w.adopt()).status,200)
      const [business]=await rows('SELECT stopped FROM bs_settings');assert.equal(business.stopped,0)
      await w.db.prepare('UPDATE bs_settings SET stopped=1').run();assert.equal(await unopened(),401)
      await w.db.prepare('UPDATE bs_settings SET stopped=0').run();assert.equal(await unopened(),200)
      const stopped=await w.request(w.origin+link.pathname,{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({token:link.hash.slice(1),choice:'off'})})
      assert.equal(stopped.status,200);await stopped.body?.cancel()
      assert.equal(await unopened(),401)
      const {revision}=await json('/api/members/'+person.id+'/notification-rules'),sentBefore=link.href
      const refusal=await call('oncall.policies.request_email_choice',{member:person.id,rule:'page-1',revision})
      refused(refusal,'email_choice_unavailable')
      assert.equal(reason(refusal),'recipient_opted_out')
      assert.equal(link.href,sentBefore,'An agent cannot ask again after Stop')
    }
    allowed=false

    // The approval shows what the sponsor must know before a person is added or a policy is saved.
    assert.equal((await w.adopt(heldPolicy())).status,200)
    const held=await call('oncall.responders.create',{...person,id:'sam-third',name:'Sam Third',email:'sam.third@example.invalid',agreement:{confirmed:true,evidence:'Sam agreed by message on 17 December'}})
    const handle=held.result._meta['com.runeditrun/approval'];assert.ok(handle?.id)
    assert.equal((await rows('SELECT 1 FROM oc_members WHERE id=?','sam-third')).length,0,'Nothing exists before approval')
    const view=(await json('/agents/api/approvals/'+handle.id)).approval,text=JSON.stringify(view.summary)
    for(const fact of ['responder','sam.third@example.invalid','Sam agreed by message on 17 December','no password',mode==='any'?'cannot sign in to answer a page until they confirm':'After they opt in'])assert.ok(text.includes(fact),fact)
    const approved=await json('/agents/api/approvals/'+handle.id+'/approve',{revision:view.revision,summary_sha256:view.summary_sha256})
    assert.equal(approved.approval.state,'executed')
    assert.equal((await rows('SELECT 1 FROM oc_members WHERE id=?','sam-third')).length,1)
    const heldPolicySave=await call('oncall.policies.save_rota',{...policy,revision:rota.policy.revision,scheduleId:'checkout-rota',primaryWaitSeconds:90,acceptUnreachable:[person.id]})
    const policyView=(await json('/agents/api/approvals/'+heldPolicySave.result._meta['com.runeditrun/approval'].id)).approval,policyText=JSON.stringify(policyView.summary)
    assert.ok(policyText.includes('Riley Second')&&policyText.includes('cannot be paged')&&policyText.includes('reachable (email)'),'The approval lists each level and whether it can be reached')
    assert.equal((await policies())[0].primaryWaitSeconds,60,'A held save changes nothing until approved')
    assert.equal((await w.adopt()).status,200)

    // Somebody who sleeps through one mail is mailed again after 2 and 4 minutes, until they answer. One choice in their mailbox covers it.
    {
      allowed=true
      const dana='dana.deep@example.invalid',tool='oncall.policies.request_email_choice',choose=async choice=>{
        const r=await w.request(w.origin+link.pathname,{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({token:link.hash.slice(1),choice})})
        assert.equal(r.status,200,await r.clone().text());return r.json()}
      saved(await call('oncall.responders.create',{...person,id:'dana-deep',name:'Dana Deep',email:dana}))
      const ask=async rule=>call(tool,{member:'dana-deep',rule,revision:saved(await call('oncall.policies.read_notifications',{member:'dana-deep'})).revision})
      const add=async rules=>saved(await call('oncall.policies.add_notifications',{member:'dana-deep',revision:saved(await call('oncall.policies.read_notifications',{member:'dana-deep'})).revision,texting:false,contacts:[],
        rules:rules.map(rule=>({contact:'email-1',urgency:'high',enabled:false,...rule}))}))
      saved(await ask('page-1'));assert.ok(!choiceText.includes('again after'));await choose('on')
      const added=await add([{id:'page-2',delayMinutes:2},{id:'page-3',delayMinutes:4}])
      // On Business mail the addition ends the choice, and the answer says so and what to do.
      if(mode==='owner')assert.match(added.next,/^Dana Deep gets no page from page-1 any more.*rule page-1, revision 3/)
      const wrong=await ask('page-2');refused(wrong,'email_choice_unavailable');assert.equal(reason(wrong),'ask_with_the_immediate_rule')
      saved(await ask('page-1'))
      const times='at once, and again after 2 and 4 minutes while nobody has answered'
      assert.ok(choiceText.includes(times),'The person reads when they would be mailed before they agree');
      if(mode==='owner')assert.ok(choiceText.includes('no page is mailed to you, also if you turned it on before'),'And that their earlier choice no longer pages them');assert.deepEqual(await choose('read'),{times})
      const notifications=async()=>saved(await call('oncall.policies.read_notifications',{member:'dana-deep'}))
      assert.deepEqual((await notifications()).rules.map(rule=>rule.enabled),[true,false,false],'Reading the page turns nothing on')
      assert.deepEqual(await choose('on'),{enabled:true})
      assert.deepEqual((await notifications()).delivery,{'page-1':null,'page-2':null,'page-3':null})
      saved(await call('oncall.services.create',{...service,id:'night',name:'Night'}))
      saved(await call('oncall.schedules.create',{schedule:{id:'night-rota',name:'Night rota',service:'night',revision:0,timezone:'UTC',validFrom:start,validUntil:null,primary:side('dana-deep'),backup:side(owner.id),overrides:[]}}))
      saved(await call('oncall.policies.save_rota',{...policy,service:'night',scheduleId:'night-rota',primaryWaitSeconds:300}))
      const nightKey=randomBytes(32).toString('hex')
      saved(await call('oncall.integrations.create_source',{id:'night-monitor',service:'night',credential:{sha256:createHash('sha256').update(nightKey).digest('hex')},revision:0}))
      let now=w.context.now()
      const night=async(name,act)=>{
        const from=ledger.length,opened=now,minutes=[]
        const r=await w.request(w.origin+'/api/ingress/night-monitor',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+nightKey},
          body:JSON.stringify({source:'night-monitor',service:'night',environment:'production',key:name,generation:'g1',severity:'critical',title:name,observedAt:new Date(now).toISOString(),eventId:name,intent:'trigger',evidence:''})})
        assert.equal(r.status,201,await r.text())
        for(let minute=0;minute<=6;minute++){
          now=opened+minute*60_000+1000;const count=ledger.length;await w.time(now);assert.equal((await w.renewPolicy()).status,200)
          const swept=await w.request(w.origin+'/cdn-cgi/local/scheduled');assert.equal(swept.status,200);await swept.text()
          minutes.push(...ledger.slice(count).map(mail=>[minute,mail.to[0]]))
          if(minute===3)await act?.(ledger.slice(from))
        }
        now+=60_000;await w.time(now);assert.equal((await w.renewPolicy()).status,200)
        return minutes
      }
      assert.deepEqual(await night('Nobody wakes'),[[0,dana],[2,dana],[4,dana],[5,ownerEmail]])
      assert.deepEqual(await night('Second mail wakes them',async mails=>{
        // The second mail lets them in as the first does, and their answer ends the third mail and the backup.
        const pass=new URL(mails[1].text.match(/Sign in and open: (\S+)/)[1]),session=await w.request(w.origin+pass.pathname,{method:'POST',headers:{Origin:w.origin,'Content-Type':'application/json'},body:JSON.stringify({token:pass.hash.slice(1)})})
        assert.equal(session.status,200,await session.clone().text())
        const cookie=session.headers.getSetCookie().map(value=>value.split(';',1)[0]).join('; ');await session.body?.cancel()
        const alert=(await json('/api/state')).alerts.find(row=>row.service==='night'&&row.state==='active'&&(row.coordination?.state??'open')==='open'&&row.onCall?.state==='running')
        const answered=await w.request(w.origin+'/api/triage/bulk',{method:'POST',headers:{Origin:w.origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({operationId:'synthetic-oncall-dana-'+mode,action:'acknowledge',
          items:[{kind:'alert',id:alert.id,revision:alert.revision??1}],confirmedCount:1,reason:'Awake'})})
        assert.equal(answered.status,200,await answered.clone().text());assert.equal((await answered.json()).results[0].ok,true)
      }),[[0,dana],[2,dana]])
      assert.deepEqual(await night('Stopped',()=>choose('off')),[[0,dana],[2,dana],[5,ownerEmail]],'Stop ends the later mails too')
      assert.deepEqual((await notifications()).rules.map(rule=>rule.enabled),[false,false,false])
    }
    assert.equal((await w.outboundRequests()).every(r=>r.url===relayMail||r.url===resend||r.url===reach),true)
    console.log('PROBE ONCALL-PEOPLE '+mode+': agent creates a no-password Responder with recorded agreement, a service and a two-level rota escalation; '+
      (mode==='owner'?'the Business relay requires a mailbox opt-in, rechecks both levels and pages both':'the company’s own mail service pages the second person, who signs in from the page after confirming their mailbox')+
      '; held approvals show agreement evidence and who each level reaches')
  } finally { await w.close() }
}
