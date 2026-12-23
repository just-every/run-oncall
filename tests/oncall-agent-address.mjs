import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {autonomousPolicy} from '../src/modules/agent-door/conformance/crypto.mjs'
import {agentRuntime} from './agent-door-runtime.mjs'
import {snsSigner} from './sns-signer.mjs'

const create='oncall.integrations.create_source',rotate='oncall.integrations.rotate_source',revoke='oncall.integrations.revoke_source'
const service='agent-service',greeting={text:'Hello World! This is a test message sent from https://cloudflare.com. If you can see this, your webhook is configured properly.'}
const failed=reply=>reply.result?._meta?.['com.runeditrun/error']?.code??reply.body?.error?.data?.code
const why=reply=>JSON.parse(reply.result.content[0].text)
/** The finished answer, the same in the text an agent reads and in its structured form. */
const answer=reply=>{
  assert.equal(reply.result?.isError,false,JSON.stringify(reply.body).slice(0,900))
  assert.deepEqual(why(reply),reply.result.structuredContent)
  assert.match(reply.headers.get('cache-control')??'',/no-store/)
  return reply.result.structuredContent
}

/** The company's agent makes the address another service sends alerts to, and a person only pastes it there.
 * The one substitute is the AWS edge that serves its signing certificate and takes the confirmation. */
