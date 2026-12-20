import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {agentRuntime} from './agent-door-runtime.mjs';
import {autonomousPolicy, heldPolicy, seconds, signJws} from '../src/modules/agent-door/conformance/crypto.mjs';

const service = 'agent-foreign-service', item = 'impact';
const template = {type:'service-template', service, severityWording:{critical:'Down', warning:'Slow', info:'Watching'},
  impactPrompt:'What changed?', incidentTypes:[], checklist:[{id:item, text:'Record impact'}], reason:'Synthetic response'};
const code = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body.error?.data?.code;

export async function setup(runtime) {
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

export async function continuingChecklist() {
  const runtime = await agentRuntime();
  try {
    const {json, command, current, record} = await setup(runtime);
    const {agentId} = runtime.context, foreign = 'agent-service';
    const other = {act:{sub:'second-'+randomUUID(),name:'Second assistant',specialist:'oncall-responder'}};
    const update = (i, done, overrides, extra={}) => runtime.tool('oncall.incidents.update',
      {incident:i.id,revision:i.revision,change:'template-check',item,done,idempotency_key:randomUUID(),...extra},overrides);
    const open = async (title, target=service) => {
      const i = await command({type:'declare',service:target,title,severity:'warning',summary:'Synthetic coordination'});
      return command({type:'transition',incident:i.id,revision:i.revision,state:'acknowledged',summary:'Taking command'});
    };
    const edit = (i, input, status) => command({incident:i.id,revision:i.revision,...input},status);
    const state = () => json('/api/state');
    const read = async i => (await state()).incidents.find(row=>row.id===i.id);
    const choice = async (agent, i) => ({type:'checklist-standing',service,agent,workspaceRevision:(await state()).revision,
      ...(i ? {incident:i.id,revision:i.revision} : {})});
    const person = await runtime.memberSession('Second lead','responder');
    assert.equal((await runtime.adopt()).status,200);
    assert.equal(code(await update(record,true)),'native_authority_required');
    assert.equal(code(await update(record,true,other)),'native_authority_required');
    // A designation on one incident alone still does not carry to the next.
    const oneOff = await edit(record,{type:'checklist-delegate',agent:other.act.sub});
    assert.equal((await update(oneOff,true,other)).result.isError,false);
    const second = await open('Second checklist');
    assert.equal(code(await update(second,true)),'native_authority_required');
    assert.equal(code(await update(second,true,other)),'native_authority_required');
    const propose = await choice(agentId,second);
    assert.equal((await person.http('/api/command',propose)).status,403);
    assert.equal((await person.http('/api/command',await choice(agentId))).status,403);
    await command({...propose,agent:'not-admitted'},403);
    await command({...propose,service:foreign},403);
    await command({...propose,revision:second.revision-1},409);
    await command({...propose,sponsor:person.member.id},400);
    assert.equal(code(await update(second,true,undefined,{change:'checklist-standing'})),'invalid_arguments');
    const before = await state();
    await runtime.db.prepare("CREATE TRIGGER fail_checklist BEFORE INSERT ON oc_admin_audit WHEN NEW.kind='command.checklist-standing' AND NEW.workspace_after>NEW.workspace_before BEGIN SELECT RAISE(ABORT,'synthetic checklist audit failure'); END").run();
    try { assert.ok((await runtime.http('/api/command',propose)).status >= 500); }
    finally { await runtime.db.prepare('DROP TRIGGER fail_checklist').run(); }
    assert.deepEqual(await state(),before);
    const simultaneous = await Promise.all([runtime.http('/api/command',propose),runtime.http('/api/command',propose)]);
    assert.deepEqual(simultaneous.map(res=>res.status).sort(),[200,409]);
    const standing = await simultaneous.find(res=>res.ok).json();
    assert.equal(standing.actor,record.commander);
    assert.equal(standing.checklistService,service);
    assert.equal(standing.checklistAgent,agentId);
    await command({...propose,agent:null},409);
    assert.equal((await current()).checklistDelegation,oneOff.checklistDelegation);
    assert.equal(code(await update(await current(),false)),'native_authority_required');
    assert.equal(code(await update(second,true)),'revision_conflict');
    const bound = await read(second);
    assert.equal(bound.revision,second.revision+1);
    assert.equal(bound.checklistDelegation,standing.id);
    assert.equal(code(await update(bound,true,other)),'native_authority_required');
    assert.equal(code(await update(bound,true,{scope:'incidents:read'})),'insufficient_scope');
    await json('/agents/api/pause',{paused:true});
    assert.equal(code(await update(bound,true)),'agents_paused');
    await json('/agents/api/pause',{paused:false});
    const saved = (await update(bound,true)).result.structuredContent;
    assert.equal(saved.template.checklist[0].done,true);
    assert.equal(saved.revision,bound.revision+1);
    assert.equal(saved.state,bound.state);
    assert.deepEqual(saved.actions,bound.actions);
    assert.deepEqual(saved.runbook,bound.runbook);
    assert.equal(saved.recovery,'');
    assert.equal(saved.timeline.at(-1).metadata.agent.sponsor,record.commander);
    await runtime.restart();
    const next = await open('Next checklist after restart');
    assert.equal(next.checklistDelegation,standing.id);
    const agentRead = async overrides => (await runtime.tool('oncall.incidents.read',{id:next.id},overrides)).result.structuredContent.data[0];
    assert.equal((await agentRead()).continuingChecklistDelegate,true);
    assert.equal((await agentRead(other)).continuingChecklistDelegate,undefined);
    const done = (await update(next,true)).result.structuredContent;
    for (const i of [saved,done]) {
      const change = i.template.checklist[0].history.at(-1);
      assert.equal(change.by,agentId);
      assert.equal(change.sponsor,i.commander);
      assert.equal(change.delegation,standing.id);
      assert.equal(change.commandEntry,i.timeline.find(row=>row.lifecycle?.to==='acknowledged').id);
      assert.equal(i.timeline.at(-1).actor,agentId);
      assert.deepEqual((await read(i)),i);
    }
    await command({...template,service:foreign,baseVersion:0});
    const outside = await open('Other service',foreign);
    assert.equal(code(await update(outside,true)),'native_authority_required');
    const combined = await open('Mixed custody');
    assert.equal(combined.checklistDelegation,standing.id);
    const merged = await edit(combined,{type:'merge-incidents',sources:[{id:outside.id,revision:outside.revision}],reason:'Related incidents'});
    assert.equal(merged.checklistDelegation,undefined);
    assert.equal(code(await update(merged,true)),'native_authority_required');
    const transfer = (i,member) => edit(i,{type:'assign-role',role:'commander',member});
    const changed = await transfer(done,person.member.id);
    assert.equal(code(await update(changed,false)),'native_authority_required');
    assert.equal((await agentRead()).continuingChecklistDelegate,undefined);
    assert.equal((await person.http('/api/command',await choice(agentId,changed))).status,403);
    const returned = await transfer(changed,record.commander);
    assert.equal(code(await update(returned,false)),'native_authority_required');
    const excluded = await edit(returned,{type:'checklist-delegate',agent:null});
    const held = heldPolicy();
    held.rules = held.rules.filter(row=>row.class==='*');
    assert.equal((await runtime.adopt(held)).status,200);
    const pending = await update(saved,false);
    assert.equal(pending.result.resultType,'input_required');
    const path = '/agents/api/approvals/'+pending.result._meta['com.runeditrun/approval'].id;
    const {approval} = await json(path);
    await command(await choice(null));
    const decision = await json(path+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256});
    assert.equal(decision.approval.state,'refused');
    assert.equal(decision.approval.code,'revision_conflict');
    assert.equal((await runtime.adopt()).status,200);
    const revoked = await read(saved);
    assert.equal(revoked.checklistDelegation,undefined);
    assert.equal(code(await update(revoked,false)),'native_authority_required');
    assert.deepEqual(revoked.template,saved.template);
    assert.equal((await current()).checklistDelegation,oneOff.checklistDelegation);
    const renewed = await command(await choice(agentId));
    assert.deepEqual(await read(excluded),excluded);
    assert.equal(code(await update(excluded,false)),'native_authority_required');
    const resumed = (await update(await read(saved),false)).result.structuredContent;
    assert.equal(resumed.template.checklist[0].history.at(-1).delegation,renewed.id);
    const revokedPolicy = {revoked:{agents:[other.act.sub],consents:[]}};
    assert.equal((await runtime.adopt(autonomousPolicy(),revokedPolicy)).status,200);
    assert.equal((await update(await current(),false,other)).status,401);
    await command(await choice(other.act.sub),403);
    assert.equal((await agentRead()).continuingChecklistDelegate,undefined);
    assert.equal(code(await update(merged,true)),'native_authority_required');
    const {signer, origin, business, person:owner, now} = runtime.context;
    const iat = seconds(now);
    const settings = await signJws(signer.privateKey,signer.kid,'rer-business-settings+jwt',{
      v:1,iss:signer.issuer,aud:origin,sub:signer.installationId,business,email:owner.email,owner_id:owner.sub,
      jti:randomUUID(),iat,exp:iat+300,rev:2,values:{},logo:null,team:null,detached:true});
    await json('/api/rer/business-settings',{settings});
    assert.equal((await update(resumed,true)).status,401);
    assert.deepEqual(await read(resumed),resumed);
    const archive = await json('/api/archive');
    const target = a => a.incidents.find(i=>i.id===second.id);
    const svc = a => a.services.find(s=>s.id===service);
    for (const corrupt of [
      a => { svc(a).checklistStanding=[standing.id]; },
      a => { target(a).checklistDelegation=standing.id; },
      a => { target(a).template.checklist[0].history.at(-1).commandEntry=done.timeline[1].id; },
      a => {
        const timeline = a.incidents.find(i=>i.id===done.id).timeline;
        const index = timeline.findIndex(e=>e.kind==='template-check');
        const [change] = timeline.splice(index,1);
        timeline.splice(index+1,0,change);
      },
      a => { target(a).template.checklist[0].history.at(-1).delegation=standing.id; },
      a => { a.audit.find(e=>e.id===standing.id).actor=person.member.id; },
      a => { a.audit.find(e=>e.id===standing.id).checklistService=foreign; },
      a => { a.audit.find(e=>e.id===standing.id).checklistAgent=other.act.sub; },
      a => { a.audit=a.audit.filter(e=>e.id!==standing.id); },
    ]) {
      const bad = structuredClone(archive);
      corrupt(bad);
      await json('/api/restore',{mode:'replace',archive:bad},400);
    }
    assert.deepEqual(await json('/api/archive'),archive);
    await json('/api/restore',{mode:'replace',archive});
    const restored = await json('/api/archive');
    assert.deepEqual(restored.audit,archive.audit);
    assert.equal(svc(restored).checklistStanding,undefined);
    const {checklistDelegation,...inactive} = resumed;
    assert.equal(checklistDelegation,renewed.id);
    assert.deepEqual(target(restored),inactive);
    assert.equal((await open('After restore')).checklistDelegation,undefined);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS continuing checklist across incidents, explicit decisions, sponsor, service, transfer, withdrawal, stale approval, atomic rollback and inactive archive');
  } finally { await runtime.close(); }
}

