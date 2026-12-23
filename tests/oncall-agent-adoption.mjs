import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {completeSavedImport,previewSavedFile} from '../scripts/move-pagerduty.mjs'
import {autonomousPolicy} from '../src/modules/agent-door/conformance/crypto.mjs'
import {agentRuntime} from './agent-door-runtime.mjs'

export async function adoptionConsent() {
  const w=await agentRuntime({clock:Date.now()})
  try {
    const json=async path=>{
      const response=await w.http(path)
      assert.equal(response.status,200,path)
      return response.json()
    }
    const accessState=async()=>({
      members:(await json('/api/state')).members,
      subscriptions:(await json('/api/status')).services.flatMap(service=>service.subscriptions),
    })
    const policy=async limit=>{
      const document=autonomousPolicy()
      document.rules=[{id:'prepare',class:'standard',do:'autonomous'},{id:'hold-access',class:'access',do:'blocked'}]
      if(limit!==undefined) document.rules.push({id:'reviewed-people',class:'access',direction:'widens',max:limit,do:'autonomous'})
      assert.equal((await w.adopt(document)).status,200)
    }
    const both='imports:write access:write'
    const call=(action,input,scope=both)=>w.tool('oncall.imports.pagerduty',{action,input,idempotency_key:randomUUID()},{scope})
    const success=async(action,input)=>{
      const reply=await call(action,input)
      assert.equal(reply.result?.isError,false,action)
      return reply.result.structuredContent
    }
    const refused=async(p,code)=>{
      const reply=await p
      assert.equal(reply.result?._meta?.['com.runeditrun/error']?.code??reply.body.error?.data?.code,code)
      assert.ok(!reply.result?.structuredContent)
    }
    await policy()
    const account=JSON.parse(await readFile('tests/fixtures/pagerduty-aster-quay.json'))
    const sourceId=account.users[0].users[0].id
    account.users[0].users[2].role='admin'
    // One vendor monitor, so the owner can be asked to let it in after the move.
    Object.assign(account.integrations[0].integration,{type:'vendor_inbound_integration',name:'Ticket page check'})
    account.services[0].services[0].integrations[0].type='vendor_inbound_integration_reference'
    const file=Buffer.from(JSON.stringify(account))
    const owner=(await json('/api/workspace')).member
    // A company agent learns from each refusal what to send instead.
    const reason=async(action,input)=>(await call(action,input)).result?._meta?.['com.runeditrun/error']?.reason
    assert.match(await reason('uploads',{name:'account.json'}),/^uploads is missing bundleSha256, totalBytes, totalChunks, index, chunkSha256, base64\./)
    assert.match(await reason('plan',{uploadId:'never-uploaded'}),/^There is no upload with this uploadId\./)
    const plan=await previewSavedFile(success,file,'synthetic-pagerduty.json')
    const base={planId:plan.planId,reviewedFingerprint:plan.fingerprint,peopleLinks:{[sourceId]:owner.id}}
    await completeSavedImport(success,plan)
    assert.equal((await success('reconcile',{planId:plan.planId})).ok,true)
    const preview=await success('account-preview',base)
    const args={...base,workspaceFingerprint:preview.workspaceFingerprint}
    const before=await accessState()
    await refused(call('account-adopt',args),'policy_blocked')
    assert.deepEqual(await accessState(),before)
    // An owner who is asked first reads who gets in, not only how many.
    const asking=autonomousPolicy()
    asking.rules=[{id:'prepare',class:'standard',do:'autonomous'},{id:'ask-access',class:'access',do:'approval',approver:['sponsor'],wait:'PT1H'}]
    assert.equal((await w.adopt(asking)).status,200)
    const held=(await call('account-adopt',args)).result._meta['com.runeditrun/approval']
    const {items}=(await json('/agents/api/approvals/'+held.id)).approval.summary
    const named=title=>items.find(item=>item.startsWith(title+': '))?.slice(title.length+2).split(', ')??[]
    assert.deepEqual(named('Already here, unchanged'),[preview.people.find(p=>p.pagerdutyUserId===sourceId).name])
    assert.equal(['Already here, unchanged','New administrators','New responders','New viewers','Added without access'].flatMap(named).length,preview.people.length)
    assert.ok(named('New administrators').length&&named('New responders').length)
    assert.ok(items.some(item=>/A new administrator needs their own sign-in to open an alert/.test(item)))
    await policy(preview.people.length-1)
    await refused(call('account-adopt',args),'policy_blocked')
    assert.deepEqual(await accessState(),before)
    await policy(preview.people.length)
    await refused(call('account-adopt',args,'imports:write'),'insufficient_scope')
    assert.deepEqual(await accessState(),before)
    const reply=await call('account-adopt',args)
    assert.equal(reply.result?.isError,false)
    assert.equal(reply.result.structuredContent.alreadyAdopted,false)
    assert.deepEqual(reply.decision.classes.map(({class:cls,facts})=>[cls,facts.measure,facts.direction]),[['access',preview.people.length,'widens']])
    const after=await accessState()
    assert.equal(after.members.length-before.members.length,35)
    assert.equal(after.subscriptions.filter(s=>s.active).length-before.subscriptions.filter(s=>s.active).length,4)
    assert.equal(after.subscriptions.length-before.subscriptions.length,5)
    assert.deepEqual(after.members.find(member=>member.id===owner.id),owner)
    assert.equal((await success('account-adopt',args)).alreadyAdopted,true)
    assert.deepEqual(await accessState(),after)
    // A monitor's approval names it. Unrelated work in the workspace does not spoil it; a change to its own service does.
    asking.rules.push({id:'alerts',class:'live',do:'autonomous'})
    assert.equal((await w.adopt(asking)).status,200)
    const bind=(credential,service='pagerduty:PSV0000')=>w.tool('oncall.integrations.bind_receiver',{planId:plan.planId,reviewedFingerprint:plan.fingerprint,integration:'PIN0000',service,provider:'pingdom',
      revision:0,activate:true,credential:{sha256:credential},idempotency_key:randomUUID()},{scope:'endpoints:write imports:write'})
    const waiting=async reply=>{
      const handle=reply.result?._meta?.['com.runeditrun/approval'];assert.ok(handle,JSON.stringify(reply))
      return (await json('/agents/api/approvals/'+handle.id)).approval
    }
    const request=await waiting(await bind('a'.repeat(64)))
    assert.ok(request.summary.items.some(item=>item.includes('Pingdom “Ticket page check”')),JSON.stringify(request.summary))
    assert.ok(request.summary.items.some(item=>item.includes('Ticket exchange')))
    const other=await w.tool('oncall.services.create',{id:'unrelated',name:'Unrelated',environment:'production',owner:null,runbook:[],pager:'',dependencies:[],revision:0,idempotency_key:randomUUID()},{scope:'services:write'})
    assert.equal(other.result?.isError,false,JSON.stringify(other))
    const pressed=await w.http('/agents/api/approvals/'+request.id+'/approve',{revision:request.revision,summary_sha256:request.summary_sha256})
    assert.equal((await pressed.json()).approval.state,'executed','Unrelated work leaves a waiting monitor approval valid')
    // After a move back the closed monitor stays closed. The agent hears it before the owner is asked to press.
    const approve=async approval=>(await (await w.http('/agents/api/approvals/'+approval.id+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256})).json()).approval.state
    const about={planId:plan.planId,reviewedFingerprint:plan.fingerprint,integration:'PIN0000',service:'pagerduty:PSV0000',provider:'pingdom'},scope={scope:'integrations:read endpoints:write imports:write'}
    const review=async()=>(await w.tool('oncall.integrations.review_receiver',about,scope)).result.structuredContent
    assert.equal(await approve(await waiting(await w.tool('oncall.integrations.revoke_receiver',{...(await review()).revoke,idempotency_key:randomUUID()},scope))),'executed')
    const again=(revision,more)=>w.tool('oncall.integrations.bind_receiver',{...about,revision,...more,idempotency_key:randomUUID()},scope)
    for(const more of [{activate:true,credential:{sha256:'b'.repeat(64)}},{activate:false}]){
      const closed=await again(2,more)
      assert.ok(!closed.result?._meta?.['com.runeditrun/approval'],'Nobody is asked to approve what the commit would refuse')
      assert.match(JSON.stringify(closed),/was closed and cannot be opened again/)
    }
    assert.deepEqual(await w.outboundRequests(),[])
    console.log('PASS signed adoption consent: standard-only policy, undersized people limit and missing access scope retain membership and subscriptions; authorized adoption adds 35 profiles and 4 active subscriptions, replay adds zero, zero outbound requests')
  } finally {await w.close()}
}
