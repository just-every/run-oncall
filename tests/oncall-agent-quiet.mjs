import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {agentRuntime} from './agent-door-runtime.mjs'
import {readFile} from 'node:fs/promises'
import {autonomousPolicy,canonical,signJws} from '../src/modules/agent-door/conformance/crypto.mjs'
import {fixtureDeployment,localRelease} from './oncall-effect-release.mjs'

const relay='https://relay.example.test/api/managed-mail/send',minute=60_000
/** One noisy alert, quietened by an agent. The mail edge is the only substitute: what it receives is who was woken. */
export async function quietJourney() {
  let now=Date.parse('2027-02-02T09:00:00Z'),sent=0
  const mails=[]
  const w=await agentRuntime({clock:now,pagingRecorder:{bindings:{MAIL_PROVIDER:'rer',MAIL_RECIPIENTS:'owner',MAIL_API_KEY:randomBytes(32).toString('hex'),MAIL_FROM:'Oncall <oncall@example.test>',MAIL_RELAY_URL:relay},
    async fetch(request){if(request.url.endsWith('/reach'))return Response.json({reachable:true});mails.push((await request.json()).text.split('\n')[0]);return Response.json({accepted:true,queued:true,messageId:`<${mails.length}@relay.example.test>`},{status:202})}}})
  try {
    const json=async(path,input)=>{const r=await w.http(path,input);assert.ok(r.ok,path+' '+await r.clone().text());return r.json()}
    const call=async(name,args)=>{const r=await w.tool(name,/(read|list)$/.test(name)?args:{...args,idempotency_key:randomUUID()});return r.result.isError?{refused:r.result._meta['com.runeditrun/error'].reason}:r.result.structuredContent}
    const wait=async minutes=>{now+=minutes*minute;await w.time(now);assert.equal((await w.renewPolicy()).status,200);assert.equal((await w.request(w.origin+'/cdn-cgi/local/scheduled')).status,200);return mails.splice(0)}
    assert.equal((await w.adopt()).status,200)
    const owner=(await json('/api/workspace')).member,key=randomBytes(32).toString('hex')
    await json('/api/members/'+owner.id+'/notification-rules',{revision:0,contacts:[{id:'mail',type:'email',label:'Work',address:w.context.person.email,countryCode:null}],rules:[{id:'page',contact:'mail',urgency:'high',delayMinutes:0}]})
    await call('oncall.services.create',{id:'search',name:'Search',environment:'production',owner:owner.id,runbook:['Look'],pager:'',revision:0})
    const start=new Date(now-86_400_000).toISOString(),turn={anchorLocal:start.slice(0,16),periodDays:1,ambiguity:'earlier'}
    await call('oncall.schedules.create',{schedule:{id:'search-rota',name:'Search rota',service:'search',revision:0,timezone:'UTC',validFrom:start,validUntil:null,primary:{...turn,members:[owner.id]},backup:{...turn,members:[]},overrides:[]}})
    await call('oncall.integrations.create_source',{id:'probe',service:'search',credential:{sha256:createHash('sha256').update(key).digest('hex')},revision:0})
    const send=async event=>{const r=await w.request(w.origin+'/api/ingress/probe',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
      body:JSON.stringify({source:'probe',eventId:'event-'+ ++sent,environment:'production',key:'index-lag',intent:'trigger',severity:'critical',title:'Index lag',observedAt:new Date(now).toISOString(),...event})});assert.equal(r.status,201,await r.text())}
    const alert=async(key,generation)=>(await call('oncall.alerts.list',{service:'search'})).data.alerts.find(row=>row.key===key&&row.generation===generation)
    const until=minutes=>new Date(now+minutes*minute).toISOString()

    await send({generation:'1'})
    assert.deepEqual(await wait(1),['Index lag'])
    const noisy=(await alert('index-lag','1')).id
    // Everything wrong with a call comes back in one answer, and an unknown argument of a write is refused by name.
    const wrong=async args=>{const r=await w.tool('oncall.alerts.quieten',args);assert.equal(r.result.isError,true);return JSON.parse(r.result.content[0].text)}
    const all=await wrong({mode:'silence',until:'tomorrow'})
    assert.equal(all.code,'idempotency_key_required')
    assert.deepEqual(all.problems.map(row=>[row.field,row.reason]).sort(),[['alert','missing'],['idempotency_key','missing'],['mode','invalid'],['reason','missing'],['until','invalid']])
    for(const field of ['alert','mode','reason','until','idempotency_key'])assert.ok(all.message.includes(field),field+' is in the words an agent reads')
    const unknown=await wrong({alert:noisy,mode:'hold',until:until(60),reason:'Flaps and clears itself',minutes:60,idempotency_key:randomUUID()})
    assert.equal(unknown.code,'undeclared_arguments');assert.deepEqual(unknown.arguments,['minutes']);assert.match(unknown.message,/minutes/)
    assert.equal((await alert('index-lag','1')).quiet??null,null,'A refused call quietens nothing')
    assert.match((await call('oncall.alerts.quieten',{alert:noisy,mode:'hold',until:until(60*24*8),reason:'Flaps and clears itself'})).refused,/at most 7 days/)
    const hold=await call('oncall.alerts.quieten',{alert:noisy,mode:'hold',until:until(60),reason:'Flaps and clears itself'})
    assert.equal(hold.quiet.by.for,owner.name)
    await send({generation:'1',intent:'recover'});await send({generation:'2'})
    assert.deepEqual(await wait(5),[],'The next time it opens nobody is woken')
    await send({key:'checkout',generation:'1',title:'Checkout down'})
    assert.deepEqual(await wait(1),['Checkout down'],'A different alert on the same service still pages')
    await send({key:'checkout',generation:'1',title:'Checkout down',intent:'recover'})
    const shown=(await alert('index-lag','2')).quiet
    assert.deepEqual([shown.state,shown.reason,shown.counted],['active','Flaps and clears itself',{alerts:1,events:1}])
    assert.deepEqual(await wait(50),[])
    assert.deepEqual(await wait(6),['Index lag'],'It ends by itself, and an alert still open pages then')
    assert.deepEqual(await wait(1),[],'Once')

    await call('oncall.alerts.quieten',{alert:noisy,mode:'low',until:until(60),reason:'Can wait for the morning'})
    assert.equal((await alert('index-lag','2')).urgency,'low')
    await send({generation:'2',intent:'recover'});await send({generation:'3'});await send({generation:'3'})
    assert.equal((await alert('index-lag','3')).urgency,'low','The next time it opens it is still low')
    assert.deepEqual(await wait(1),[])
    await call('oncall.alerts.end_quiet',{alert:noisy,reason:'It matters after all'})
    assert.equal((await alert('index-lag','3')).urgency,'high')
    assert.deepEqual(await wait(1),['Index lag'],'Ending early pages again')

    await send({key:'disk',generation:'1',severity:'warning',title:'Disk filling'})
    await call('oncall.alerts.quieten',{alert:(await alert('disk','1')).id,mode:'hold',until:until(60),reason:'Known and planned'})
    await send({key:'disk',generation:'1',title:'Disk full'})
    assert.equal((await wait(1)).length,1,'A worse alert ends the quiet time and pages')
    // A person can end it too, and an alert somebody has answered stays quiet afterwards.
    await call('oncall.alerts.quieten',{alert:noisy,mode:'hold',until:until(60),reason:'Flapping once more'})
    await json('/api/alerts/'+(await alert('index-lag','3')).id+'/end-quiet',{reason:'I want these pages'})
    assert.deepEqual(await wait(1),['Index lag'])

    const report=(await call('oncall.analytics.read',{view:'pages',service:'search'})).data
    assert.deepEqual(report.quieted.map(row=>[row.key,row.mode,row.ended.by===owner.id?'person':row.ended.by.startsWith('source:')||row.ended.by==='time'?row.ended.by:'agent']),
      [['index-lag','hold','time'],['index-lag','low','agent'],['disk','hold','source:probe'],['index-lag','hold','person']])
    // A longer quiet time replaces a shorter one. With nothing else happening, the alert still pages when the last one ends.
    await send({key:'queue',generation:'1',title:'Queue stuck'});assert.deepEqual(await wait(1),['Queue stuck'])
    const queue=(await alert('queue','1')).id
    for(const minutes of [30,60])await call('oncall.alerts.quieten',{alert:queue,mode:'hold',until:until(minutes),reason:'The vendor is on it'})
    assert.deepEqual([await wait(31),await wait(28)],[[],[]],'The first end time no longer counts')
    assert.deepEqual(await wait(2),['Queue stuck'],'The longer quiet time ends with a page')
    // What a person ended starts again with the next signal, once, whichever name the sender gives the occurrence.
    const acts=async(id,action)=>{const row=(await json('/api/state')).alerts.find(row=>row.id===id);await json('/api/triage/bulk',{operationId:randomUUID(),action,items:[{id,revision:row.revision??1,kind:'alert'}],confirmedCount:1,reason:'Looked at it'})}
    await send({key:'backup',generation:'1',title:'Backup failed'});assert.deepEqual(await wait(1),['Backup failed'])
    await acts((await alert('backup','1')).id,'resolve');assert.deepEqual(await wait(60),[],'A closed alert stays quiet by itself')
    for(const _ of [1,2])await send({key:'backup',generation:'1',title:'Backup failed'})
    assert.deepEqual(await wait(1),['Backup failed'],'It fails again after a person closed it: one new page')
    await send({key:'backup',generation:'1',title:'Backup failed'});assert.deepEqual(await wait(1),[],'Repeats join the new alert')
    await send({key:'backup',generation:'1',title:'Backup failed',intent:'recover'})
    assert.equal((await json('/api/state')).alerts.findLast(row=>row.key==='backup').state,'recovered','The sender’s own all-clear closes it')
    // Maintenance holds a page only while it lasts. One alert ends in time, one is answered, one outlives it without another signal.
    const maintenance=async(minutes,baseVersion)=>json('/api/command',{type:'policy',service:'search',severity:'*',action:'suppress',owner:owner.id,reason:'Moving the index',baseVersion,suppressionWindow:{start:until(-1),end:until(minutes)}})
    await maintenance(600,0)
    for(const key of ['short','seen','long'])await send({key,generation:'1',title:'Search '+key})
    assert.deepEqual(await wait(10),[]);await send({key:'short',generation:'1',title:'Search short',intent:'recover'});await acts((await alert('seen','1')).id,'acknowledge')
    await maintenance(20,1);assert.deepEqual(await wait(19),[],'The window was cut to twenty minutes')
    assert.deepEqual(await wait(2),['Search long']);assert.deepEqual(await wait(5),[],'Once')
    // Company policy can keep the decision for a person.
    assert.equal((await w.adopt({...autonomousPolicy(),rules:[{id:'hold',class:'*',do:'approval',approver:['sponsor'],wait:'PT1H'}]})).status,200)
    const asked=await w.tool('oncall.alerts.quieten',{alert:(await json('/api/state')).alerts.find(row=>row.key==='disk').id,mode:'hold',until:until(60),reason:'Known and planned',idempotency_key:randomUUID()})
    assert.ok(asked.result._meta['com.runeditrun/approval'],JSON.stringify(asked.result))
    assert.equal((await json('/api/state')).alerts.flatMap(row=>row.quiet??[]).length,6,'Nothing is quiet before the approval')
    // The held runs and their history survive a full export and restore.
    const archive=await json('/api/archive')
    await json('/api/restore',{mode:'replace',archive})
    assert.equal((await json('/api/state')).alerts.flatMap(row=>row.quiet??[]).length,6)
    console.log('PASS an agent quietens one alert; worse and different alerts, its end and a person still page')
  } finally {await w.close()}
}
/** The same agent and the same tools after its company moves to the effect catalogue. The company's own policy, enrollment,
 * Stop and withdrawal decide each call. The agent opened its source under the first catalogue. */
