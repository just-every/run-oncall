import assert from 'node:assert/strict'

// After the owner's /2 Yes, webhooks of incidents that owner-authored automation declares from
// monitoring intake still go out; a policy whose author is inactive or erased stays held.
export async function intakeOriginCase(w,http,secret) {
  const service='agent-service',source='intake-origin',sourceKey=secret()
  await w.db.prepare('DROP TRIGGER IF EXISTS fixture_withdraw_origin').run()
  await http('/api/response/services/'+service,{baseVersion:0,defaultMode:'alert-only',recoveredNotice:'silent',
    rules:[{id:'auto',urgency:'*',severity:'warning',policy:'*',mode:'incident'}],reason:'Synthetic reviewed response classification'},201)
  await http('/api/sources',{id:source,key:sourceKey,scopes:[service]})
  const signal=async key=>{
    const r=await w.request(w.origin+'/api/ingress/'+source,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+sourceKey},
      body:JSON.stringify({source,eventId:key,service,environment:'production',key,generation:key,intent:'trigger',severity:'warning',
        title:'Checkout API down ('+key+')',observedAt:new Date().toISOString(),evidence:''})})
    assert.equal(r.status,201,await r.clone().text())
    const state=await http('/api/state')
    const incident=state.incidents.find(i=>i.title==='Checkout API down ('+key+')')
    assert.ok(incident?.automaticDeclaration,'auto-declared incident')
    return {incident,rows:state.apiOutbox.filter(o=>o.incident===incident.id)}
  }
  const hasOrigin=id=>w.db.prepare('SELECT 1 FROM oc_outbox_native_origin WHERE outbox=?').bind(id).first()
  const drain=async()=>{for(let i=0;i<6;i++)await http('/api/automation/dispatch',{})}
  const bodies=async()=>(await w.outboundRequests()).map(r=>JSON.parse(r.body))

  const owned=await signal('owner-policy')
  assert.ok(owned.rows.length>=1)
  for(const row of owned.rows)assert.ok(await hasOrigin(row.id),'owner-authored automation records native origin')
  await drain()
  const sent=(await bodies()).filter(b=>b.incident===owned.incident.id)
  assert.equal(sent.length,owned.rows.length)

  const authors=[['inactive-author',{active:false}],['erased-author',{active:false,erased:true,name:'Erased member'}]]
  for(const [id,flags] of authors) {
    await w.db.prepare('INSERT INTO oc_members(id,ordinal,data) VALUES(?,(SELECT COALESCE(MAX(ordinal)+1,0) FROM oc_members),?)')
      .bind(id,JSON.stringify({id,name:id,role:'admin',active:false,...flags})).run()
    await w.db.prepare("UPDATE oc_services SET data=json_set(data,'$.responsePolicies[#-1].by',?) WHERE id=?").bind(id,service).run()
    await w.db.prepare("UPDATE oc_audit SET data=json_set(data,'$.actor',?) WHERE json_extract(data,'$.kind')='response-policy'").bind(id).run()
    const before=(await w.outboundRequests()).length
    const held=await signal(id)
    assert.ok(held.rows.length>=1)
    for(const row of held.rows)assert.equal(await hasOrigin(row.id),null,id+' policy gains no origin')
    await drain()
    assert.equal((await w.outboundRequests()).length,before)
    const after=(await http('/api/state')).apiOutbox.filter(o=>o.incident===held.incident.id)
    assert.ok(after.every(o=>o.status==='queued'),id+' rows stay queued')
  }
  console.log('PASS /2 intake: owner-authored auto-declared incident sends its webhooks; inactive and erased policy authors stay held')
}
