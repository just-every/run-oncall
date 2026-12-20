import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {agentRuntime} from './agent-door-runtime.mjs';
import {autonomousPolicy, heldPolicy} from '../src/modules/agent-door/conformance/crypto.mjs';

const service = 'agent-foreign-service', item = 'impact';
const template = {type:'service-template', service, severityWording:{critical:'Down', warning:'Slow', info:'Watching'},
  impactPrompt:'What changed?', incidentTypes:[], checklist:[{id:item, text:'Record impact'}], reason:'Synthetic response'};
const code = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body.error?.data?.code;

async function setup(runtime) {
  const json = async (path, input, status=200) => {
    const response = await runtime.http(path, input);
    assert.equal(response.status, status, path+' '+(input?.type ?? '')+' '+(input?.baseVersion ?? ''));
    return response.json();
  };
  const command = (input, status) => json('/api/command', input, status);
  await command({...template, baseVersion:0});
  let record = await command({type:'declare', service, title:'Synthetic checklist', severity:'warning', summary:'Coordination only'});
  const edit = async input => record = await command({incident:record.id, revision:record.revision, ...input});
  await edit({type:'transition', state:'acknowledged', summary:'Taking command'});
  const current = async () => (await json('/api/state')).incidents.find(row => row.id === record.id);
  return {command, json, current, record, edit};
}

export async function checklistDelegation() {
  const runtime = await agentRuntime();
  try {
    const {tool, context} = runtime;
    const {json, command, current, record} = await setup(runtime);
    const target = {incident:record.id};
    const delegate = (i, agent, status) => command({...target, revision:i.revision, type:'checklist-delegate', agent}, status);
    const args = (i, done) => ({...target, change:'template-check', item, done, revision:i.revision, idempotency_key:randomUUID()});
    const update = (input, overrides) => tool('oncall.incidents.update', input, overrides);
    assert.equal((await runtime.adopt()).status, 200);
    assert.equal(code(await update(args(record, true))), 'native_authority_required');
    const person = await runtime.memberSession('Other responder','responder');
    assert.equal((await person.http('/api/command',{...target, revision:record.revision, type:'checklist-delegate', agent:context.agentId})).status,403);
    await delegate(record, 'unknown-agent', 403);
    const assigned = await delegate(record, context.agentId);
    await delegate(record, null, 409);
    assert.equal(code(await update(args(assigned,true), {act:{sub:'other-'+randomUUID(), name:'Other assistant', specialist:'oncall-responder'}})), 'native_authority_required');
    assert.equal(code(await update(args(assigned,true), {scope:'incidents:read'})), 'insufficient_scope');
    await json('/agents/api/pause', {paused:true});
    assert.equal(code(await update(args(assigned,true))), 'agents_paused');
    await json('/agents/api/pause', {paused:false});
    assert.equal(code(await update({...args(assigned,true),item:'missing'})), 'native_request_invalid');
    assert.equal(code(await update({...args(assigned,true),change:'checklist-delegate'})), 'invalid_arguments');
    assert.deepEqual(await current(), assigned);
    const complete = args(assigned,true);
    const result = await update(complete);
    assert.equal(result.result.isError,false);
    const saved = result.result.structuredContent;
    assert.deepEqual(result.decision.classes.map(row => row.class), ['standard']);
    assert.equal(saved.commander, record.commander);
    assert.equal(saved.revision, assigned.revision+1);
    const check = saved.template.checklist[0].history[0], entry = saved.timeline.at(-1);
    assert.equal(check.by, context.agentId);
    assert.equal(check.sponsor, record.commander);
    assert.equal(check.delegation, assigned.timeline.at(-1).id);
    assert.equal(entry.actor, check.by);
    assert.equal(entry.metadata.agent.sponsor, check.sponsor);
    assert.deepEqual((await json('/api/archive')).audit.find(row => row.id===check.id).metadata, entry.metadata);
    await runtime.restart();
    assert.deepEqual((await update(complete)).result.structuredContent, saved);
    assert.equal(code(await update(args(assigned,false))), 'revision_conflict');
    const reopened = (await update(args(saved,false))).result.structuredContent;
    assert.deepEqual(reopened.template.checklist[0].history.map(row=>row.done), [true,false]);
    const policy = heldPolicy();
    policy.rules = policy.rules.filter(row=>row.class==='*');
    assert.equal((await runtime.adopt(policy)).status,200);
    const held = await update(args(reopened,true));
    assert.equal(held.result.resultType,'input_required');
    const withdrawn = await delegate(reopened,null);
    const path = '/agents/api/approvals/'+held.result._meta['com.runeditrun/approval'].id;
    const {approval} = await json(path);
    const decision = await json(path+'/approve',{revision:approval.revision, summary_sha256:approval.summary_sha256});
    assert.equal(decision.approval.state,'refused');
    assert.equal(decision.approval.code,'revision_conflict');
    assert.equal((await runtime.adopt()).status,200);
    assert.equal(code(await update(args(withdrawn,true))), 'native_authority_required');
    assert.deepEqual(await current(),withdrawn);
    const again = await delegate(withdrawn,context.agentId);
    const transfer = (i,member) => command({...target, revision:i.revision, type:'assign-role', role:'commander', member});
    const returned = await transfer(await transfer(again,person.member.id),record.commander);
    assert.equal(code(await update(args(returned,true))), 'native_authority_required');
    const reauthorized = await delegate(returned,context.agentId);
    assert.equal((await runtime.adopt(autonomousPolicy(),{revoked:{agents:[],consents:[context.consent]}})).status,200);
    assert.equal((await update(args(reauthorized,true))).status,401);
    assert.deepEqual(await current(),reauthorized);
    const archive = await json('/api/archive');
    await json('/api/restore',{mode:'replace',archive});
    const {checklistDelegation,...inactive} = reauthorized;
    assert.equal(checklistDelegation,reauthorized.timeline.at(-1).id);
    assert.deepEqual(await current(),inactive);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS checklist designation, admission, attributed edits, replay, withdrawal and command transfer');
  } finally { await runtime.close(); }
}