export async function effectCatalogueJourney() {
  const document=JSON.parse(await readFile(new URL('./fixtures/effect-policy.json',import.meta.url)))
  const ownerId=document.rules.find(rule=>rule.class==='customer-send').approver[0].slice(7),sha=value=>createHash('sha256').update(value).digest('hex')
  const w=await agentRuntime({deployment:fixtureDeployment,ownerId,clock:Date.now()})
  try {
    const json=async(path,input,status=200)=>{const r=await w.http(path,input);assert.equal(r.status,status,path);return r.json()}
    const alerts='incidents:read incidents:write',sources='endpoints:write integrations:read',history='analytics:read'
    const names={[history]:['history.dry_run'],[alerts]:['alerts.list','alerts.quieten','alerts.end_quiet','triage.list'],[sources]:['integrations.create_source','integrations.read','integrations.rotate_source','integrations.revoke_source']}
    const release=await localRelease(w,true,Object.entries(names)),{signer,business}=w.context
    assert.equal((await w.adopt()).status,200)
    let key=randomBytes(32).toString('hex'),sent=0
    const opened=await w.tool('oncall.integrations.create_source',{id:'probe',service:'agent-service',credential:{sha256:sha(key)},revision:0,idempotency_key:randomUUID()})
    assert.equal(opened.result?.isError,false,JSON.stringify(opened.body))
    const send=async(secret=key)=>{const r=await w.request(w.origin+'/api/ingress/probe',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},
      body:JSON.stringify({source:'probe',eventId:'event-'+ ++sent,environment:'production',key:'index-lag',generation:'1',intent:'trigger',severity:'critical',title:'Index lag',observedAt:new Date(w.context.now()).toISOString()})});await r.body?.cancel();return r.status}
    assert.equal(await send(),201)
    const iat=Math.floor(w.context.now()/1000),revision={revision:w.context.revision+1,catalogue:document.catalogue,document_sha256:sha(canonical(document))}
    const revision_signature=await signJws(signer.privateKey,signer.kid,'rer-agent-policy-revision+jwt',{...revision,v:1,iss:signer.issuer,business,confirmed_by:ownerId,confirmed_at:new Date(iat*1000).toISOString(),iat})
    const adopt=options=>w.adopt(document,{receiver_authority:release.authority,catalogue:document.catalogue,revision_signature,revision:revision.revision,...options})
    assert.equal((await adopt()).status,200)
    const grant=scope=>({seed:'oncall',scope,policy:{...revision,installation_id:signer.installationId,seq:w.context.seq,receiver:release.claim(names[scope][0]).receiver}})
    const call=async(name,args={},scope=name.startsWith('history')?history:name.startsWith('alerts')||name.startsWith('triage')?alerts:sources)=>{
      const r=await w.tool('oncall.'+name,/(read|list)$/.test(name)?args:{...args,idempotency_key:randomUUID()},grant(scope)),error=r.result?._meta?.['com.runeditrun/error']??r.body.error?.data
      if(!error)assert.deepEqual(r.decision.classes.map(row=>row.class),['own-tool-work'],name)
      return error?{refused:error.code}:r.result.structuredContent
    }
    for(const scope of [history,alerts,sources])assert.deepEqual((await w.mcp('tools/list',{},grant(scope))).result.tools.map(row=>row.name),names[scope].map(name=>'oncall.'+name).sort())
    const alert=(await call('alerts.list',{service:'agent-service'})).data.alerts.find(row=>row.key==='index-lag')
    assert.equal(alert.quiet,null)
    const quiet={alert:alert.id,mode:'hold',until:new Date(w.context.now()+3_600_000).toISOString(),reason:'Flaps and clears itself'}
    assert.equal((await call('alerts.quieten',quiet)).quiet.state,'active')
    const found=(await call('triage.list',{kind:'alerts'})).data
    assert.match(JSON.stringify(found),/Flaps and clears itself/)
    assert.equal((await call('alerts.end_quiet',{alert:alert.id,reason:'It matters after all'})).quiet.state,'ended')
    const previous=key;key=randomBytes(32).toString('hex')
    assert.deepEqual((await call('integrations.rotate_source',{id:'probe',credential:{sha256:sha(key)}})).services,['agent-service'])
    assert.deepEqual([await send(previous),await send()],[401,201],'Only the new key admits events')
    assert.equal((await call('integrations.read',{id:'probe'})).data.openedBy.you,true)
    // It can make the address another service sends to, sees it once and closes it.
    const make={id:'edge',service:'agent-service',provider:'cloudflare',revision:0,idempotency_key:randomUUID()}
    const made=async()=>(await w.tool('oncall.integrations.create_source',make,grant(sources))).result.structuredContent
    assert.equal((await made()).address.url,w.origin+'/api/monitoring/edge')
    assert.equal((await made()).address,null)
    assert.equal((await call('integrations.revoke_source',{id:'edge'})).active,false)
    // A person's source stays theirs, and a scope the company did not grant stays closed.
    await json('/api/sources',{id:'typed-in-settings',key:randomBytes(32).toString('hex'),scopes:['agent-service']})
    assert.equal((await call('integrations.revoke_source',{id:'typed-in-settings'})).refused,'native_authority_required')
    assert.equal((await call('integrations.revoke_source',{id:'probe'},alerts)).refused,'insufficient_scope')
    // A replay saves one answer for administrators, and only while its company allows it.
    const ago=hours=>new Date(w.context.now()-hours*3_600_000).toISOString()
    const past={from:ago(48),to:ago(24),events:[{at:ago(30),service:'agent-service',title:'Index lag',urgency:'high'}]}
    const answers=()=>w.db.prepare('SELECT count(*) AS n FROM oc_dry_runs').first('n')
    assert.equal((await call('history.dry_run',past)).cases,1)
    assert.equal(await answers(),1)
    // Withdrawing the enrollment ends its tools at once and leaves the others. Pause ends everything.
    await release.withdraw(alerts)
    assert.ok((await call('alerts.quieten',quiet)).refused)
    await json('/agents/api/pause',{paused:true})
    assert.ok((await call('history.dry_run',past)).refused)
    assert.equal(await answers(),1,'A refused replay saves nothing')
    assert.ok((await call('integrations.revoke_source',{id:'probe'})).refused)
    assert.equal(await send(),201,'A refused revocation leaves the source open')
    await json('/agents/api/pause',{paused:false})
    assert.deepEqual((await call('integrations.revoke_source',{id:'probe'})).openAlerts,[alert.id])
    assert.equal(await send(),401)
    assert.deepEqual((await json('/api/state')).alerts.flatMap(row=>row.quiet??[]).length,1)
    console.log('PASS effect catalogue: an enrolled agent quietens, ends, replays, rotates and revokes; ownership, scope, withdrawal and Pause still refuse')
  } finally {await w.close()}
}
if(import.meta.url===pathToFileURL(process.argv[1]).href)await Promise.all([quietJourney(),effectCatalogueJourney()])
