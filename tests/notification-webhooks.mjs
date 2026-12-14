import assert from 'node:assert/strict';
import {createHmac, randomBytes, randomUUID} from 'node:crypto';
import {agentRuntime} from './agent-door-runtime.mjs';

const key = () => randomBytes(32).toString('hex');
const ts = 1797200000, privateText = key();
const cloud = {name:'Origin health', text:privateText, data:{description:privateText}, ts,
  alert_correlation_id:randomBytes(16).toString('hex'), alert_event:'ALERT_STATE_EVENT_START', alert_type:'http_alert_origin_error'};
const ping = {check_id:42, check_type:'HTTP', check_name:'Inventory', previous_state:'UP', current_state:'DOWN',
  state_changed_timestamp:ts, check_params:{url:privateText}};
const installation = {uuid:randomUUID()};
const issue = {action:'triggered', installation, data:{triggered_rule:'Inventory errors',
  event:{issue_id:'572', event_id:randomBytes(16).toString('hex'), timestamp:ts+0.25, message:privateText}}};
const metric = {action:'warning', installation, data:{metric_alert:{id:'17', alert_rule:{id:'7',name:'Inventory latency'},
  date_started:'2026-12-13T12:26:40.000000Z',date_closed:null}}};
const service = 'agent-foreign-service';
const started = Date.now();
const runtime = await agentRuntime({clock:started});
try {
  const json = async (path, body, expected=200) => {
    const response = await runtime.http(path,body);
    assert.equal(response.status,expected,path);
    return response.json();
  };
  const state = () => json('/api/state');
  const owner = (await json('/api/session')).member.id;
  const viewer = await runtime.memberSession('Inventory observer','viewer');
  // A paused policy sharing the destination ID must remain outside the live paging path.
  assert.equal((await runtime.adopt()).status,200);
  const policy = {id:service, name:'Inventory overnight',repeatCount:0,
    levels:[{delayMinutes:0,targets:[{kind:'user',id:owner}]}]};
  const saved = await runtime.tool('oncall.policies.create_paused',{policy,idempotency_key:randomUUID()},
    {scope:'policies:read policies:write'});
  assert.ok(saved.result?.structuredContent);
  const paging = await json('/api/paging/state');
  const scope = ['agent-service',service];
  const allKeys = [privateText];
  const effects = async () => {
    const {alerts,events,incidents,intakeReceipts} = await state();
    return {alerts,events,incidents,intakeReceipts,jobs:(await json('/api/paging/state')).jobs};
  };
  for (const [provider, first, update, recovery, invalid, field] of [
    ['cloudflare',cloud,{...cloud,ts:ts+1},{...cloud,ts:ts+2,alert_event:'ALERT_STATE_EVENT_END'},
      {...cloud,alert_event:'unknown'},'alert_type'],
    ['pingdom',ping,null,{...ping,previous_state:'DOWN',current_state:'UP',state_changed_timestamp:ts+2},
      {...ping,current_state:'FAILING'},'check_type'],
    ['sentry',metric,{...metric,action:'critical'},{...metric,action:'resolved'},{...metric,action:'triggered'},'rule_id'],
  ]) {
    const id = provider+'-inventory', second = provider+'-replica', secret = key(), other = key();
    allKeys.push(secret,other);
    const input = {id, name:provider+' inventory', provider, service, key:secret, revision:0};
    assert.equal((await viewer.http('/api/intake/sources',input)).status,403);
    await json('/api/intake/sources',input,201);
    await json('/api/routing/keys',{id:second,name:provider+' scoped',provider,scope,owner,key:other,revision:0,
      rules:[{id:'inventory',match:'all',conditions:[{field,op:'equals',value:provider==='sentry'?'7':first[field]}],target:{service}}],catchAll:null},201);
    const send = async (payload, expected=202, source=id, credential=secret, resource='metric_alert', tamper=false) => {
      const body = typeof payload === 'string' ? payload : JSON.stringify(payload,null,2);
      const headers = {'Content-Type':'application/json'};
      if(provider==='cloudflare') headers['cf-webhook-auth'] = credential;
      if(provider==='sentry') {
        headers['Sentry-Hook-Resource'] = resource;
        headers['Sentry-Hook-Signature'] = createHmac('sha256',credential).update(body).digest('hex');
      }
      const url = runtime.origin+'/api/monitoring/'+source+(provider==='pingdom'?'?key='+credential:'');
      const response = await runtime.request(url,{method:'POST',headers,body:tamper?body+' ':body});
      assert.equal(response.status,expected,provider+' '+source);
      return response.json();
    };
    const before = await effects();
    await send(invalid,400);
    await send('{',400);
    await send(JSON.stringify(first).slice(0,-1),400);
    await send({...first, padding:'x'.repeat(2*1024*1024)},400);
    await send(first,401,'unconfigured');
    await send(first,401,id,other);
    if(provider==='sentry') {
      await send(first,401,id,secret,'metric_alert',true);
      await send(issue,400,id,secret,'issue');
      await json('/api/integrations/intake/'+id+'/reveal',{},403);
    }
    if(provider==='pingdom') await send({...ping,description:'test',long_description:'This is a test message triggered by a user in My Pingdom'},200);
    assert.deepEqual(await effects(),before);
    const receipt = (await send(first)).receipts[0];
    const opened = await effects();
    assert.equal(opened.alerts.length,before.alerts.length+1);
    assert.equal((await send(first)).receipts[0].duplicate,true);
    assert.deepEqual(await effects(),opened);
    const alert = async source => (await state()).alerts.find(a=>a.source==='intake:'+source);
    const original = await alert(id);
    assert.equal(original.state,'active');
    assert.equal(original.service,service);
    assert.equal(original.onCall,undefined);
    assert.equal(original.obligation.automatic,false);
    assert.equal(original.obligation.paging,'off');
    assert.equal(opened.intakeReceipts.find(r=>r.id===receipt.id).alert,original.id);
    await send(first,202,second,other);
    const replica = await alert(second);
    assert.equal(replica.service,service);
    assert.notEqual(replica.id,original.id);
    await json('/api/routing/keys/'+second+'/publish',{baseVersion:1,rules:[],catchAll:'agent-service'},201);
    const changed = await effects();
    assert.equal((await send(first,202,second,other)).receipts[0].duplicate,true);
    assert.deepEqual(await effects(),changed);
    if(update) {
      await send(update);
      assert.equal((await alert(id)).events.length,2);
      assert.equal((await state()).alerts.length,opened.alerts.length+1);
    }
    await send(recovery);
    assert.equal((await alert(id)).state,'recovered');
    assert.equal((await alert(second)).state,'active');
    assert.equal((await send(recovery)).receipts[0].duplicate,true);
    assert.equal((await send(first)).receipts[0].duplicate,true);
    assert.equal((await alert(id)).state,'recovered');
    if(provider==='pingdom') {
      await send({...ping,state_changed_timestamp:ts+10});
      await send({...recovery,state_changed_timestamp:ts+4},400);
      const transaction = {...ping,check_type:'TRANSACTION',current_state:'FAILING',previous_state:'SUCCESS'};
      await send({...transaction,first_probe:{},second_probe:{}},400);
      await send(transaction);
      await send({...transaction,current_state:'SUCCESS',previous_state:'FAILING',state_changed_timestamp:ts+1});
      const records = (await state()).alerts.filter(a=>a.source==='intake:'+id);
      assert.deepEqual(records.map(a=>a.state),['recovered','active','recovered']);
    }
    if(provider==='sentry') {
      await send(issue,202,id,secret,'event_alert');
      assert.equal((await send(issue,202,id,secret,'event_alert')).receipts[0].duplicate,true);
      await send({...issue,action:'resolved'},400,id,secret,'event_alert');
      await send({...issue,data:{...issue.data,event:{...issue.data.event,event_id:randomBytes(16).toString('hex')}}},202,id,secret,'event_alert');
      const active = (await state()).alerts.filter(a=>a.source==='intake:'+id&&a.state==='active');
      assert.equal(active.length,1);
      assert.equal(active[0].events.length,2);
    }
    await json('/api/intake/sources/'+id+'/revoke',{revision:1});
    const revoked = await effects();
    await send(first,401);
    assert.deepEqual(await effects(),revoked);
    console.log('PASS',provider,'service and scoped route, isolation, lifecycle, replay, invalid and revoked');
  }
  const archive = JSON.stringify(await json('/api/archive'));
  assert.ok(allKeys.every(value=>!archive.includes(value)));
  await runtime.time(started + 35*60000);
  const tick = await runtime.http('/cdn-cgi/local/scheduled');
  assert.equal(tick.status,200);
  await tick.body?.cancel();
  const after = await json('/api/paging/state');
  assert.deepEqual(after.policies,paging.policies);
  assert.deepEqual(after.jobs,paging.jobs);
  assert.ok((await state()).alerts.filter(a=>a.service===service).every(a=>!a.onCall));
  assert.deepEqual(await runtime.outboundRequests(),[]);
  console.log('PASS paused policy, scheduled tick, no outbound requests, private data excluded');
} finally { await runtime.close(); }
