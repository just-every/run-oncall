import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {agentRuntime} from './agent-door-runtime.mjs'
import {fixtureDeployment,localRelease} from './oncall-effect-release.mjs'
import {autonomousPolicy,canonical,signJws} from '../src/modules/agent-door/conformance/crypto.mjs'

const error = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body.error?.data?.code
const fields = {text:'Rollback restored normal operation',rootCause:'Incompatible build',impact:'Elevated error rate'}
const review = material => ({incident:material.incident,revision:material.incidentRevision,
  materialWorkspaceRevision:material.workspaceRevision,...fields,accept:true,idempotency_key:randomUUID()})

async function coordinate(w, claims) {
  const invoke = async (name,args={},write=false) => {
    const auth = claims(name)
    const tools = (await w.mcp('tools/list',{},auth)).result.tools
    const tool = tools.find(row=>row.name==='oncall.'+name)
    assert.ok(tool,name)
    assert.equal(tool.annotations.readOnlyHint,!write)
    const answer = await w.tool(tool.name,write?{idempotency_key:randomUUID(),...args}:args,auth)
    assert.equal(answer.result?.isError,false,name+' '+error(answer))
    return answer.result.structuredContent
  }
  const service = (await invoke('services.list')).data.find(row=>row.id==='agent-foreign-service')
  const [first,second] = (await invoke('responders.list')).data
  let row = await invoke('incidents.declare',{title:'Synthetic review',severity:'warning',summary:'Coordination only',service:service.id},true)
  const update = async (name,args) => row = await invoke(name,{incident:row.id,revision:row.revision,...args},true)
  await update('incidents.acknowledge',{member:first.id,summary:'Investigating'})
  await update('incidents.update',{change:'reassign',member:second.id,reason:'Take lead'})
  assert.equal(row.assignee,second.id)
  await update('notes.add',{text:'Rollback observed'})
  assert.equal(row.timeline.at(-1).metadata.agent.agent.id,w.context.agentId)
  await update('incidents.update',{change:'transition',state:'recovered',summary:'Healthy',evidence:'https://example.invalid/check'})
  await update('incidents.resolve',{summary:'Recovered'})
  await update('actions.create',{title:'Record outcome',priority:'P2',completionPolicy:'evidence',due:'2027-01-12',owner:first.id})
  await update('actions.submit',{action:row.actions[0].id,evidence:'https://example.invalid/link'})
  assert.equal((await invoke('actions.read',{incident:row.id})).data.actions[0].accepted.by,w.context.agentId)
  const material = async () => (await invoke('reviews.read',{id:row.id})).data
  await update('reviews.update',{...review(await material()),accept:false})
  assert.equal(row.reviewAcceptance,undefined)
  assert.equal(row.timeline.at(-1).kind,'review-draft')
  const args = review(await material())
  await update('reviews.update',args)
  const entry = row.timeline.at(-1)
  assert.equal(entry.review.rootCause,fields.rootCause)
  assert.equal(entry.metadata.agent.agent.id,w.context.agentId)
  assert.equal(row.reviewAcceptance.by,entry.actor)
  assert.deepEqual((await material()).accepted,row.reviewAcceptance)
  assert.deepEqual((await invoke('incidents.read',{id:row.id})).data[0].timeline,row.timeline)
  assert.deepEqual(await w.outboundRequests(),[])
  return {row,args,material}
}