export async function addressJourney() {
  const aws=await snsSigner(),confirmed=[]
  const w=await agentRuntime({clock:Date.now(),pagingRecorder:{fetch(request){
    if(new URL(request.url).searchParams.get('Action')==='ConfirmSubscription')confirmed.push(request.url)
    return aws.edge(request)??assert.fail('Only the AWS edge may be contacted: '+request.url)
  }}})
  const secrets=[]
  try {
    const json=async(path,input,status=200)=>{const r=await w.http(path,input);assert.equal(r.status,status,path+' '+await r.clone().text());return r.json()}
    const state=()=>json('/api/state'),call=(name,args,overrides)=>w.tool(name,{idempotency_key:randomUUID(),...args},overrides)
    const post=async(address,body,headers={})=>{const r=await w.request(address.url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});return {status:r.status,value:await r.json()}}
    const alertOf=async id=>(await state()).alerts.filter(row=>row.source==='intake:'+id)
    const source=async id=>(await state()).intakeSources.find(row=>row.id===id)
    assert.equal((await w.adopt()).status,200)
    const owner=(await json('/api/workspace')).member
    const correlation=randomBytes(16).toString('hex')
    const cloudflare=(event,ts)=>({name:'Origin health',text:'Origin is down',data:{},ts,alert_correlation_id:correlation,alert_event:'ALERT_STATE_EVENT_'+event,alert_type:'http_alert_origin_error'})

    // What cannot work is refused by the name of the argument, and makes nothing.
    const make={id:'edge-alerts',service,provider:'cloudflare',revision:0}
    for(const [args,field] of [[{...make,provider:undefined},'credential'],[{...make,credential:{sha256:'0'.repeat(64)}},'credential'],[{...make,provider:'sns'},'aws'],
      [{...make,aws:{account:aws.account,region:aws.region,topic:aws.topic}},'aws'],[{...make,id:'edge.alerts'},'id'],[{...make,provider:undefined,name:'Edge',credential:{sha256:'0'.repeat(64)}},'name'],[{...make,provider:'sentry'},'provider']]) {
      const wrong=await call(create,args)
      assert.equal(failed(wrong),'invalid_arguments',field);assert.equal(why(wrong).problems[0].field,field);assert.ok(why(wrong).message.includes(field))
    }
    assert.equal(failed(await call(create,{...make,service:'nowhere'})),'not_found')
    assert.equal(failed(await call(create,make,{scope:'integrations:read'})),'insufficient_scope')
    assert.equal((await state()).intakeSources?.length??0,0,'A refusal makes no address')

    // Oncall fails after making the address and before showing it. The same call again makes nothing new and shows it.
    const lost={...make,idempotency_key:randomUUID()}
    await w.db.exec("CREATE TRIGGER lose_answer BEFORE INSERT ON oc_admin_audit WHEN NEW.kind='source.key-reveal' BEGIN SELECT RAISE(ABORT,'synthetic loss before showing'); END")
    const first=await w.tool(create,lost).catch(error=>error)
    await w.db.exec('DROP TRIGGER lose_answer')
    assert.notEqual(first.result?.isError,false,'The address does not leave without its record')
    assert.equal((await state()).intakeSources.length,1,'The address was made')
    const shown=answer(await w.tool(create,lost))
    assert.equal((await state()).intakeSources.length,1,'The repeat makes no second address')
    const secret=shown.address.secret.value;secrets.push(secret)
    assert.deepEqual([shown.id,shown.provider,shown.service,shown.address.url,shown.address.secret.field],['edge-alerts','cloudflare',service,w.origin+'/api/monitoring/edge-alerts','Secret'])
    assert.match(shown.address.paste,/Cloudflare/)

    // Once means once. A repeat says when it was shown and what to do, never the address.
    const again=answer(await w.tool(create,lost))
    assert.deepEqual([again.id,again.key,again.address,again.shown_at],[shown.id,shown.key,null,shown.shown_at])
    assert.match(again.next,/rotate_source/)
    assert.equal(failed(await w.tool(create,{...lost,id:'other'})),'idempotency_conflict')
    assert.equal(failed(await call(create,make)),'revision_conflict')

    // Cloudflare's own greeting, a start and an end work with exactly what the person pasted.
    const header={'cf-webhook-auth':secret},ts=Math.floor(Date.now()/1000)
    assert.equal((await post(shown.address,greeting,{'cf-webhook-auth':randomBytes(32).toString('hex')})).status,401)
    assert.deepEqual([(await post(shown.address,greeting,header)).status,(await alertOf('edge-alerts')).length],[200,0])
    const read=async id=>answer(await w.tool('oncall.integrations.read',{id})).data
    assert.ok((await read('edge-alerts')).lastUsed,'The greeting shows that the address was used')
    assert.equal((await post(shown.address,cloudflare('START',ts),header)).status,202)
    assert.deepEqual((await alertOf('edge-alerts')).map(row=>[row.service,row.state]),[[service,'active']])
    assert.equal((await post(shown.address,cloudflare('END',ts+1),header)).status,202)
    assert.equal((await alertOf('edge-alerts'))[0].state,'recovered')

    // Amazon: the whole URL is the address. AWS confirms the subscription, then an alarm opens and recovers.
    const topic={account:aws.account,region:aws.region,topic:aws.topic}
    const cloudwatch=answer(await call(create,{id:'cloudwatch',service,provider:'sns',name:'Production alarms',aws:topic,revision:0}))
    assert.equal(cloudwatch.address.secret,null);secrets.push(cloudwatch.address.url.split('/').at(-1))
    assert.equal((await source('cloudwatch')).sns.status,'awaiting confirmation')
    assert.equal((await post(cloudwatch.address,aws.signed('SubscriptionConfirmation'))).status,202)
    assert.deepEqual([(await source('cloudwatch')).sns.status,confirmed.length],['confirmed',1])
    assert.equal((await post(cloudwatch.address,aws.alarm('ALARM'))).status,202)
    assert.deepEqual((await alertOf('cloudwatch')).map(row=>[row.service,row.state]),[[service,'active']])
    assert.equal((await post(cloudwatch.address,aws.alarm('OK',1000))).status,202)
    assert.equal((await alertOf('cloudwatch'))[0].state,'recovered')

    // Another agent and an agent's own old key change nothing. A new key is shown once in the same way.
    const stranger={act:{sub:'another-agent',name:'Another agent',specialist:'oncall-responder'}}
    for(const name of [rotate,revoke]) {
      const other=await call(name,{id:'edge-alerts'},stranger)
      assert.equal(failed(other),'native_authority_required');assert.match(why(other).reason,/Another agent, .*opened source/)
    }
    assert.equal(why(await call(rotate,{id:'edge-alerts',credential:{sha256:'1'.repeat(64)}})).problems[0].field,'credential')
    const turn={id:'edge-alerts',idempotency_key:randomUUID()},turned=answer(await w.tool(rotate,turn)),newSecret=turned.address.secret.value
    secrets.push(newSecret)
    assert.deepEqual([(await post(shown.address,greeting,header)).status,(await post(turned.address,greeting,{'cf-webhook-auth':newSecret})).status],[401,200])
    assert.equal(answer(await w.tool(rotate,turn)).address,null)
    assert.match(answer(await w.tool(create,lost)).next,/another key/,'The first call never shows a later key')

    // Nothing Oncall stores or exports holds the address: only its digest and a sealed copy for administrators.
    const tables=(await w.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").all()).results
    const stored=JSON.stringify(await Promise.all(tables.map(async({name})=>(await w.db.prepare('SELECT * FROM "'+name+'"').all()).results)))+JSON.stringify([await state(),await json('/api/archive')])
    for(const value of secrets)assert.ok(!stored.includes(value),'A stored record holds an address')

    // The administrator sees who made it, reads the key and can take the address over.
    const history=(await state()).audit.filter(row=>row.metadata?.agent&&row.text.includes('edge-alerts'))
    assert.deepEqual(history.map(row=>[row.kind,row.text.split(' ')[0]]),[['routing-key','Configured'],['routing-key','Showed'],['routing-key','Configured'],['routing-key','Showed']])
    assert.ok(history.every(row=>row.metadata.agent.agent.id===w.context.agentId&&row.metadata.agent.for.id===owner.id))
    assert.equal((await json('/api/integrations/intake/edge-alerts/reveal',{})).key,newSecret)
    assert.equal((await read('edge-alerts')).openedBy.you,true)
    const held=await source('edge-alerts'),own=randomBytes(32).toString('hex')
    await json('/api/routing/keys',{id:held.id,name:held.name,provider:held.provider,scope:held.routing.scope,owner:held.routing.owner,key:own,revision:held.revision})
    assert.equal((await read('edge-alerts')).openedBy.kind,'person')
    assert.match(why(await call(revoke,{id:'edge-alerts'})).reason,/A person holds source/)
    // An administrator closes the other one. The agent learns it, and its old call does not bring it back.
    await json('/api/intake/sources/cloudwatch/revoke',{revision:(await source('cloudwatch')).revision})
    assert.equal((await post(cloudwatch.address,aws.alarm('ALARM',2000))).status,401)
    assert.deepEqual([(await read('cloudwatch')).active,(await read('cloudwatch')).closedBy.kind],[false,'person'])

    // The connection breaks while the address is on its way. A repeat says it was shown, and a new key replaces it.
    const cut={...make,id:'edge-two',idempotency_key:randomUUID()}
    assert.equal((await w.discardToolResponse(create,cut)).bodyRead,false)
    const missed=answer(await w.tool(create,cut))
    assert.deepEqual([missed.id,missed.address,typeof missed.shown_at],['edge-two',null,'string'])
    // The agent closes its own. Its alert stays, and its ID is spent.
    const third=answer(await call(rotate,{id:'edge-two'})),two={'cf-webhook-auth':third.address.secret.value}
    assert.equal((await post(third.address,cloudflare('START',ts+2),two)).status,202)
    const closed=answer(await call(revoke,{id:'edge-two'}))
    assert.deepEqual(closed.openAlerts,(await alertOf('edge-two')).map(row=>row.id));assert.equal(closed.openAlerts.length,1)
    assert.equal((await post(third.address,greeting,two)).status,401)
    assert.deepEqual([(await read('edge-two')).closedBy.you,(await read('edge-two')).effectiveGrants],[true,[]])
    assert.equal(failed(await call(create,{...make,id:'edge-two'})),'revision_conflict')
    console.log('PASS an agent makes an alert address: shown once, never stored, works for Cloudflare and Amazon, rotates, closes, and an administrator sees and takes over')

    // Held for approval: nobody but the agent gets the address, and only after a person said yes.
    assert.equal((await w.adopt({...autonomousPolicy(),rules:[{id:'hold',class:'*',do:'approval',approver:['sponsor'],wait:'PT1H'}]})).status,200)
    const wait={...make,id:'edge-held',idempotency_key:randomUUID()},asked=await w.tool(create,wait),handle=asked.result._meta['com.runeditrun/approval']
    assert.ok(handle,JSON.stringify(asked.body));assert.equal(await source('edge-held'),undefined)
    const {approval}=await json('/agents/api/approvals/'+handle.id)
    assert.match(JSON.stringify(approval.summary),/cloudflare can send alerts for/)
    const done=(await json('/agents/api/approvals/'+handle.id+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256})).approval
    assert.equal(done.state,'executed')
    const revealAudits=()=>w.db.prepare("SELECT count(*) AS n FROM oc_admin_audit WHERE kind='source.key-reveal' AND outcome='accepted'").first('n'),before=await revealAudits()
    // Pause, Stop and withdrawal come before showing it.
    await json('/agents/api/pause',{paused:true});assert.ok(failed(await w.tool(create,wait)));await json('/agents/api/pause',{paused:false})
    await w.db.prepare('UPDATE bs_settings SET stopped=1 WHERE singleton=1').run()
    const halted=await w.tool(create,wait);assert.ok(!JSON.stringify(halted.body).includes('/api/monitoring/'),'Stop shows no address')
    await w.db.prepare('UPDATE bs_settings SET stopped=0 WHERE singleton=1').run()
    assert.equal(await revealAudits(),before)
    const [one,other]=await Promise.all([w.tool(create,wait),w.tool(create,wait)])
    const carried=[one,other].filter(reply=>reply.result?.structuredContent?.address)
    assert.equal(carried.length,1,'Two repeats at once: one of them carries the address')
    assert.equal(await revealAudits(),before+1)
    assert.equal((await post(carried[0].result.structuredContent.address,greeting,{'cf-webhook-auth':carried[0].result.structuredContent.address.secret.value})).status,200)
    // A withdrawn agent's address keeps taking alerts until somebody closes it, but the agent is shown nothing more.
    const late={...make,id:'edge-late',idempotency_key:randomUUID()},waiting=(await w.tool(create,late)).result._meta['com.runeditrun/approval']
    const opened=(await json('/agents/api/approvals/'+waiting.id)).approval
    await json('/agents/api/approvals/'+waiting.id+'/approve',{revision:opened.revision,summary_sha256:opened.summary_sha256})
    assert.equal((await w.adopt(autonomousPolicy(),{revoked:{agents:[w.context.agentId],consents:[]}})).status,200)
    assert.ok(!JSON.stringify((await w.tool(create,late)).body).includes('/api/monitoring/'))
    assert.equal((await source('edge-late')).active,true)
    console.log('PASS a held address waits for a person, and Pause, Stop and withdrawal show nothing')
  } finally {await w.close()}
}
/** Each provider's address, exactly as given, admits that provider's own message. */
export async function everyProvider() {
  const w=await agentRuntime({clock:Date.now(),pagingRecorder:{fetch(request){assert.fail('Nothing leaves: '+request.url)}}})
  try {
    assert.equal((await w.adopt()).status,200)
    const at=new Date().toISOString(),alerts=[{status:'firing',labels:{alertname:'disk',severity:'critical'},annotations:{summary:'Disk full'},startsAt:at,endsAt:'0001-01-01T00:00:00Z',fingerprint:'disk',generatorURL:''}]
    const group=version=>({version,receiver:'Oncall',groupKey:'disk',status:'firing',groupLabels:{},commonLabels:{},commonAnnotations:{},alerts})
    const message={
      pagerduty:key=>({routing_key:key,event_action:'trigger',dedup_key:'disk',payload:{summary:'Disk full',source:'host-1',severity:'critical'}}),
      opsgenie:()=>({alias:'disk',message:'Disk full',priority:'P1'}),splunk:()=>({entity_id:'disk',entity_display_name:'Disk full',message_type:'CRITICAL'}),
      alertmanager:()=>group('4'),grafana:()=>group('1'),
      datadog:()=>({id:'event-1',alert_id:'disk',alert_cycle_key:'disk',alert_scope:'',alert_transition:'Triggered',date:Date.now(),alert_type:'error',tags:'',title:'Disk full',body:''}),
      pingdom:()=>({check_id:42,check_type:'HTTP',check_name:'Shop',previous_state:'UP',current_state:'DOWN',state_changed_timestamp:Math.floor(Date.now()/1000),check_params:{}}),
    }
    for(const [provider,body] of Object.entries(message)) {
      const made=answer(await w.tool(create,{id:'from-'+provider,service,provider,revision:0,idempotency_key:randomUUID()})),{url,secret}=made.address
      const r=await w.request(url,{method:'POST',headers:{'Content-Type':'application/json',...(secret?.field.startsWith('Authorization')?{Authorization:secret.value}:{})},body:JSON.stringify(body(secret?.value))})
      assert.ok([200,202].includes(r.status),provider+' '+r.status+' '+await r.text())
      const state=await (await w.http('/api/state')).json()
      assert.deepEqual(state.alerts.filter(row=>row.source==='intake:from-'+provider).map(row=>[row.service,row.state]),[[service,'active']],provider)
      assert.equal(state.intakeSources.find(row=>row.id==='from-'+provider).routing.owner,state.members.find(row=>row.role==='admin').id)
    }
    // The key an agent generates itself still works the way it did, and its ID stays its own.
    const digest=createHash('sha256').update(randomBytes(32)).digest('hex')
    assert.ok(answer(await w.tool(create,{id:'own-sender',service,credential:{sha256:digest},revision:0,idempotency_key:randomUUID()})).endpoint)
    assert.equal(failed(await w.tool(create,{id:'own-sender',service,provider:'grafana',revision:0,idempotency_key:randomUUID()})),'revision_conflict')
    console.log('PASS every offered provider posts to the address exactly as given')
  } finally {await w.close()}
}
if(import.meta.url===pathToFileURL(process.argv[1]).href)await Promise.all([addressJourney(),everyProvider()])
