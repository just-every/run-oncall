import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {agentRuntime} from './agent-door-runtime.mjs'
import {autonomousPolicy} from '../src/modules/agent-door/conformance/crypto.mjs'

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
    assert.match((await call('oncall.alerts.quieten',{alert:noisy,mode:'hold',until:until(60)})).refused,/"reason" is missing/)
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
if(import.meta.url===pathToFileURL(process.argv[1]).href)await quietJourney()