async function reviewPolicy() {
  const w = await agentRuntime()
  try {
    const {http,tool,context} = w
    const json = async (path,input) => {
      const response = await http(path,input)
      assert.equal(response.status,200,path)
      return response.json()
    }
    assert.equal((await w.adopt()).status,200)
    const {row,args,material} = await coordinate(w,()=>({}))
    const name = 'oncall.reviews.update'
    assert.deepEqual((await tool(name,args)).result.structuredContent,row)
    const afterReview = {...autonomousPolicy(),reviewers:['sponsor']}
    afterReview.rules.push({id:'inspect',class:'commitment',do:'review'})
    assert.equal((await w.adopt(afterReview)).status,200)
    const reviewed = await tool(name,review(await material()))
    assert.equal(reviewed.decision.disposition,'review')
    assert.equal(reviewed.result.structuredContent.reviewAcceptance.by,context.agentId)
    assert.ok(reviewed.result._meta['com.runeditrun/review'])
    const next = review(await material())
    assert.equal(error(await tool(name,next,{scope:'incidents:read'})),'insufficient_scope')
    await json('/api/command',{type:'declare',service:row.service,title:'New observation',summary:'Unrelated',severity:'info',alerts:[]})
    assert.equal(error(await tool(name,next)),'revision_conflict')
    const correct = review(await material())
    const policy = autonomousPolicy()
    policy.rules.push({id:'check',class:'commitment',do:'approval',approver:['sponsor'],wait:'PT1H'})
    assert.equal((await w.adopt(policy)).status,200)
    const held = await tool(name,{...correct,impact:'Corrected impact'})
    assert.equal(held.result.resultType,'input_required')
    assert.deepEqual(held.decision.classes.map(row=>row.class),['commitment','sensitive'])
    const path = '/agents/api/approvals/'+held.result._meta['com.runeditrun/approval'].id
    const {approval} = await json(path)
    assert.deepEqual((await material()).accepted,reviewed.result.structuredContent.reviewAcceptance)
    const approved = await json(path+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256})
    assert.equal(approved.approval.state,'executed')
    const changed = await material()
    assert.equal(changed.accepted.by,context.agentId)
    assert.equal(changed.assertions.at(-1).metadata.agent.approvers[0].id,(await json('/api/workspace')).member.id)
    const pending = await tool(name,review(changed))
    assert.equal(pending.result.resultType,'input_required')
    assert.equal((await w.adopt(autonomousPolicy(),{revoked:{agents:[],consents:[context.consent]}})).status,200)
    assert.equal((await tool(name,args)).status,401)
    assert.equal((await tool('oncall.reviews.read',{id:row.id})).status,401)
    const archive = await json('/api/archive')
    const record = state => state.incidents.find(item=>item.id===row.id)
    assert.equal(record(archive).reviewAcceptance.impact,'Corrected impact')
    for(const corrupt of [
      incident=>incident.reviewAcceptance.by=incident.timeline.at(-1).metadata.agent.sponsor,
      incident=>delete incident.timeline.at(-1).metadata.agent,
      incident=>incident.timeline.at(-1).review.impact='Substitution',
      incident=>incident.actions[0].accepted.by=incident.actions[0].owner,
    ]) {
      const bad = structuredClone(archive)
      corrupt(record(bad))
      assert.equal((await http('/api/restore',{mode:'replace',archive:bad})).status,400)
      assert.deepEqual(await json('/api/archive'),archive)
    }
    const restored = await w.nativeRequest('/api/restore',{mode:'replace',archive},w.cookie)
    assert.equal(restored.status,200)
    await w.restart()
    const cookies = w.cookie.split('; ').filter(pair=>!pair.startsWith(restored.cookie.split('=')[0]+'='))
    const current = await w.nativeRequest('/api/state',undefined,[...cookies,restored.cookie].join('; '))
    assert.deepEqual(record(current.value),record(archive))
    assert.deepEqual(await w.outboundRequests(),[])
    console.log('PASS scoped coordination, autonomous and held reviews, revision drift, revocation and attributed archive restart')
  } finally { await w.close() }
}

