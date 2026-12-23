import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {agentRuntime} from './agent-door-runtime.mjs'
import {accessToken,autonomousPolicy,heldPolicy,seconds,signJws} from '../src/modules/agent-door/conformance/crypto.mjs'

const added=(await readdir('migrations/core')).filter(name=>name>='0191'&&name.endsWith('.sql')).sort()

/** What happens to a call that waits for a person: over an upgrade, when it is settled, and when its access is withdrawn.
 * With `predecessor` (a built checkout before these migrations) the old Worker writes the store the new one opens. */
export async function heldCalls(predecessor) {
  const w=await agentRuntime(predecessor?{buildRoot:join(predecessor,'dist'),migrations:join(predecessor,'migrations/core')}:{})
  try {
    // Another build reopens the store, so every read takes the current handle.
    const {tool,context}=w,{signer}=context,http=(path,input)=>w.http(path,input)
    const rows=async(sql,...values)=>(await w.db.prepare(sql).bind(...values).all()).results
    const row=async held=>(await rows('SELECT * FROM agent_door_approvals WHERE id=?',held.id))[0]
    const json=async(path,input,status=200)=>{const response=await http(path,input);assert.equal(response.status,status,path);return response.json()}
    const code=answer=>answer.result?._meta?.['com.runeditrun/error']?.code??answer.body.error?.data?.code
    const holding={...autonomousPolicy(),rules:[{id:'hold',class:'*',do:'approval',approver:['sponsor'],wait:'PT1H'}]}
    assert.equal((await w.adopt(heldPolicy())).status,200)
    const incident=await json('/api/command',{type:'declare',service:'agent-service',title:'Synthetic held calls',summary:'Synthetic private evidence',severity:'warning',alerts:[]})
    const current=async()=>(await json('/api/state')).incidents.find(row=>row.id===incident.id)
    const note=async(text,bearer)=>{
      const args={incident:incident.id,revision:(await current()).revision,text,idempotency_key:randomUUID()}
      const answer=await tool('oncall.notes.add',args,{},bearer),handle=answer.result?._meta?.['com.runeditrun/approval']
      return {args,answer,id:handle?.id,path:'/agents/api/approvals/'+handle?.id}
    }
    const choice=async held=>{const {approval}=await json(held.path);return {revision:approval.revision,summary_sha256:approval.summary_sha256}}
    const decide=async(held,verb)=>(await json(held.path+'/'+verb,await choice(held))).approval
    assert.ok((await note('Synthetic text for later review')).answer.result._meta['com.runeditrun/review'].id)
    assert.equal((await w.adopt(holding)).status,200)
    const waiting=await note('Synthetic waiting text')
    assert.ok(waiting.id,'The note waits for a person')

    // 1. A call the earlier version was holding keeps its history and closes; it never runs without a saved authority.
    const done=await note('Synthetic finished text')
    assert.equal((await decide(done,'approve')).state,'executed')
    const beforeUpgrade=await current(),history=await rows('SELECT * FROM agent_door_audit ORDER BY sequence'),reviews=await rows('SELECT * FROM agent_door_reviews ORDER BY id')
    if(predecessor){
      for(const name of added)await w.applyMigration(join('migrations/core',name))
      await w.useBuild(resolve('dist'))
      assert.deepEqual(await rows('SELECT * FROM agent_door_audit ORDER BY sequence'),history,'The upgrade keeps every audit row')
      assert.deepEqual(await rows('SELECT * FROM agent_door_reviews ORDER BY id'),reviews.map(row=>({...row,version:0})),'Every review starts at version 0')
    }else await w.db.prepare("UPDATE agent_door_approvals SET saved=json_remove(saved,'$.businessAuthority') WHERE id=?").bind(waiting.id).run()
    const opened=(await json(waiting.path)).approval
    assert.deepEqual([opened.state,opened.code],['refused','approval_unbound'])
    const late=(await json(waiting.path+'/approve',{revision:opened.revision,summary_sha256:opened.summary_sha256})).approval
    assert.deepEqual([late.state,late.code],['refused','approval_unbound'],'Approving it now runs nothing')
    assert.equal(code(await tool('oncall.notes.add',waiting.args)),'approval_unbound')
    assert.deepEqual(await current(),beforeUpgrade,'The closed call changed nothing')
    assert.equal((await tool('oncall.notes.add',done.args)).result.isError,false,'A finished call still answers its original outcome')
    assert.deepEqual(await current(),beforeUpgrade)

    // 2. Settled calls keep the decision and let go of what they carried.
    for(const verb of ['approve','reject']){
      const secret='Synthetic private held text '+randomUUID(),held=await note(secret)
      assert.ok(held.id);assert.ok((await row(held)).saved.includes(secret),'The approver needs the text while it waits')
      // The agent brings the question to the owner's Business with this, so the owner hears of it at once.
      const request=held.answer.result._meta['com.runeditrun/business-request']
      assert.ok(request.tool);assert.ok(JSON.stringify(request.arguments).includes(held.id),'The request names the call that waits')
      const settled=await decide(held,verb)
      assert.equal(settled.state,verb==='approve'?'executed':'rejected')
      const kept=await row(held)
      assert.ok(!JSON.parse(kept.saved).args,'The arguments are dropped once the call is settled')
      assert.ok(!kept.saved.includes(secret))
      assert.equal(kept.state,settled.state);assert.equal(JSON.parse(kept.saved).tool,'oncall.notes.add')
      assert.equal((await current()).timeline.some(row=>row.text===secret),verb==='approve')
    }

    // 3. Withdrawing one access token ends that token and what it had waiting, and no other.
    const token=await accessToken(context,{act:{sub:context.agentId,name:'Responder assistant',specialist:'oncall-responder'}})
    const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url'))
    const mine=await note('Synthetic text of a withdrawn token',token),other=await note('Synthetic text of another token')
    assert.ok(mine.id&&other.id)
    const iat=seconds(context.now)
    const command=overrides=>signJws(signer.privateKey,signer.kid,'rer-agent-access-revocation+jwt',{iss:signer.issuer,aud:w.origin,business:context.business,
      installation_id:signer.installationId,token_id:claims.jti,token_exp:claims.exp,iat,exp:iat+60,...overrides})
    const revoke=async revocation=>w.nativeRequest('/api/rer/agent-access/revoke',{revocation},'')
    assert.equal((await revoke('unsigned')).status,403)
    assert.equal((await revoke(await command({business:'another-business'}))).status,409)
    assert.equal((await revoke(await command())).status,200)
    assert.equal((await tool('oncall.services.read',{id:'agent-service'},{},token)).status,401)
    assert.deepEqual([(await json(mine.path)).approval].map(row=>[row.state,row.code]),[['refused','approval_authority_lost']])
    const untouched=await current()
    assert.equal((await decide(other,'approve')).state,'executed')
    assert.equal((await current()).revision,untouched.revision+1)

    // 4. Pause closes what waits; Resume does not reopen it.
    const paused=await note('Synthetic text before Pause')
    await json('/agents/api/pause',{paused:true});await json('/agents/api/pause',{paused:false})
    assert.equal((await json(paused.path)).approval.state,'refused')

    // An owner's own agent comes in with a key from /agents/keys, under the same policy, Pause and Stop.
    const made=async(name,access)=>(await json('/agents/api/keys',{name,access,days:7},201)).key
    const looker=await made('Synthetic looking agent','look'),worker=await made('Synthetic working agent','work')
    assert.ok(!JSON.stringify(await json('/agents/api/keys')).includes(looker.token.slice(5)),'A key is shown once')
    const read=token=>tool('oncall.services.read',{id:'agent-service'},{},token)
    assert.equal((await w.adopt(autonomousPolicy())).status,200)
    assert.equal((await read(looker.token)).result.isError,false)
    assert.equal((await note('Synthetic text of an agent that only looks',looker.token)).answer.status,403)
    assert.equal((await note('Synthetic text of an agent that works',worker.token)).answer.result.isError,false)
    assert.equal((await w.adopt(holding)).status,200)
    const asked=await note('Synthetic text of an own agent',worker.token)
    assert.equal((await decide(asked,'approve')).state,'executed')
    assert.equal((await tool('oncall.incidents.update',{},{},'rerk_'+'0'.repeat(64))).status,401,'A made-up key opens nothing')
    await json('/agents/api/pause',{paused:true})
    assert.equal(code(await note('Synthetic text of an own agent during Pause',worker.token).then(held=>held.answer)),'agents_paused')
    await json('/agents/api/pause',{paused:false})
    await json('/agents/api/agents/'+encodeURIComponent(worker.agent)+'/revoke',{})
    assert.deepEqual([(await read(worker.token)).status,(await read(looker.token)).status],[401,200],'Stop ends that key at once, and no other')

    // 5. A request may be large, but what waits for a person has its own limit and is refused whole.
    const large=await note('x'.repeat(2_500_000))
    assert.equal(large.answer.status,200,'The door reads a request over 1 MiB')
    assert.equal(large.answer.result.isError,true);assert.equal(large.id,undefined)
    assert.equal((await note('x'.repeat(8_500_000))).answer.status,413)
    assert.deepEqual(await w.outboundRequests(),[])
    console.log('PASS held calls: '+(predecessor?'an older store upgrades in place; ':'')+'a hold without saved authority closes, settled calls drop their contents, a withdrawn token ends its own holds only, Pause closes holds, size limits refuse whole')
  } finally { await w.close() }
}
if(import.meta.main)await heldCalls(process.argv[2]&&resolve(process.argv[2]))