export async function checklistHistory() {
  const runtime = await agentRuntime();
  try {
    const {command, json, edit, record} = await setup(runtime);
    // The original schema has only human decisions and no delegation fields.
    const first = await edit({type:'template-check', item, done:true});
    const legacy = await json('/api/archive');
    const original = first.template.checklist[0].history[0];
    assert.deepEqual(original,{id:original.id, by:record.commander, at:original.at, done:true});
    await json('/api/restore',{mode:'replace', archive:legacy});
    assert.deepEqual((await json('/api/state')).incidents.find(row=>row.id===record.id),first);
    for (let baseVersion=1; baseVersion<=100; baseVersion++) await command({...template, baseVersion, reason:'Revision '+baseVersion});
    await command({...template,baseVersion:100},409);
    let human;
    for (let n=1; n<101; n++) human = await edit({type:'template-check',item,done:n%2===0});
    const prior = human.template.checklist[0].history;
    assert.equal(prior.length,101);
    assert.deepEqual(prior[0], original);
    assert.ok(prior.every(row=>row.by===record.commander));
    assert.equal((await runtime.adopt()).status,200);
    const key = randomBytes(32).toString('hex');
    const client = await json('/api/automation/clients',{name:'Checklist assistant',key,services:[service],permissions:['incidents:write']},201);
    const assigned = await edit({type:'checklist-delegate',agent:'oncall-client:'+client.id});
    const response = await runtime.request(runtime.origin+'/api/v1/incidents',{method:'POST',
      headers:{Origin:runtime.origin,Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
      body:JSON.stringify({type:'template-check',incident:record.id,revision:assigned.revision,item,done:false})});
    assert.equal(response.status,201);
    const checkpoint = await json('/api/recovery/checkpoint');
    const archive = checkpoint.coordination;
    const incident = state => state.incidents.find(row=>row.id===record.id);
    const versions = state => state.services.find(row=>row.id===service).incidentTemplates;
    assert.equal(versions(archive).length,101);
    const saved = incident(archive), history = saved.template.checklist[0].history;
    assert.equal(saved.template.version,1);
    assert.deepEqual(history.slice(0,-1),prior);
    assert.equal(history.at(-1).by,client.id);
    assert.equal(history.at(-1).sponsor,record.commander);
    for (const corrupt of [
      state => { incident(state).template.checklist[0].history.at(-1).by=record.commander; },
      state => { delete incident(state).timeline.at(-1).metadata; },
      state => { incident(state).template.checklist[0].history.at(-1).delegation=randomUUID(); },
      state => { incident(state).template.checklist[0].history.shift(); },
      state => { state.audit.find(row=>row.id===history.at(-1).id).metadata.agent.label='Someone else'; },
      state => { versions(state)[100].version=1; },
    ]) {
      const bad = structuredClone(archive);
      corrupt(bad);
      await json('/api/restore',{mode:'replace',archive:bad},400);
    }
    assert.deepEqual(await json('/api/archive'),archive);
    const restore = await runtime.http('/api/recovery/restore',{mode:'replace',checkpoint});
    assert.equal(restore.status,200);
    const restored = await json('/api/archive');
    assert.deepEqual(versions(restored),versions(archive));
    const {checklistDelegation,...inactive} = saved;
    assert.ok(checklistDelegation);
    assert.deepEqual(incident(restored),inactive);
    assert.deepEqual(restored.audit,archive.audit);
    console.log('PASS 101 template versions, 102 changes, REST attribution, malformed restore and inactive recovery');
  } finally { await runtime.close(); }
}

if (import.meta.main) {
  await checklistDelegation();
  await checklistHistory();
}