async function qualifiedReview() {
  const document = JSON.parse(await readFile(new URL('./fixtures/effect-policy.json',import.meta.url)))
  const ownerId = document.rules.find(rule=>rule.class==='customer-send').approver[0].slice(7)
  const w = await agentRuntime({deployment:fixtureDeployment,ownerId,clock:Date.now()})
  try {
    const release = await localRelease(w,true)
    const {signer,business} = w.context, iat = Math.floor(w.context.now()/1000)
    const document_sha256 = createHash('sha256').update(canonical(document)).digest('hex')
    const revision = {revision:1,catalogue:document.catalogue,document_sha256}
    const revision_signature = await signJws(signer.privateKey,signer.kid,'rer-agent-policy-revision+jwt',{
      ...revision,v:1,iss:signer.issuer,business,confirmed_by:ownerId,confirmed_at:new Date(iat*1000).toISOString(),iat})
    const response = await w.adopt(document,{receiver_authority:release.authority,catalogue:document.catalogue,revision_signature})
    assert.equal(response.status,200)
    const claims = name => ({seed:'oncall',scope:release.claim(name).scope,policy:{...revision,
      installation_id:signer.installationId,seq:w.context.seq,receiver:release.claim(name).receiver}})
    const {row} = await coordinate(w,claims)
    const uri = 'oncall://incidents/'+row.id+'/review-material'
    const read = () => w.mcp('resources/read',{uri},claims('reviews.read'))
    assert.deepEqual(JSON.parse((await read()).result.contents[0].text).accepted,row.reviewAcceptance)
    await release.withdraw('incidents:read')
    assert.equal((await read()).result,undefined)
    assert.equal((await w.mcp('tools/list',{},claims('reviews.read'))).result.tools.length,0)
    assert.deepEqual(await w.outboundRequests(),[])
    console.log('PASS individually qualified incident tools and resource readback, withdrawal ends discovery and reads')
  } finally { await w.close() }
}

async function serviceAccount() {
  const w = await agentRuntime()
  try {
    const key = randomBytes(32).toString('hex'), service = 'agent-foreign-service'
    const client = await (await w.http('/api/automation/clients',{key,name:'Review writer',services:[service],
      permissions:['incidents:read','incidents:write','responders:read']})).json()
    const api = async (path,input,status=input?201:200,id=randomUUID()) => {
      const response = await w.nativeRequest('/api/v1/'+path,input,'',{authorization:'Bearer '+key,'idempotency-key':id})
      assert.equal(response.status,status,path+' '+response.value.error?.code)
      return response.value
    }
    await api('incidents',undefined,403)
    assert.equal((await w.adopt()).status,200)
    const {entity:incident} = await api('incidents',{type:'declare',title:'Scoped REST',service,severity:'info',summary:'Internal'})
    const path = 'incidents/'+incident, material = path+'/review-material'
    const member = (await api('responders')).data[0].id
    for(const input of [{type:'transition',state:'acknowledged',summary:'Monitoring',member},{type:'note',text:'Observed rollback'},
      {type:'transition',state:'recovered',summary:'Healthy',evidence:'https://example.invalid/check'},
      {type:'transition',state:'resolved',summary:'Complete'}]) {
      await api('incidents',{incident,revision:(await api(path)).revision,...input})
    }
    const {idempotency_key,...args} = review(await api(material))
    const input = {type:'review',...args}
    const receipt = await api('incidents',input,201,idempotency_key)
    assert.deepEqual(await api('incidents',input,200,idempotency_key),receipt)
    const result = await api(material)
    assert.equal(result.accepted.by,client.id)
    assert.equal(result.assertions.at(-1).metadata.agent.client,client.id)
    const foreign = await (await w.http('/api/command',{type:'declare',service:'agent-service',title:'Foreign',severity:'info',summary:'Other',alerts:[]})).json()
    await api('incidents/'+foreign.id+'/review-material',undefined,404)
    assert.equal((await w.http('/api/automation/clients/'+client.id+'/revoke',{revision:client.revision})).status,200)
    await api(material,undefined,401)
    await api('incidents',input,401,idempotency_key)
    const archive = await (await w.http('/api/archive')).json()
    const restored = await w.nativeRequest('/api/restore',{mode:'replace',archive},w.cookie)
    assert.equal(restored.status,200)
    await api(material,undefined,401)
    assert.deepEqual(await w.outboundRequests(),[])
    console.log('PASS REST notes, material, acceptance, service isolation, receipt replay and revoked client')
  } finally { await w.close() }
}

export async function incidentReviews() {
  await qualifiedReview()
  await serviceAccount()
  await reviewPolicy()
}
if (import.meta.main) await incidentReviews()
