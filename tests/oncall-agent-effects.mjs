import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { autonomousPolicy, accessToken, canonical, signJws } from '../src/modules/agent-door/conformance/crypto.mjs'
import { agentRuntime } from './agent-door-runtime.mjs'
import { recoveredResolutionTarget } from './oncall-agent-fixtures.mjs'
import { previewSavedFile, completeSavedImport } from '../scripts/move-pagerduty.mjs'

import {fixtureDeployment,localRelease} from './oncall-effect-release.mjs'
import {intakeOriginCase} from './oncall-agent-intake-origin.mjs'

const document=JSON.parse(await readFile(new URL('./fixtures/effect-policy.json',import.meta.url)))
const secret=()=>randomBytes(32).toString('hex')

export async function oncallEffectJourney() {
  const ownerId=document.rules.find(r=>r.class==='customer-send').approver[0].slice(7)
  const w=await agentRuntime({deployment:fixtureDeployment,clock:Date.now(),allowNativeWebhook:true,ownerId,businessId:'9ef6565d-96e8-483c-99ba-a496b0bb2af1'})
  const policyDigest=createHash('sha256').update(canonical(document)).digest('hex')
  let effectsActive=false
  const release=await localRelease(w)
  const scope=name=>effectsActive?({seed:'oncall',scope:release.claim(name).scope,policy:{installation_id:w.context.signer.installationId,seq:w.context.seq,
    revision:w.context.revision,catalogue:document.catalogue,document_sha256:policyDigest,receiver:release.claim(name).receiver}}):{}

  const call=(name,args,overrides={})=>w.tool('oncall.'+name,{...args,...(['drills.inspect','incidents.list'].includes(name)?{}:{idempotency_key:randomUUID()})},{...scope(name),...overrides})
  async function success(name,args) {
    const result=await call(name,args)
    assert.equal(result.result?.isError,false,name+' '+JSON.stringify(result.result?._meta?.['com.runeditrun/error']??result.body.error))
    return result.result.structuredContent
  }
  async function refused(name,args,code) {
    const result=await call(name,args)
    assert.equal(result.result?._meta?.['com.runeditrun/error']?.code??result.body.error?.data?.code,code,name)
    assert.equal(result.result?.structuredContent,undefined)
  }
  const http=async(path,input,status=200)=>{
    const r=await w.http(path,input)
    assert.equal(r.status,status,path)
    return r.json()
  }
  const revisions=new Map()
  const adopt=async(options={})=>{
    const {signer,business}=w.context
    const iat=Math.floor(w.context.now()/1000),revision=options.revision??w.context.revision+1
    const revision_signature=revisions.get(revision)??await signJws(signer.privateKey,signer.kid,'rer-agent-policy-revision+jwt',{
      v:1,iss:signer.issuer,business,revision,document_sha256:createHash('sha256').update(canonical(document)).digest('hex'),
      catalogue:document.catalogue,confirmed_by:ownerId,confirmed_at:new Date(iat*1000).toISOString(),iat,
    })
    revisions.set(revision,revision_signature)
    const response=await w.adopt(document,{receiver_authority:release.authority,catalogue:document.catalogue,revision_signature,...options})
    assert.equal(response.status,200,response.ok?'':await response.text())
    effectsActive=true
    return (await response.json()).door.effects
  }
  try {
    assert.equal((await w.adopt()).status,200)
    const predecessorToken=scope=>accessToken(w.context,{act:{sub:w.context.agentId,name:'Responder assistant',specialist:'oncall-responder'},seed:'oncall',
      scope,policy:{installation_id:w.context.signer.installationId,catalogue:'rer-agent-classes/1',revision:w.context.revision,
        seq:w.context.seq,document_sha256:createHash('sha256').update(canonical(autonomousPolicy())).digest('hex')}})
    const previousToken=await predecessorToken('drills:read'),previousImport=await predecessorToken('imports:write')
    const explicitPolicy=catalogue=>({policy:{catalogue}})
    const known=await w.mcp('tools/list',{},explicitPolicy('rer-agent-classes/1'))
    assert.equal(known.status,200)
    assert.ok(known.result.tools.length)
    const unknown=await w.mcp('tools/list',{},explicitPolicy('rer-agent-classes/future'))
    assert.equal(unknown.status,401)
    const legacy=await http('/api/command',{type:'declare',service:'agent-service',title:'Pre-migration control',severity:'info',summary:'Native incident',alerts:[]})
    await w.db.prepare('DELETE FROM oc_outbox_native_origin').run()
    const legacyResults=[]
    for(let i=0;i<3;i++) legacyResults.push((await http('/api/automation/dispatch',{})).status)
    assert.deepEqual(legacyResults.sort(),['failed','sent','sent'])
    const legacyRequests=await w.outboundRequests()
    assert.equal(legacyRequests.length,3)
    assert.ok(legacyRequests.every(row=>JSON.parse(row.body).incident===legacy.id))
    const owner=(await http('/api/workspace')).member.id
    const source=await readFile('tests/fixtures/pagerduty-aster-quay.json')
    const sourceId=JSON.parse(source).users[0].users[0].id
    const imported=(action,input)=>success('imports.pagerduty',{action,input})
    const queued=await success('incidents.declare',{service:'agent-service',title:'Synthetic queue',severity:'info',summary:'Check frozen webhook work'})
    const guard=await recoveredResolutionTarget(w,'Resolution with unknown webhook audience','agent-service')
    const isolated=await recoveredResolutionTarget(w,'Resolution with no receiver','agent-foreign-service')
    // Model an older installation. It has ordinary rows but no installation-local origin receipts.
    await w.db.prepare('DELETE FROM oc_outbox_native_origin').run()
    const setImports=async enabled=>http('/auth/settings/imports',{enabled})
    const bytes=Buffer.from('{"users":[]}'), hash=createHash('sha256').update(bytes).digest('hex')
    const upload={name:'predecessor.json',bundleSha256:hash,totalBytes:bytes.length,totalChunks:1,index:0,chunkSha256:hash,base64:bytes.toString('base64')}
    const countUploads=()=>w.db.prepare('SELECT COUNT(*) AS count FROM ik_door_uploads').first('count')
    // Before the Business adopts /2, a closed import switch still refuses a /1 agent import and writes nothing.
    await setImports(false)
    const unadopted=await countUploads()
    const early=await w.tool('oncall.imports.pagerduty',{action:'uploads',input:upload,idempotency_key:randomUUID()},{},previousImport)
    assert.equal(early.result?._meta?.['com.runeditrun/error']?.code,'imports_closed')
    assert.equal(await countUploads(),unadopted)
    await setImports(true)
    const receipt=await adopt()
    assert.ok(receipt.surfaces.includes('oncall.incidents.resolve.internal'))
    assert.ok(!receipt.surfaces.includes('oncall.imports.pagerduty.account-adopt'))
    // The owner's switch on Agents is the same switch.
    const turnImports=choice=>http('/agents/api/imports/'+choice,{})
    await turnImports('off')
    await refused('imports.pagerduty',{action:'uploads',input:{}},'imports_closed')
    const beforeUploads=await countUploads()
    const retained=await w.tool('oncall.imports.pagerduty',{action:'uploads',input:upload,idempotency_key:randomUUID()},{},previousImport)
    assert.equal(retained.result?._meta?.['com.runeditrun/error']?.code,'imports_closed')
    assert.equal(await countUploads(),beforeUploads)
    assert.ok((await success('incidents.list',{})).data.some(row=>row.id===guard.id))
    const legacyListing=await w.mcp('tools/list',{},undefined,previousToken)
    assert.equal(legacyListing.status,200)
    await setImports(true)
    await refused('imports.pagerduty',{action:'plan',input:{uploadId:'never-uploaded'}},'upload_not_found')
    const plan=await previewSavedFile(imported,source,'synthetic-pagerduty.json')
    await completeSavedImport(imported,plan)
    assert.equal((await imported('reconcile',{planId:plan.planId})).ok,true)
    const base={planId:plan.planId,reviewedFingerprint:plan.fingerprint,peopleLinks:{[sourceId]:owner}}
    const preview=await imported('account-preview',base)
    const adoption={action:'account-adopt',input:{...base,workspaceFingerprint:preview.workspaceFingerprint}}
    const snapshot=async()=>{const state=await http('/api/state');return {members:state.members,subscriptions:(await http('/api/status')).services.flatMap(s=>s.subscriptions),outbox:state.apiOutbox}}
    const before=await snapshot()
    const held=await call('imports.pagerduty',adoption,scope('account-adopt'))
    assert.equal(held.result?._meta?.['com.runeditrun/error']?.code,'effect_surface_unsupported')
    assert.equal(held.result.structuredContent,undefined)
    assert.deepEqual(await snapshot(),before)
    const undo={planId:plan.planId,reviewedFingerprint:plan.fingerprint}
    const foreign=await call('imports.pagerduty',{action:'undo',input:undo},{act:{sub:'another-responder',name:'Different responder',specialist:'oncall-responder'}})
    assert.equal(foreign.result?.isError,true)
    // Taking records back needs no open door.
    await turnImports('off')
    let reversal
    for (let i=0;i<50 && reversal?.job.state!=='undone';i++) reversal=await imported('undo',undo)
    assert.equal(reversal.job.state,'undone')
    assert.equal(await w.db.prepare('SELECT count(*) AS n FROM move_in_objects').first('n'),0)
    assert.deepEqual(await snapshot(),before)
    await setImports(false)
    const item=before.outbox.find(row=>row.incident===queued.id)
    assert.ok(item)
    await refused('automation.dispatch',{id:item.id,revision:item.revision},'insufficient_scope')
    const dispatched=await http('/api/automation/dispatch',{})
    assert.equal(dispatched.processed,0)
    assert.deepEqual((await snapshot()).outbox,before.outbox)
    await refused('incidents.resolve',{incident:guard.id,revision:guard.revision,summary:'Internal'},'effect_evidence_unavailable')
    assert.deepEqual((await snapshot()).outbox,before.outbox)
    const resolved=await success('incidents.resolve',{incident:isolated.id,revision:isolated.revision,summary:'Internal'})
    assert.equal(resolved.state,'resolved')
    assert.deepEqual((await snapshot()).outbox,before.outbox)
    const service='agent-foreign-service',sourceKey=secret()
    await http('/api/routing/keys',{id:'tested',name:'Synthetic signed Uptime source',provider:'native',authentication:'signed',scope:[service],owner,
      key:sourceKey,revision:0,rules:[],catchAll:service},201)
    const target={service,source:'intake:tested'}
    const prepare=async key=>({...target,id:(await success('drills.prepare',{...target,credential_sha256:createHash('sha256').update(key).digest('hex')})).id})
    const unused=await prepare(secret())
    assert.equal((await success('drills.retire',unused)).state,'retired')
    const key=secret(),drill=await prepare(key)
    const view=await success('drills.inspect',drill)
    assert.deepEqual(view.policy.recipients,[])
    const legacyInspect=await w.tool('oncall.drills.inspect',drill,{},previousToken)
    assert.equal(legacyInspect.result?.isError,false)
    assert.deepEqual(legacyInspect.result.structuredContent.policy.recipients,[])
    assert.equal((await success('drills.enable',{...drill,digest:view.digest})).state,'enabled')
    const signal=async intent=>{
      const timestamp=String(Math.floor(w.context.now()/1000))
      const body=JSON.stringify({source:'intake:drill:'+drill.id,eventId:randomUUID(),service,environment:'production',
        key:drill.id,generation:drill.id,intent,severity:'critical',title:'Isolated Uptime rehearsal',observedAt:new Date(w.context.now()).toISOString()})
      return w.request(w.origin+view.route.endpoint,{method:'POST',body,headers:{'content-type':'application/json',
        authorization:'Bearer '+key,'x-oncall-timestamp':timestamp,'x-oncall-signature':createHmac('sha256',sourceKey).update(timestamp+'.'+body).digest('hex')}})
    }
    assert.equal((await signal('trigger')).status,200)
    assert.equal((await signal('recover')).status,200)
    const tick=await w.request(w.origin+'/cdn-cgi/local/scheduled')
    assert.equal(tick.status,200)
    await tick.text()
    assert.equal((await success('drills.acknowledge',drill)).state,'acknowledged')
    const checked=await success('drills.inspect',drill)
    assert.equal(checked.route.alert.state,'recovered')
    assert.deepEqual(checked.route.paging,{queuedRuns:0,deliveryRecords:0})
    await refused('drills.retire',drill,'effect_evidence_unavailable')
    await http('/agents/api/pause',{paused:true})
    assert.equal((await signal('trigger')).status,401)
    await http('/agents/api/pause',{paused:false})
    assert.equal((await signal('trigger')).status,200)
    await release.withdraw('drills:read drills:write')
    assert.ok((await signal('trigger')).status>=400)
    await adopt({revision:w.context.revision})
    assert.equal((await signal('trigger')).status,401)
    assert.deepEqual((await snapshot()).outbox,before.outbox)
    assert.deepEqual(await w.outboundRequests(),legacyRequests)
    // Retained queue with lost custody: the direct worker must hold it before leasing or signing.
    const stripped=await w.db.prepare("DELETE FROM oc_agent_outbox WHERE outbox IN (SELECT id FROM oc_api_outbox WHERE json_extract(data,'$.incident')=?)").bind(queued.id).run()
    assert.ok(stripped.meta.changes)
    const missing=await http('/api/automation/dispatch',{})
    assert.equal(missing.id,item.id)
    assert.equal(missing.held,'effect_origin_unavailable')
    assert.equal(missing.processed,0)
    assert.deepEqual((await snapshot()).outbox,before.outbox)
    assert.deepEqual(await w.outboundRequests(),legacyRequests)
    const scheduled=await w.request(w.origin+'/cdn-cgi/local/scheduled')
    assert.equal(scheduled.status,200)
    await scheduled.text()
    assert.deepEqual((await snapshot()).outbox,before.outbox)
    assert.deepEqual(await w.outboundRequests(),legacyRequests)
    // A current human session creates a separate operation. The ambiguous older rows cannot starve it.
    const own=await http('/api/command',{type:'declare',service:'agent-service',title:'Positive native-origin control',severity:'info',summary:'Native incident',alerts:[]})
    const delivered=await http('/api/automation/dispatch',{})
    assert.equal(delivered.status,'sent')
    const after=(await snapshot()).outbox
    const sent=after.find(row=>row.id===delivered.id)
    assert.equal(sent.incident,own.id)
    assert.deepEqual(after.filter(row=>row.incident===queued.id),before.outbox.filter(row=>row.incident===queued.id))
    let attempts=await w.outboundRequests()
    assert.equal(attempts.length,legacyRequests.length+1)
    assert.equal(JSON.parse(attempts.at(-1).body).operationId,delivered.id)
    // Drop the next native receipt at the lease commit to exercise the last check before fetch.
    await w.db.prepare(`CREATE TRIGGER fixture_withdraw_origin AFTER UPDATE OF data ON oc_api_outbox
      WHEN json_extract(NEW.data,'$.status')='sending' BEGIN DELETE FROM oc_outbox_native_origin WHERE outbox=NEW.id; END`).run()
    const cutoff=await http('/api/automation/dispatch',{})
    assert.equal(cutoff.status,'terminal')
    assert.equal((await w.outboundRequests()).length,attempts.length)
    console.log('PASS /2 dispatch: legacy and missing delegated custody hold, confirmed native session dispatch reaches signed recorder once')
    await intakeOriginCase(w,http,secret)
    attempts=await w.outboundRequests()
    await adopt({paused:true,revision:w.context.revision,receiver_authority:{epoch:release.authority.epoch+1,bindings:[]}})
    const stopped=await signal('trigger')
    assert.ok(stopped.status>=400)
    assert.deepEqual(await w.outboundRequests(),attempts)
    console.log('PASS signed predecessor read, disabled import door, actor-bound paused PagerDuty import and undo, adoption held, Stop at intake')
    console.log('PASS signed /2: scoped drill trigger and recovery, zero paging/outbox, unused retirement, policy sequence cutoff; internal resolution, unresolved webhook queue/dispatch and native PagerDuty adoption held')
  } finally {await w.close()}
}
