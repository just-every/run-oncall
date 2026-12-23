import assert from 'node:assert/strict'
import {createHash,createHmac,randomBytes,randomUUID,webcrypto} from 'node:crypto'
import {directAccount} from './direct-escalation.mjs'
import {completeSavedImport,previewSavedFile} from '../scripts/move-pagerduty.mjs'

const providers=['pingdom','cloudflare','sentry','cloudflare','pingdom']
const code=r=>r.result?._meta?.['com.runeditrun/error']?.code??r.body?.error?.data?.code
const saved=r=>{assert.equal(r.result?.isError,false,code(r));return r.result.structuredContent}
const denied=r=>assert.ok(code(r),'Expected a refusal')
const digest=value=>createHash('sha256').update(value).digest('hex')
async function credential(preparation,key) {
  const publicKey=await webcrypto.subtle.importKey('spki',Buffer.from(preparation.publicKey,'base64'),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt'])
  const bytes=await webcrypto.subtle.encrypt({name:'RSA-OAEP'},publicKey,Buffer.from(key))
  return {envelope:preparation.envelope,ciphertext:Buffer.from(bytes).toString('base64')}
}

async function receive(origin,{provider,endpoint},key) {
  const url=new URL(endpoint),ts=Math.floor(Date.now()/1000)
  assert.equal(url.origin,origin)
  const headers={'content-type':'application/json'}
  let body
  if (provider==='cloudflare') {
    headers['cf-webhook-auth']=key
    body={name:'Search origin',text:'Search timed out',data:{},ts,alert_type:'http_alert_origin_error',
      alert_correlation_id:randomUUID(),alert_event:'ALERT_STATE_EVENT_START'}
  } else if (provider==='pingdom') {
    url.searchParams.set('key',key)
    body={check_id:42,check_type:'HTTP',check_name:'Inventory',previous_state:'UP',current_state:'DOWN',state_changed_timestamp:ts}
  } else {
    body={action:'critical',installation:{uuid:randomUUID()},data:{metric_alert:{id:'17',alert_rule:{id:'7',name:'Inventory latency'},
      date_started:new Date().toISOString(),date_closed:null}}}
    headers['sentry-hook-resource']='metric_alert'
    headers['sentry-hook-signature']=createHmac('sha256',key).update(JSON.stringify(body)).digest('hex')
  }
  const result=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',credentials:'omit'})
  assert.equal(result.status,202,provider)
  await result.body.cancel()
}

// Start with an already paired Business and its existing import consent.
// Only the signed MCP caller is supplied for setup. The other capabilities
// observe durable effects and the network edge after actual local intake.
export async function agentDirect({tool,origin,responder,agentId,observe,outbound},inspect=async()=>{}) {
 const before=await outbound()
 const write=(name,args,auth={},key=randomUUID())=>tool('oncall.'+name,{...args,idempotency_key:key},auth)
 const read=async(name,args)=>saved(await tool('oncall.'+name,args))
 const call=async(action,input)=>saved(await write('imports.pagerduty',{action,input},{scope:'imports:write access:write'}))
 const source=directAccount()
 const services=source.services.services
 services.forEach((s,i)=>{s.integrations=[{id:'PI'+i,type:'vendor_inbound_integration',name:'Shared label',service:{type:'service_reference',id:s.id}}]})
 const upload=()=>previewSavedFile(call,Buffer.from(JSON.stringify(source)),'synthetic.json')
 const plan=await upload()
 const reviewed={planId:plan.planId,reviewedFingerprint:plan.fingerprint}
 const base={...reviewed,peopleLinks:{}}
 const preview=await call('account-preview',base)
 await completeSavedImport(call,plan)
 assert.equal((await call('reconcile',{planId:plan.planId})).ok,true)
 const action={...base,workspaceFingerprint:preview.workspaceFingerprint}
 const [row]=(await call('account-adopt',action)).directPolicies
 const {id}=row
 const policy=()=>read('policies.read_direct',{id})
 const initial=await policy()
 assert.equal(initial.active,false)
 assert.deepEqual(initial.services,services.map(s=>'pagerduty:'+s.id))
 assert.deepEqual(initial.levels.flatMap(l=>l.members),['PU0','PU1','PU0','PU2'].map(t=>'pagerduty:'+t))
 assert.deepEqual(initial.levels.map(l=>l.strategy),[null,null])
 const held=await observe()
 assert.equal((await upload()).planId,plan.planId)
 assert.ok((await call('account-adopt',action)).alreadyAdopted)
 assert.deepEqual(await observe(),held)
 const targets=[]
 for (const [i,provider] of providers.entries()) {
   const service=initial.services[i],integration='PI'+i,key=randomBytes(32).toString('hex')
   const args={...reviewed,service,integration,provider}
   const review=()=>read('integrations.review_receiver',args)
   let pending=await review()
   assert.equal(pending.revision,0)
   if(i===2){
     const stage=saved(await write('integrations.bind_receiver',{...args,revision:0,activate:false}))
     assert.equal(stage.active,false)
     pending=await review()
     assert.equal(pending.staged,true)
     assert.deepEqual(pending.route,stage.route)
   }
   const command={...args,revision:pending.revision,activate:true,credential:i===1?{sha256:digest(key)}:await credential(pending.preparation,key)}
   const bind=(overrides={},auth={},nonce)=>write('integrations.bind_receiver',{...command,...overrides},auth,nonce)
   const stable=await observe()
   if (!i) {
     assert.equal(code(await bind({},responder)),'native_authority_required')
     denied(await bind({},{scope:'endpoints:write'}))
     for(const wrong of [{service:initial.services[1]},{integration:'missing'},{service:'foreign'},{activate:false},
       {reviewedFingerprint:'0'.repeat(64)},{integration:'PI1',service:initial.services[1]}])denied(await bind(wrong))
   } else denied(await bind({credential:{sha256:digest(targets[0].key)}}))
   assert.deepEqual(await observe(),stable)
   const nonce=randomUUID(),receiver=saved(await bind({},{},nonce))
   assert.deepEqual(saved(await bind({},{},nonce)),receiver)
   denied(await bind())
   assert.deepEqual(await review(),receiver)
   assert.deepEqual(receiver.route.rules.map(r=>r.target.service),[service])
   assert.equal(receiver.active,true)
   assert.equal(receiver.provider,provider)
   assert.ok(!JSON.stringify(receiver).includes(key))
   targets.push({key,receiver})
 }
 const inventory=(await read('integrations.read',{})).data
 const agent={kind:'agent',id:agentId,name:'Responder assistant',you:true}
 for(const {receiver:r} of targets)
   assert.deepEqual(inventory.find(x=>x.id==='intake:'+r.id),{id:'intake:'+r.id,provider:r.provider,service:r.service,active:true,openedBy:agent,lastUsed:null})
 // A reviewed receiver keeps its own tools: having bound it does not let the address tools change it.
 for(const name of ['revoke_source','rotate_source'])
   assert.match(JSON.parse((await write('integrations.'+name,{id:targets[0].receiver.id})).result.content[0].text).reason,/revoke_receiver/)
 const member=initial.levels[0].members[0]
 const rules=()=>read('policies.read_notifications',{member})
 const rule={member,revision:(await rules()).revision,texting:true,contacts:[{id:'mobile',type:'sms',label:'Mobile',address:'',countryCode:null}],
   rules:[{id:'now',contact:'mobile',delayMinutes:0,urgency:'high'}]}
 const add=(overrides={},auth={})=>write('policies.add_notifications',{...rule,...overrides},auth)
 const idle=await observe()
 denied(await add({texting:false}))
 denied(await add({member:'foreign'}))
 assert.equal(code(await add({},responder)),'native_authority_required')
 denied(await add({},{scope:'policies:read'}))
 assert.deepEqual(await observe(),idle)
 const stored=saved(await add())
 assert.deepEqual(stored.rules,rule.rules)
 const {addition,...contents}=stored
 const {additions,outstanding,...readback}=await rules()
 assert.deepEqual(readback,contents)
 assert.deepEqual(additions,[addition])
 denied(await add({revision:stored.revision,enabled:false}))
 denied(await add({revision:stored.revision,contacts:[],rules:[{...rule.rules[0],id:'duplicate'}]}))
 denied(await add())
 assert.deepEqual(await policy(),initial)
 const activation={services:initial.services,levels:initial.levels.map(l=>({members:l.members,strategy:'assign_to_everyone'})),texting:false}
 const command={id,revision:initial.revision,activation}
 const change=(args,auth={},key)=>write('policies.set_direct',args,auth,key)
 const stable=await observe()
 assert.equal(code(await change(command,responder)),'native_authority_required')
 denied(await change(command,{scope:'policies:read'}))
 for(const invalid of [{...activation,texting:undefined},{...activation,levels:[]},{...activation,services:activation.services.slice(1)},{...activation,levels:[activation.levels[0],{members:['foreign'],strategy:'round_robin'}]}])
   denied(await change({...command,activation:invalid}))
 assert.deepEqual(await observe(),stable)
 const nonce=randomUUID(),enabled=saved(await change(command,{},nonce))
 assert.deepEqual(saved(await change(command,{},nonce)),enabled)
 assert.equal(enabled.active,true)
 assert.equal(enabled.texting,false)
 assert.deepEqual(await policy(),enabled)
 await inspect('off')
 for(const {receiver,key} of targets) {
   await receive(origin,receiver,key)
   const {alerts}=(await read('alerts.list',{service:receiver.service})).data
   assert.equal(alerts.length,1)
   const [{routing}]=alerts[0].observations
   assert.deepEqual([routing.service,routing.key,routing.rule],[receiver.service,receiver.id,'adopted-service'])
 }
 const snapshot=await observe()
 assert.deepEqual(snapshot.audit.filter(a=>a.agent===agentId).map(a=>a.kind).sort(),
   ['direct-escalation','notification-rules','routing-key',...providers.map(()=> 'routing-key')])
 assert.equal(snapshot.runs.length,5)
 for (const run of snapshot.runs) {
   assert.equal(run.records[0].state,'stopped')
   assert.equal(run.state,'running')
 }
 const pause={id,revision:enabled.revision,activation:null}
 denied(await change({...pause,revision:initial.revision}))
 denied(await change(pause,responder))
 assert.equal((await policy()).active,true)
 const paused=saved(await change(pause))
 assert.equal(paused.active,false)
 assert.ok((await observe()).runs.every(r=>r.state==='stopped'))
 assert.deepEqual(await policy(),paused)
 await inspect('paused')
 const on=saved(await change({...command,revision:paused.revision,activation:{...activation,texting:true}}))
 assert.equal(on.texting,true)
 await inspect('allowed')
 const final=saved(await change({...pause,revision:on.revision}))
 assert.equal(final.active,false)
 const quiet=saved(await add({revision:stored.revision,contacts:[],rules:[{...rule.rules[0],id:'quiet',delayMinutes:1,enabled:false}]}))
 assert.equal(quiet.rules.at(-1).enabled,false)
 const removed=saved(await write('policies.undo_notifications',{member,revision:quiet.revision,addition:quiet.addition.id}))
 assert.deepEqual(removed.rules,stored.rules)
 assert.equal(removed.recalled,false)
 const target=targets[2].receiver.revoke
 const grants=async()=>(await read('integrations.read_receiver_access',target)).effectiveGrants
 assert.deepEqual(await grants(),[target.id])
 denied(await write('integrations.revoke_receiver',target,responder))
 const retired=saved(await write('integrations.revoke_receiver',target))
 assert.equal(retired.active,false)
 assert.deepEqual(await grants(),[])
 denied(await write('integrations.revoke_receiver',target))
 assert.deepEqual((await read('integrations.read',{})).data.find(x=>x.id==='intake:'+target.id).closedBy,agent)
 assert.deepEqual(await outbound(),before)
 console.log('PASS signed MCP only, five Pingdom/Cloudflare/Sentry receiver rules and routed alerts, notifications, assignments, both texting decisions, role/scope denials, audit, repeat, pause, zero outbound')
 return {...command,revision:final.revision}
}

// Read-only observations are separate from the signed migration surface.
export function directObservations(db) {
  return async()=>{
    const [workspace,audit,runs]=await db.batch([
      db.prepare('SELECT revision FROM workspace_control WHERE id=1'),
      db.prepare("SELECT json_extract(data,'$.kind') kind,json_extract(data,'$.metadata.agent.agent.id') agent FROM oc_audit WHERE json_extract(data,'$.kind') IN ('routing-key','notification-rules','direct-escalation') AND (json_extract(data,'$.text') LIKE '%pagerduty:PS%' OR json_extract(data,'$.text') LIKE '%pagerduty:PU%' OR json_extract(data,'$.text') LIKE '%pagerduty:PE%') ORDER BY ordinal"),
      db.prepare("SELECT json_extract(data,'$.onCall') AS run FROM oc_alerts WHERE json_extract(data,'$.service') LIKE 'pagerduty:PS%' ORDER BY ordinal"),
    ])
    return {revision:workspace.results[0].revision,audit:audit.results,runs:runs.results.map(r=>JSON.parse(r.run))}
  }
}
