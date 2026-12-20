import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {agentRuntime} from './agent-door-runtime.mjs'
import {autonomousPolicy,canonical,signJws} from '../src/modules/agent-door/conformance/crypto.mjs'

export async function ownerReads() {
  const w = await agentRuntime({applySettings:false})
  try {
    const {person,signer,business} = w.context
    const {issuer:iss,installationId} = signer
    const sign = (type,claims) => signJws(signer.privateKey,signer.kid,type,claims)
    const owner = (await (await w.http('/api/workspace')).json()).member
    const incident = await (await w.http('/api/command',{type:'declare',service:'agent-foreign-service',
      title:'Synthetic owner read',severity:'info',summary:'Inventory only',alerts:[]})).json()
    const iat = Math.floor(Date.now()/1000), policy = autonomousPolicy(), path = '/api/rer/agent-sponsor-binding'
    const revision_signature = await sign('rer-agent-policy-revision+jwt',{v:1,iss,business,revision:1,iat,
      catalogue:policy.catalogue,confirmed_by:person.sub,document_sha256:createHash('sha256').update(canonical(policy)).digest('hex')})
    const adopted = await w.adopt(policy,{revision_signature})
    assert.equal(adopted.headers.get('Rer-Agent-Sponsor-Binding'),'v1')
    const read = () => w.tool('oncall.reviews.read',{id:incident.id},{scope:'incidents:read'})
    assert.equal((await read()).status,401)
    const common = {v:1,iss,aud:w.origin,email:person.email,jti:randomUUID(),iat,exp:iat+120}
    const grant = await sign('rer-import-grant+jwt',{...common,installationId,action:'owner-claim-status'})
    const bind = async (overrides={}) => w.nativeRequest(path,{binding:await sign('rer-agent-sponsor-binding+jwt',{
      ...common,sub:installationId,business,seq:1,revision:1,owner_id:person.sub,native_owner_id:owner.id,...overrides
    })},'',{authorization:'Bearer '+grant})
    assert.equal((await w.http(path,{})).status,401)
    assert.equal((await bind({business:'other'})).status,409)
    assert.equal((await bind()).status,200)
    assert.equal((await bind()).status,409)
    const tools = (await w.mcp('tools/list',{}, {scope:'incidents:read incidents:write'})).result.tools
    assert.ok(tools.some(tool=>tool.name==='oncall.reviews.read'))
    assert.ok(tools.every(tool=>tool.annotations.readOnlyHint))
    assert.equal((await read()).result.structuredContent.data.incident,incident.id)
    assert.equal((await w.tool('oncall.notes.add',{incident:incident.id,revision:incident.revision,text:'No write',idempotency_key:randomUUID()})).status,403)
    assert.equal((await w.http('/agents/api/pause',{paused:true})).status,200)
    assert.equal((await w.http('/agents/api/pause',{paused:false})).status,200)
    assert.equal((await read()).status,401)
    assert.equal((await bind()).status,409)
    assert.deepEqual((await (await w.http('/api/state')).json()).incidents,[incident])
    assert.deepEqual(await w.outboundRequests(),[])
    console.log('PASS owner reads require a signed binding, narrow scopes and end on Pause without replay')
  } finally { await w.close() }
}
if (import.meta.main) await ownerReads()