export async function continuingClients() {
  const runtime = await agentRuntime();
  try {
    const {json, command, current, record, edit} = await setup(runtime);
    assert.equal((await runtime.adopt()).status,200);
    const action = await edit({type:'action',title:'Verify the fix',owner:record.commander,
      due:'2027-02-01',priority:'P1',completionPolicy:'human-review'});
    const pending = await edit({type:'complete',action:action.actions[0].id,evidence:'https://evidence.example.invalid/checklist'});
    assert.equal(pending.actions[0].done,false);
    const key = randomBytes(32).toString('hex');
    const create = (name, services, permissions, credential=randomBytes(32).toString('hex')) =>
      json('/api/automation/clients',{name,services,permissions,key:credential},201);
    const client = await create('Checklist recorder',[service],['incidents:write'],key);
    const wrong = await create('Other service',['agent-service'],['incidents:write']);
    const reader = await create('Checklist reader',[service],['incidents:read']);
    const choose = async (target,status) => command({type:'checklist-standing',service,
      agent:'oncall-client:'+target.id,workspaceRevision:(await json('/api/state')).revision},status);
    await choose(wrong,403);
    await choose(reader,403);
    assert.deepEqual(await current(),pending);
    const rule = await choose(client);
    const bound = await current();
    const write = (i, extra={}) => runtime.request(runtime.origin+'/api/v1/incidents',{method:'POST',
      headers:{Origin:runtime.origin,Authorization:'Bearer '+key,'Content-Type':'application/json','Idempotency-Key':randomUUID()},
      body:JSON.stringify({type:'template-check',incident:i.id,revision:i.revision,item,done:true,...extra})});
    assert.equal((await write(bound,{type:'checklist-standing'})).status,403);
    assert.equal((await write(bound)).status,201);
    const saved = await current();
    assert.deepEqual(saved.actions,pending.actions);
    assert.equal(saved.actions[0].accepted,undefined);
    assert.equal(saved.recovery,'');
    const change = saved.template.checklist[0].history.at(-1);
    assert.equal(change.by,client.id);
    assert.equal(change.sponsor,record.commander);
    assert.equal(change.delegation,rule.id);
    assert.equal(saved.timeline.at(-1).metadata.agent.clientRevision,client.revision);
    await json('/api/automation/clients/'+client.id+'/revoke',{revision:client.revision});
    const revoked = await current();
    assert.equal(revoked.checklistDelegation,undefined);
    assert.equal((await write(revoked)).status,401);
    await choose(client,403);
    assert.deepEqual(await current(),revoked);
    const accepted = await command({type:'accept-action',incident:saved.id,revision:revoked.revision,
      action:action.actions[0].id,reason:'Human checked the separate evidence'});
    assert.equal(accepted.actions[0].accepted.by,record.commander);
    await json('/api/erasure/client/'+client.id,{confirmation:'erase '+client.id,workspaceRevision:(await json('/api/state')).revision});
    const erased = await json('/api/archive');
    assert.ok(!JSON.stringify(erased).includes(client.id));
    const erasedAgent = erased.audit.find(e=>e.id===rule.id).checklistAgent;
    assert.match(erasedAgent,/^erased-/);
    assert.equal((await current()).template.checklist[0].history.at(-1).by,erasedAgent);
    const replacement = await create('Replacement recorder',[service],['incidents:write']);
    await choose(replacement);
    const checkpoint = await json('/api/recovery/checkpoint');
    assert.ok(checkpoint.coordination.services.find(row=>row.id===service).checklistStanding.length);
    assert.equal((await runtime.http('/api/recovery/restore',{mode:'replace',checkpoint})).status,200);
    const restored = await json('/api/archive');
    assert.deepEqual(restored.audit,checkpoint.coordination.audit);
    assert.equal(restored.services.find(row=>row.id===service).checklistStanding,undefined);
    assert.equal((await current()).checklistDelegation,undefined);
    assert.deepEqual((await current()).actions,accepted.actions);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS scoped standing REST designation, separate human evidence acceptance, revocation and inactive checkpoint');
  } finally { await runtime.close(); }
}

if (import.meta.main) {
  await checklistDelegation();
  await checklistHistory();
  await continuingChecklist();
  await continuingClients();
}
