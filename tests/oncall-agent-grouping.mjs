import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixtureDeployment,localRelease} from './oncall-effect-release.mjs';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {prepareGroupingFixture} from './oncall-agent-fixtures.mjs';
import {resolveArgs} from '../src/modules/agent-door/conformance/protocol.mjs';
import {agentRuntime} from './agent-door-runtime.mjs';
import {autonomousPolicy, heldPolicy, seconds, signJws, canonical} from '../src/modules/agent-door/conformance/crypto.mjs';

const service = 'agent-service', other = 'agent-foreign-service';
const inspect = 'oncall.incidents.grouping', merge = 'oncall.incidents.merge', split = 'oncall.incidents.split';
const error = answer => answer.result?._meta?.['com.runeditrun/error'] ?? answer.body.error?.data;
const code = answer => error(answer)?.code;
const content = answer => {
  assert.equal(answer.result?.isError, false, code(answer));
  return answer.result.structuredContent;
};
const ref = row => ({id:row.id,revision:row.revision});
const fresh = args => ({...args,idempotency_key:randomUUID()});
const incident = (state, id) => state.incidents.find(row => row.id === id);
const links = state => state.incidents.filter(row => !row.mergedInto).flatMap(row => row.alerts.map(id => [id,row.id])).sort();
const declare = (title, alerts, scope=service) => ({type:'declare', service:scope, title, alerts, severity:'warning', summary:'Synthetic impact'});
const change = (record, type, args) => ({incident:record.id, revision:record.revision, type, ...args});

async function fixture(runtime) {
  const json = async (path, input, status=200) => {
    const response = await runtime.http(path, input);
    assert.equal(response.status, status, path + ' ' + (input?.type ?? ''));
    return response.json();
  };
  const state = () => json('/api/state');
  const command = (input, status) => json('/api/command', input, status);
  const choice = async (agent, scope=service) => ({type:'grouping-delegate',service:scope,agent,workspaceRevision:(await state()).revision});
  const delegate = async (agent, status) => command(await choice(agent),status);
  const source = 'grouping-monitor', key = randomBytes(32).toString('hex');
  await json('/api/sources',{id:source,key,scopes:[service,other]});
  const admit = async (name, scope=service, intent='trigger') => {
    const response = await runtime.request(runtime.origin+'/api/ingress/'+source,{
      method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({source,eventId:randomUUID(),key:name,generation:name,service:scope,environment:'production',
        intent,severity:'warning',title:name,observedAt:new Date().toISOString(),evidence:'https://evidence.example.invalid/'+name}),
    });
    assert.equal(response.status,201);
    return (await response.json()).id;
  };
  const signal = async (...args) => {
    const id = await admit(...args);
    return (await state()).alerts.find(row=>row.events.includes(id)).id;
  };
  const hold = async (name,args,review) => {
    const answer = await runtime.tool(name,args);
    assert.equal(answer.result?.resultType,'input_required',code(answer));
    const path = '/agents/api/approvals/'+answer.result._meta['com.runeditrun/approval'].id;
    const {approval} = await json(path);
    review?.(approval);
    return async () => (await json(path+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256})).approval;
  };
  assert.equal((await runtime.adopt()).status,200);
  return {json,state,command,choice,delegate,signal,admit,hold};
}

async function wholeMerges() {
  const runtime = await agentRuntime();
  try {
    const {tool, context:{agentId}} = runtime;
    const {json,state,command,choice,delegate,signal,admit,hold} = await fixture(runtime);
    const view = async row => content(await tool(inspect,{service,incident:row.id}));
    const plan = async (from,keep) => {
      const source = await view(from), target = await view(keep);
      assert.equal(source.delegation,target.delegation);
      assert.equal(source.whole.count,source.alerts.length);
      assert.equal(target.whole.count,target.alerts.length);
      return fresh({service,delegation:source.delegation,incident:target.incident.id,revision:target.incident.revision,
        source:source.incident,alerts:{source:source.whole,target:target.whole},reason:'Review entire source'});
    };
    const tools = (await runtime.mcp('tools/list')).result.tools;
    const schema = name => tools.find(row=>row.name===name);
    assert.ok(schema(inspect).outputSchema.properties.whole);
    assert.deepEqual(schema(merge).inputSchema.properties.alerts.oneOf[1].required,['source','target']);
    assert.equal(schema(split).inputSchema.properties.alerts.minItems,1);
    assert.match(await (await runtime.http('/docs/agents')).text(),/Allow whole incident merges/);
    const zero = await command(declare('Manual source',[]));
    let combined = await command(declare('Manual target',[]));
    const foreign = await command(declare('Private service',[],other));
    const legacy = await delegate(agentId);
    assert.equal((await view(zero)).whole,null);
    await command({...await choice(agentId),wholeMerge:'true'},400);
    await command({...await choice(null),wholeMerge:true},400);
    const fake = {count:0,membership:'0'.repeat(64),revisions:'0'.repeat(64)};
    const initial = fresh({service,delegation:legacy.id,incident:combined.id,revision:combined.revision,
      source:ref(zero),alerts:{source:fake,target:fake},reason:'Manual pair'});
    assert.equal(code(await tool(merge,initial)),'native_authority_required');
    const grant = await command({...await choice(agentId),wholeMerge:true});
    const empty = await plan(zero,combined);
    assert.equal(empty.delegation,grant.id);
    assert.equal(empty.alerts.source.count,0);
    assert.equal(code(await tool(merge,initial)),'native_authority_required');
    assert.equal(code(await tool(merge,fresh({...empty,source:ref(foreign)}))),'not_found');
    assert.equal(code(await tool(merge,fresh({...empty,incident:foreign.id}))),'not_found');
    for (const alerts of [[],true,'all',{source:empty.alerts.source},{...empty.alerts,all:true}])
      assert.equal(code(await tool(merge,fresh({...empty,alerts}))),'invalid_arguments');
    const separate = {service,delegation:grant.id,incident:combined.id,revision:combined.revision,
      title:'Separate',summary:'Independent',reason:'Distinct failure'};
    for (const alerts of [[],empty.alerts])
      assert.equal(code(await tool(split,fresh({...separate,alerts}))),'invalid_arguments');
    const race = await Promise.all([empty,fresh(empty)].map(async args=>({args,answer:await tool(merge,args)})));
    const wins = race.filter(row=>row.answer.result?.structuredContent);
    assert.equal(wins.length,1);
    const manual = content(wins[0].answer);
    assert.deepEqual(manual.moved,[]);
    const loser = race.find(row=>row!==wins[0]);
    assert.ok(['revision_conflict','decision_busy'].includes(code(loser.answer)),code(loser.answer));
    const joined = await state();
    assert.equal(incident(joined,zero.id).mergedInto.target,combined.id);
    assert.equal(joined.audit.filter(row=>row.kind==='merge-incidents').length,1);
    assert.deepEqual(incident(joined,zero.id).timeline.slice(0,-1),zero.timeline);
    assert.equal((await view(zero)).whole,null);

    await json('/api/intake/allowances',{id:'source:grouping-monitor',requests:600,events:300,revision:joined.revision});
    const events = [];
    for (let i=0;i<202;i++) events.push(await admit('whole-'+i));
    const admitted = await state();
    const ids = events.map(id=>admitted.alerts.find(row=>row.events.includes(id)).id);
    assert.equal(new Set(ids).size,202);
    for (const selected of [ids.slice(0,1),ids.slice(1,201)]) {
      const source = await command(declare('Source '+selected.length,selected));
      const args = await plan(source,combined);
      assert.equal(args.alerts.source.count,selected.length);
      const result = content(await tool(merge,args));
      assert.deepEqual(result.moved,selected);
      combined = incident(await state(),combined.id);
      assert.deepEqual(result.target,ref(combined));
    }
    assert.deepEqual(combined.alerts,ids.slice(0,201));
    let keep = await command(declare('Keep this record',[ids[201]]));
    const all = (await view(combined)).alerts;
    assert.deepEqual(all.map(row=>row.id),combined.alerts);
    const large = await plan(combined,keep);
    assert.equal(large.alerts.source.count,201);
    assert.equal(code(await tool(split,fresh({...separate,revision:combined.revision,alerts:all}))),'invalid_arguments');
    assert.equal(code(await tool(merge,fresh({...large,alerts:all.slice(0,200)}))),'revision_conflict');
    for (const source of [{...large.alerts.source,count:200},{...large.alerts.source,membership:fake.membership},
        {...large.alerts.source,revisions:fake.revisions},large.alerts.target])
      assert.equal(code(await tool(merge,fresh({...large,alerts:{...large.alerts,source}}))),'revision_conflict');

    // A held merge must see changes past the first selection and on the kept side.
    assert.equal((await runtime.adopt(heldPolicy())).status,200);
    const pending = await hold(merge,large,approval=>{
      const items = approval.summary.items;
      assert.ok(items.includes('Whole merge · source alerts 201 · target alerts 1'));
      assert.deepEqual(items.filter(item=>item.startsWith('Move alert ')),all.map(row=>'Move alert '+row.id+' revision '+row.revision));
      assert.ok(items.includes('Source '+combined.id+' revision '+combined.revision));
      assert.ok(items.includes('Keep '+keep.id+' revision '+keep.revision));
      assert.equal(approval.classes.find(row=>row.class==='sensitive').facts.measure,201);
    });
    await signal('whole-200');
    assert.equal((await pending()).code,'revision_conflict');
    const refreshed = await plan(combined,keep);
    assert.deepEqual(refreshed.source,large.source);
    assert.equal(refreshed.alerts.source.membership,large.alerts.source.membership);
    assert.notEqual(refreshed.alerts.source.revisions,large.alerts.source.revisions);
    const targetChange = await hold(merge,refreshed);
    await signal('whole-201');
    assert.equal((await targetChange()).code,'revision_conflict');
    const request = await plan(combined,keep);
    const changed = await hold(merge,request);
    const part = await command(change(combined,'split-incident',{alerts:[ids[200]],title:'Check tail',summary:'Independent',reason:'Review'}));
    assert.equal((await changed()).code,'revision_conflict');
    const reduced = incident(await state(),combined.id);
    assert.equal(reduced.alerts.length,200);
    assert.equal(code(await tool(merge,fresh({...request,source:ref(reduced)}))),'revision_conflict');
    combined = await command(change(reduced,'merge-incidents',{sources:[ref(part)],reason:'Confirmed common impact'}));
    assert.deepEqual(combined.alerts,ids.slice(0,201));
    assert.equal(code(await tool(merge,fresh({...request,source:ref(combined)}))),'revision_conflict');
    const oldGrant = await hold(merge,await plan(combined,keep));
    await delegate(agentId);
    assert.equal((await oldGrant()).code,'revision_conflict');
    assert.equal((await view(combined)).whole,null);
    assert.equal(code(await tool(merge,wins[0].args)),'native_authority_required');
    await command({...await choice(agentId),wholeMerge:true});

    keep = await command(change(keep,'transition',{state:'acknowledged',summary:'Responding'}));
    keep = await command(change(keep,'snooze',{minutes:60}));
    const deadline = await hold(merge,await plan(combined,keep));
    assert.equal((await deadline()).code,'active_deadline');
    keep = await command(change(keep,'cancel-deadline',{}));
    const blocked = await hold(merge,await plan(combined,keep));
    // Synthetic persisted retry only. No destination, provider, scheduled job or send.
    const delivery = randomUUID();
    await runtime.db.prepare("INSERT INTO oc_page_deliveries(id,alert,status,next_attempt,created_at,updated_at) VALUES (?,?,'retry',?,?,?)")
      .bind(delivery,ids[200],Date.now()+3600000,Date.now(),Date.now()).run();
    assert.equal((await blocked()).code,'active_page');
    await runtime.db.prepare("UPDATE oc_page_deliveries SET status='failed' WHERE id=?").bind(delivery).run();
    const history = () => runtime.db.prepare('SELECT * FROM oc_page_deliveries WHERE id=?').bind(delivery).first();
    const prior = await history(), before = await state(), paging = await json('/api/paging/state');
    const ready = await plan(combined,keep);
    const approve = await hold(merge,ready,approval=>{
      assert.ok(approval.summary.items.includes('Move alert '+ids[200]+' revision '+(all.at(-1).revision+1)));
      assert.equal(approval.classes.find(row=>row.class==='sensitive').facts.measure,202);
    });
    assert.deepEqual(await state(),before);
    assert.equal((await approve()).state,'executed');
    const saved = content(await tool(merge,ready));
    assert.deepEqual(saved.moved,combined.alerts);
    const after = await state(), alias = incident(after,combined.id), kept = incident(after,keep.id);
    assert.equal(after.revision,before.revision+1);
    assert.deepEqual(kept.alerts,[ids[201],...combined.alerts]);
    assert.deepEqual(kept.deadlines,keep.deadlines);
    assert.equal(alias.mergedInto.target,keep.id);
    assert.deepEqual(ref(alias),saved.source);
    assert.deepEqual(ref(kept),saved.target);
    for (const entry of [alias.timeline.at(-1),kept.timeline.at(-1),after.audit.at(-1)]) {
      assert.equal(entry.operationId,saved.operation);
      assert.equal(entry.metadata.agent.agent.id,agentId);
      assert.equal(entry.metadata.agent.approvers.length,1);
    }
    assert.deepEqual(after.alerts,before.alerts);
    assert.deepEqual(after.events,before.events);
    assert.deepEqual(after.apiOutbox,before.apiOutbox);
    assert.deepEqual(await json('/api/paging/state'),{...paging,workspaceRevision:after.revision});
    assert.deepEqual(await history(),prior);
    assert.deepEqual(incident(after,foreign.id),foreign);
    // Compensate on this store, then recover the original result despite new membership and observations.
    const undo = await command(change(kept,'split-incident',{alerts:saved.moved,title:'Separate impact',
      summary:'Review completed',reason:'Restore the original grouping'}));
    assert.deepEqual(undo.alerts,combined.alerts);
    await signal('whole-200');
    await runtime.restart();
    const corrected = await state();
    assert.deepEqual(incident(corrected,keep.id).alerts,keep.alerts);
    assert.deepEqual(incident(corrected,alias.id),alias);
    assert.deepEqual(content(await tool(merge,ready)),saved);
    assert.equal(code(await tool(merge,{...ready,alerts:large.alerts})),'idempotency_conflict');
    assert.deepEqual(await state(),corrected);
    assert.deepEqual(await history(),prior);
    await delegate(null);
    assert.equal(code(await tool(merge,ready)),'native_authority_required');
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS whole merges 0/1/200/201, competing calls, held membership and both alert revisions, deadline and retry guards, compensation and restart');
  } finally { await runtime.close(); }
}

async function corrections() {
  const runtime = await agentRuntime();
  try {
    const {tool, mcp, context:{agentId}} = runtime;
    const {json,state,command,choice,delegate,signal,hold} = await fixture(runtime);
    const owner = (await json('/api/workspace')).member;
    const list = (await mcp('tools/list')).result.tools, guide = await (await runtime.http('/docs/agents')).text();
    for (const name of [inspect,merge,split]) {
      const row = list.find(entry => entry.name === name);
      assert.equal(row._meta['com.runeditrun/scope'],name===inspect?'incidents:read':'grouping:write');
      assert.equal(row.annotations.readOnlyHint,name===inspect);
      assert.ok(guide.includes(name));
    }
    const a = await signal('one'), b = await signal('two'), c = await signal('three'), foreign = await signal('outside',other);
    const unlinked = await signal('unlinked');
    const view = async args => content(await tool(inspect,{service,...args}));
    assert.equal((await view({alert:b})).incident,null);
    const denied = await choice(agentId);
    const responder = await runtime.memberSession('Synthetic lead','responder');
    assert.equal((await responder.http('/api/command',denied)).status,403);
    const decision = await delegate(agentId);
    await command(denied,409);
    const foreignTarget = await command(declare('Private title',[foreign],other));
    await command({type:'service-template',service,baseVersion:0,severityWording:{critical:'Down',warning:'Slow',info:'Watch'},
      impactPrompt:'What changed?',incidentTypes:['Dependency'],checklist:[{id:'impact',text:'Record impact'}],reason:'First response'});
    let target = await command({...declare('Primary',[a]),incidentType:'Dependency'});
    target = await command(change(target,'transition',{state:'acknowledged',summary:'Human takes command'}));
    target = await command(change(target,'template-check',{item:'impact',done:true}));
    let source = await command(declare('Other incident',[b,c]));
    source = await command(change(source,'note',{text:'Original evidence remains here'}));
    source = await command(change(source,'action',{title:'Confirm independent impact',priority:'P2',
      owner:owner.id,due:'2027-02-01',completionPolicy:'human-review'}));
    const original = await view({alert:b});
    assert.deepEqual(original.incident,ref(source));
    assert.equal(original.delegation,decision.id);
    const args = fresh({service,delegation:decision.id,incident:target.id,revision:target.revision,
      source:ref(source),alerts:original.alerts,reason:'Common cause'});
    const before = await state();
    assert.equal(code(await tool(merge,args,{scope:'incidents:read incidents:write'})),'insufficient_scope');
    assert.equal(code(await tool(merge,args,{scope:'grouping:write'})),'insufficient_scope');
    assert.equal(code(await tool(merge,{...args,service:other})),'native_authority_required');
    for (const patch of [{incident:foreignTarget.id},{source:{id:foreignTarget.id,revision:888}},
        {alerts:[{id:foreign,revision:8}]}]) {
      const failed = await tool(merge,fresh({...args,...patch}));
      assert.equal(code(failed),'not_found');
      assert.ok(!JSON.stringify(failed.body).includes(foreignTarget.title));
      assert.equal(error(failed).current_revision,undefined);
    }
    assert.equal(code(await tool(merge,fresh({...args,alerts:[args.alerts[0]]}))),'revision_conflict');
    assert.equal(code(await tool(merge,fresh({...args,alerts:[args.alerts[0],args.alerts[0]]}))),'invalid_arguments');
    assert.equal(code(await tool(merge,fresh({...args,source:{id:source.id}}))),'invalid_arguments');
    for (const [patch,row] of [[{revision:99},target],[{source:{id:source.id,revision:99}},source]]) {
      const refused = await tool(merge,fresh({...args,...patch}));
      assert.equal(code(refused),'revision_conflict');
      assert.equal(error(refused).id,row.id);
      assert.equal(error(refused).current_revision,row.revision);
      assert.match(error(refused).next,/grouping/);
    }
    await json('/agents/api/pause',{paused:true});
    assert.equal(code(await tool(merge,args)),'agents_paused');
    await json('/agents/api/pause',{paused:false});
    const blocked = autonomousPolicy();
    blocked.rules.push({id:'hold-evidence',class:'sensitive',do:'blocked'});
    assert.equal((await runtime.adopt(blocked)).status,200);
    assert.equal(code(await tool(merge,args)),'policy_blocked');
    assert.equal((await runtime.adopt()).status,200);
    assert.deepEqual(await state(),before);
    await signal('two');
    const stale = await tool(merge,args);
    assert.equal(code(stale),'revision_conflict');
    assert.equal(error(stale).id,b);
    const current = await view({incident:source.id});
    assert.equal(error(stale).current_revision,current.alerts[0].revision);
    const ready = fresh({...args,alerts:current.alerts});
    const staleLast = structuredClone(ready);
    staleLast.alerts.at(-1).revision++;
    assert.equal(error(await tool(merge,fresh(staleLast))).id,c);
    const baseline = await state(), paging = await json('/api/paging/state');
    await runtime.db.exec("CREATE TRIGGER refuse_grouping BEFORE INSERT ON oc_admin_audit WHEN NEW.kind='command.merge-incidents' AND NEW.workspace_after>NEW.workspace_before BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    try {
      const failed = await tool(merge,fresh(ready));
      assert.ok(failed.result?.isError || failed.body.error);
      assert.deepEqual(await state(),baseline);
    } finally { await runtime.db.exec('DROP TRIGGER refuse_grouping'); }
    const lost = await runtime.discardToolResponse(merge,ready);
    assert.equal(lost.status,200);
    assert.ok(lost.discarded && !lost.bodyRead);
    const merged = await state();
    assert.equal(merged.revision,baseline.revision+1);
    const kept = incident(merged,target.id), alias = incident(merged,source.id);
    assert.equal(alias.mergedInto.target,kept.id);
    assert.deepEqual(alias.timeline.slice(0,-1),source.timeline);
    assert.equal(source.actions.length,1);
    assert.deepEqual(alias.actions,source.actions);
    assert.deepEqual(kept.actions,target.actions);
    assert.deepEqual(kept.alerts,[a,b,c]);
    assert.deepEqual(kept.template,target.template);
    assert.equal(kept.commander,owner.id);
    assert.deepEqual(merged.audit.at(-1).metadata.agent,alias.timeline.at(-1).metadata.agent);
    assert.equal(merged.audit.at(-1).metadata.agent.sponsor,owner.id);
    assert.equal(merged.audit.at(-1).metadata.agent.agent.id,agentId);
    await runtime.restart();
    const answer = await tool(merge,ready), receipt = content(answer);
    assert.deepEqual(receipt.source,ref(alias));
    assert.deepEqual(receipt.target,ref(kept));
    assert.deepEqual(receipt.moved,[b,c]);
    assert.equal(receipt.outcome,'merged');
    assert.deepEqual(answer.decision.classes.map(row=>row.class),['standard','sensitive']);
    const uris = answer.result.content.filter(row=>row.type==='resource_link').map(row=>row.uri);
    assert.deepEqual(uris,[kept,alias].map(row=>'oncall://incidents/'+row.id));
    for (const [index,uri] of uris.entries()) assert.deepEqual((await runtime.completeResource(uri)).value.timeline,[kept,alias][index].timeline);
    assert.deepEqual((await view({incident:alias.id})).incident,ref(kept));
    assert.equal(code(await tool(merge,{...ready,reason:'Changed retry'})),'idempotency_conflict');
    const repeat = fresh({service,title:'Already linked',severity:'warning',summary:'No duplicate',alerts:[b]});
    assert.deepEqual(content(await tool('oncall.incidents.declare',repeat)),{...ref(kept),outcome:'already_linked'});
    assert.equal(code(await tool('oncall.incidents.declare',fresh({...repeat,alerts:[b,unlinked]}))),'revision_conflict');
    assert.equal(code(await tool('oncall.incidents.declare',fresh(repeat),{scope:'incidents:write'})),'insufficient_scope');
    assert.deepEqual(await state(),merged);

    const separate = fresh({service,delegation:decision.id,incident:kept.id,revision:kept.revision,
      alerts:current.alerts,title:'Separate impact',summary:'Confirmed independent',reason:'Undo incorrect grouping'});
    assert.equal((await runtime.adopt(heldPolicy())).status,200);
    const changedAlert = await tool(split,fresh({...separate,alerts:original.alerts}));
    assert.equal(code(changedAlert),'revision_conflict');
    assert.equal(error(changedAlert).id,b);
    const pending = await hold(split,separate);
    assert.deepEqual(await state(),merged);
    assert.equal((await pending()).state,'executed');
    const childResult = content(await tool(split,separate));
    const after = await state(), child = incident(after,childResult.target.id), parent = incident(after,target.id);
    assert.deepEqual(childResult.source,ref(parent));
    assert.deepEqual(childResult.target,ref(child));
    assert.deepEqual(child.alerts,[b,c]);
    assert.deepEqual(parent.alerts,[a]);
    assert.equal(child.splitFrom.incident,target.id);
    assert.equal(child.timeline[0].metadata.agent.approvers[0].id,owner.id);
    assert.equal(child.commander,target.commander);
    assert.deepEqual(child.runbook,target.runbook);
    assert.deepEqual(child.template,target.template);
    assert.equal(child.checklistDelegation,undefined);
    assert.equal((await view({alert:b})).incident.id,child.id);
    assert.equal(code(await tool('oncall.incidents.declare',fresh({...repeat,alerts:[a,b]}))),'revision_conflict');
    assert.deepEqual(content(await tool('oncall.incidents.declare',fresh(repeat))),{...ref(child),outcome:'already_linked'});
    assert.deepEqual(after.apiOutbox,baseline.apiOutbox);
    assert.deepEqual(after.alerts,baseline.alerts);
    assert.deepEqual(after.events,baseline.events);
    assert.deepEqual(incident(after,foreignTarget.id),foreignTarget);
    assert.equal(after.revision,baseline.revision+2);
    assert.deepEqual(await json('/api/paging/state'),{...paging,workspaceRevision:after.revision});
    await runtime.restart();
    assert.deepEqual(content(await tool(split,separate)),childResult);
    assert.deepEqual(await state(),after);
    const again = fresh({...ready,revision:parent.revision,source:ref(child)});
    const delayed = await hold(merge,again);
    await delegate(null);
    const renewed = await delegate(agentId);
    const refused = await delayed();
    assert.equal(refused.state,'refused');
    assert.equal(refused.code,'revision_conflict');
    assert.equal(code(await tool(split,separate)),'native_authority_required');
    assert.equal(code(await tool(merge,ready)),'native_authority_required');
    assert.deepEqual((await state()).incidents,after.incidents);
    const undo = fresh({...again,delegation:renewed.id});
    const staleApproval = await hold(merge,undo);
    const noted = await command(change(parent,'note',{text:'Review before undo'}));
    assert.equal((await staleApproval()).code,'revision_conflict');
    assert.equal((await runtime.adopt()).status,200);
    const undoResult = content(await tool(merge,fresh({...undo,revision:noted.revision})));
    assert.equal(undoResult.target.id,parent.id);
    assert.deepEqual(links(await state()),links(merged));
    const checkpoint = await json('/api/recovery/checkpoint');
    const broken = structuredClone(checkpoint);
    broken.coordination.audit.find(row=>row.grouping).grouping.delegation = randomUUID();
    await json('/api/recovery/restore',{mode:'replace',checkpoint:broken},400);
    await json('/api/recovery/restore',{mode:'replace',checkpoint});
    const restored = await json('/api/archive');
    assert.deepEqual(restored.incidents,checkpoint.coordination.incidents);
    assert.equal(restored.services.find(row=>row.id===service).groupingDelegation,undefined);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS scoped grouping, retained links and evidence, stale revisions, audit rollback, lost response, held split, withdrawal, reviewed undo and inactive restore');
  } finally { await runtime.close(); }
}

async function localRaces(whole = false) {
  const runtime = await agentRuntime();
  try {
    const {json,state,command,choice,delegate,signal} = await fixture(runtime);
    const create = async (name, services, permissions) => {
      const key = randomBytes(32).toString('hex');
      const row = await json('/api/automation/clients',{name,services,permissions,key},201);
      return {...row, agent:'oncall-client:'+row.id, call:(name,args)=>runtime.tool(name,args,{},key)};
    };
    const scopes = ['incidents:read','grouping:write'];
    const client = await create('Grouping only',[service],scopes);
    const outside = await create('Other client',[other],scopes);
    const writer = await create('Coordination',[service],['incidents:read','incidents:write']);
    await delegate(outside.agent,403);
    await delegate(writer.agent,403);
    const grant = whole ? await command({...await choice(client.agent),wholeMerge:true}) : await delegate(client.agent);
    const a = await signal('first'), b = await signal('second'), foreign = await signal('foreign',other);
    const target = await command(declare('Local',[a,b]));
    const unrelated = await command(declare('Outside',[foreign],other));
    const call = client.call;
    const projected = content(await call(inspect,{service,incident:target.id}));
    assert.equal(projected.delegation,grant.id);
    const args = fresh({service,incident:target.id,revision:target.revision,delegation:grant.id,
      title:'One split',summary:'One impact',alerts:projected.alerts.slice(0,1),reason:'Separate failure'});
    assert.equal(code(await writer.call(split,args)),'insufficient_scope');
    assert.equal(code(await outside.call(split,args)),'not_found');
    assert.equal(code(await call(inspect,{service,alert:foreign})),'not_found');
    assert.equal(code(await call(inspect,{service:other,incident:unrelated.id})),'not_found');
    assert.equal(code(await call('oncall.notes.add',fresh({incident:target.id,revision:target.revision,text:'No note access'}))),'insufficient_scope');
    assert.equal(code(await call(split,fresh({...args,alerts:[{id:foreign,revision:1}]}))),'not_found');
    const before = await state();
    const race = await Promise.all([args,fresh(args)].map(async input => ({input,answer:await call(split,input)})));
    const winners = race.filter(row=>row.answer.result?.structuredContent);
    assert.equal(winners.length,1);
    const loser = race.find(row=>row!==winners[0]);
    assert.ok(['revision_conflict','decision_busy'].includes(code(loser.answer)),code(loser.answer));
    const saved = content(winners[0].answer);
    const once = await state();
    assert.equal(once.revision,before.revision+1);
    assert.equal(once.incidents.length,before.incidents.length+1);
    assert.equal(once.audit.at(-1).metadata.agent.client,client.id);
    assert.deepEqual(incident(once,unrelated.id),unrelated);
    assert.deepEqual(content(await call(split,winners[0].input)),saved);
    assert.equal(code(await call(split,loser.input)),'revision_conflict');
    assert.deepEqual(await state(),once);
    const snapshot = async row => content(await call(inspect,{service,incident:row.id})).whole;
    const selection = whole ? {source:await snapshot(saved.target),target:await snapshot(saved.source)} : args.alerts;
    const group = fresh({service,incident:target.id,revision:saved.source.revision,delegation:grant.id,
      source:saved.target,alerts:selection,reason:'Rejoin'});
    assert.equal(code(await outside.call(merge,group)),'not_found');
    assert.equal(code(await writer.call(merge,group)),'insufficient_scope');
    // Interrupt the Base outcome publication after the native batch commits.
    await runtime.db.exec("CREATE TRIGGER interrupt_result BEFORE UPDATE ON agent_door_calls WHEN NEW.state='done' BEGIN SELECT RAISE(ABORT,'synthetic interrupted publication'); END");
    try {
      const failed = await call(merge,group);
      assert.equal(code(failed),'execution_failed');
    } finally { await runtime.db.exec('DROP TRIGGER interrupt_result'); }
    const committed = await state();
    assert.equal(committed.revision,once.revision+1);
    assert.deepEqual(links(committed),links(before));
    if (whole) await signal('first');
    const retained = await state();
    await runtime.restart();
    const recovered = content(await call(merge,group));
    assert.equal(recovered.operation,committed.audit.at(-1).operationId);
    assert.deepEqual(recovered.target,ref(incident(committed,target.id)));
    assert.deepEqual(recovered.source,ref(incident(committed,saved.target.id)));
    assert.deepEqual(recovered.moved,[a]);
    assert.deepEqual(await state(),whole ? retained : committed);
    // A human can still perform the broader merge. Neither the current
    // incident nor any retained alias can bypass the narrower mandate.
    const mixed = await command(change(incident(committed,target.id),'merge-incidents',
      {sources:[ref(unrelated)],reason:'Human cross-service decision'}));
    assert.equal(code(await call(merge,group)),'not_found');
    assert.equal(code(await call(inspect,{service,incident:mixed.id})),'not_found');
    assert.equal(code(await call(split,fresh({...args,revision:mixed.revision}))),'not_found');
    const human = await command(change(mixed,'split-incident',{alerts:[b],title:'Human correction',summary:'Local',reason:'Manual review'}));
    assert.deepEqual(human.alerts,[b]);
    assert.equal(code(await call(inspect,{service,incident:human.id})),'not_found');
    await json('/api/automation/clients/'+client.id+'/revoke',{revision:client.revision});
    assert.equal((await call(split,winners[0].input)).status,401);
    assert.equal((await state()).services.find(row=>row.id===service).groupingDelegation,undefined);
    // A retained client may have narrower rights than it had at the time of the decision.
    const narrowed = await json('/api/archive');
    const historical = narrowed.apiClients.find(row=>row.id===client.id);
    historical.permissions = ['incidents:read'];
    historical.services = [other];
    if (whole) {
      const malformed = structuredClone(narrowed);
      delete malformed.audit.find(row=>row.id===grant.id).wholeMerge;
      await json('/api/restore',{mode:'replace',archive:malformed},400);
    }
    await json('/api/restore',{mode:'replace',archive:narrowed});
    await runtime.restart();
    const inactive = await json('/api/archive');
    assert.deepEqual(inactive.incidents,narrowed.incidents);
    assert.deepEqual(inactive.audit,narrowed.audit);
    assert.equal(inactive.services.find(row=>row.id===service).groupingDelegation,undefined);
    assert.equal((await call(merge,group)).status,401);
    await json('/api/erasure/client/'+client.id,{confirmation:'erase '+client.id,workspaceRevision:(await state()).revision});
    const archive = await json('/api/archive');
    assert.ok(!JSON.stringify(archive).includes(client.id));
    await json('/api/restore',{mode:'replace',archive});
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS scoped client, competing splits, interrupted publication recovery, human cross-service controls, private lineage and revocation',whole ? '(whole)' : '(list)');
  } finally { await runtime.close(); }
}

async function sponsorChanges() {
  const runtime = await agentRuntime();
  try {
    const {state,command,choice,signal} = await fixture(runtime);
    const sponsor = await runtime.memberSession('Grouping sponsor','admin');
    const id = sponsor.member.id, sub = randomUUID(), email = 'grouping@example.invalid', agent = 'grouping-'+randomUUID();
    await runtime.settings([{id:sub,email,name:sponsor.member.name,role:'admin',invite:1}],3);
    assert.equal((await runtime.http('/api/rer/people-link',{businessId:sub,memberId:id,revision:3})).status,303);
    const identity = {sub,email,act:{sub:agent,name:'Grouping agent',specialist:'oncall-responder'},
      scope:'incidents:read grouping:write',consent:randomUUID()};
    const call = (name,args) => runtime.tool(name,args,identity);
    const alert = await signal('sponsored'), foreign = await signal('independent',other);
    const one = await command(declare('One',[alert])), two = await command(declare('Two',[foreign],other));
    const view = async row => content(await call(inspect,{service:row.service,incident:row.id}));
    assert.equal((await view(one)).delegation,null);
    await command(await choice(agent),403);
    const select = async scope => {
      const response = await sponsor.http('/api/command',await choice(agent,scope));
      assert.equal(response.status,200);
      return (await response.json()).id;
    };
    const first = await select(service);
    assert.equal((await view(two)).delegation,null);
    const second = await select(other);
    const request = async (row,delegation) => fresh({service:row.service,incident:row.id,revision:row.revision,
      delegation,alerts:(await view(row)).alerts,title:'Separate signal',summary:'New impact',reason:'Confirm ownership'});
    const primary = await request(one,first), secondary = await request(two,second);
    assert.equal(code(await call(split,{...secondary,delegation:first})),'native_authority_required');
    const saved = content(await call(split,primary));
    assert.equal((await state()).audit.at(-1).metadata.agent.sponsor,id);
    assert.equal((await view(two)).delegation,second);
    assert.deepEqual(content(await call(split,primary)),saved);
    await command({type:'member',id,role:'responder',active:true});
    for (const row of (await state()).services) assert.equal(row.groupingDelegation,undefined);
    assert.equal(code(await call(split,primary)),'native_authority_required');
    assert.equal(code(await call(split,secondary)),'native_authority_required');
    await command({type:'member',id,role:'admin',active:true});
    assert.equal(code(await call(split,secondary)),'native_authority_required');
    const renewed = await request(two,await select(other));
    const {signer,person,business,origin} = runtime.context, iat = seconds(runtime.context.now);
    const settings = await signJws(signer.privateKey,signer.kid,'rer-business-settings+jwt',{
      v:1,iss:signer.issuer,aud:origin,sub:signer.installationId,business,email:person.email,owner_id:person.sub,
      jti:randomUUID(),iat,exp:iat+300,rev:4,values:{},logo:null,team:null,detached:true,
    });
    assert.equal((await runtime.http('/api/rer/business-settings',{settings})).status,200);
    assert.equal((await call(split,renewed)).status,401);
    assert.deepEqual(incident(await state(),two.id),two);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS independent designations, current Business sponsor, narrowing without revival and signed Stop');
  } finally { await runtime.close(); }
}

// Run the shipped grouping references across autonomous and held calls.
async function registryJourney() {
  const runtime = await agentRuntime();
  try {
    const {json,signal,state} = await fixture(runtime);
    await signal('observed',other);
    await signal('observed',other,'recover');
    const http = async (path,input,{status}={}) => ({body:await json(path,input,status)});
    const {client,records} = await prepareGroupingFixture(http,'retained','grouping-monitor');
    const outputs = new Map(), fixtures = {grouping:records};
    const steps = runtime.context.surface.journey.filter(step=>step.client==='grouping');
    assert.deepEqual(steps.map(step=>step.tool),[inspect,merge,split]);
    const baseline = await state();
    for (const step of steps) {
      const fields = resolveArgs(step.args,outputs,{fixtures});
      const args = step.tool===inspect ? fields : fresh(fields);
      if (step.tool===split) assert.equal((await runtime.adopt(heldPolicy())).status,200);
      const invoke = () => runtime.tool(step.tool,args,{},client.token);
      let answer = await invoke();
      assert.deepEqual(answer.decision.classes.map(item=>item.class),step.expect.map(item=>item.class));
      if (step.tool===split) {
        assert.equal(answer.result.resultType,'input_required');
        const path = '/agents/api/approvals/'+answer.result._meta['com.runeditrun/approval'].id;
        const {approval} = await json(path);
        const result = await json(path+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256});
        assert.equal(result.approval.state,'executed');
        answer = await invoke();
      }
      const result = content(answer);
      outputs.set(step.id,result);
      if (step.eventWitness) {
        assert.equal(code(await runtime.tool('oncall.events.list',{}, {},client.token)),'insufficient_scope');
        const observed = content(await runtime.tool('oncall.events.list',{limit:200},
          {scope:'events:read '+step.eventWitness.resourceScope}));
        const changes = observed.events.filter(event=>event.type===step.eventWitness.type && event.actor.agent.id===client.agent.id);
        assert.deepEqual(changes.map(event=>event.uri).sort(),[result.source,result.target].map(row=>'oncall://incidents/'+row.id).sort());
      }
      if (step.resource) {
        const expected = resolveArgs(step.resource.state,outputs,{fixtures});
        const uri = answer.result.content.find(row=>row.type==='resource_link').uri;
        const readback = (await runtime.completeResource(uri,{bearer:client.token})).value;
        assert.deepEqual(ref(readback),expected);
      }
    }
    const end = await state();
    const parent = incident(end,records.target);
    assert.equal(parent.sourceRecoveryHistory.length,1);
    assert.deepEqual(parent.sourceRecoveryHistory[0].alerts,[records.alert]);
    const child = incident(end,outputs.get('grouping-split').target.id);
    assert.equal(child.recovery,parent.recovery);
    assert.equal(child.sourceRecovery.receipt,parent.sourceRecoveryHistory[0].receipt);
    assert.deepEqual(end.events,baseline.events);
    assert.deepEqual(end.alerts,baseline.alerts);
    assert.deepEqual(end.apiOutbox,baseline.apiOutbox);
    const archive = await json('/api/archive');
    await json('/api/restore',{mode:'replace',archive});
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS generated grouping journey, native evidence classification, held readback and recovery history through restore');
  } finally { await runtime.close(); }
}

async function qualifiedGrouping() {
  const document = JSON.parse(await readFile(new URL('./fixtures/effect-policy.json',import.meta.url)));
  const ownerId = document.rules.find(rule=>rule.class==='customer-send').approver[0].slice(7);
  const runtime = await agentRuntime({deployment:fixtureDeployment,ownerId,clock:Date.now()});
  try {
    const scope = 'grouping:write incidents:read';
    const release = await localRelease(runtime,true,[[scope,['incidents.grouping','incidents.merge','incidents.split']]]);
    const {signer,business,agentId} = runtime.context, iat = seconds(runtime.context.now);
    const revision = {revision:1,catalogue:document.catalogue,document_sha256:createHash('sha256').update(canonical(document)).digest('hex')};
    const revision_signature = await signJws(signer.privateKey,signer.kid,'rer-agent-policy-revision+jwt',{
      ...revision,v:1,iss:signer.issuer,business,confirmed_by:ownerId,confirmed_at:new Date(iat*1000).toISOString(),iat});
    const policy = await runtime.adopt(document,{receiver_authority:release.authority,catalogue:document.catalogue,revision_signature});
    assert.equal(policy.status,200);
    const grant = name => ({seed:'oncall',scope:release.claim(name).scope,policy:{...revision,
      installation_id:signer.installationId,seq:runtime.context.seq,receiver:release.claim(name).receiver}});
    const claims = grant('incidents.grouping');
    const listed = async identity => (await runtime.mcp('tools/list',{},identity)).result.tools.map(row=>row.name);
    assert.deepEqual(await listed(claims),[inspect,merge,split]);
    assert.ok(!(await listed(grant('incidents.update'))).includes(merge));
    const state = async () => (await runtime.http('/api/state')).json();
    const command = async args => {
      const response = await runtime.http('/api/command',args);
      assert.equal(response.status,200);
      return response.json();
    };
    const alert = (await state()).alerts.find(row=>row.service===service).id;
    const target = await command(declare('Retained target',[]));
    const source = await command(declare('Retained source',[alert]));
    const call = (name,args) => runtime.tool(name,args,claims);
    const view = async () => content(await call(inspect,{service,alert}));
    assert.equal((await view()).delegation,null);
    const decision = await command({type:'grouping-delegate',service,agent:agentId,workspaceRevision:(await state()).revision});
    const inspected = await view();
    assert.equal(inspected.delegation,decision.id);
    const args = fresh({service,delegation:decision.id,incident:target.id,revision:target.revision,
      source:ref(source),alerts:inspected.alerts,reason:'Reviewed under the effect catalogue'});
    const answer = await call(merge,args);
    const saved = content(answer);
    assert.deepEqual(answer.decision.classes.map(item=>item.class),['own-tool-work']);
    assert.deepEqual(content(await call(merge,args)),saved);
    assert.deepEqual((await view()).incident,saved.target);
    assert.equal(inspected.whole,null);
    const manual = await command(declare('Manual source',[]));
    const wholeGrant = await command({type:'grouping-delegate',service,agent:agentId,wholeMerge:true,workspaceRevision:(await state()).revision});
    const whole = fresh({...args,delegation:wholeGrant.id,revision:saved.target.revision,source:ref(manual),alerts:{
      source:content(await call(inspect,{service,incident:manual.id})).whole,target:(await view()).whole}});
    const result = await call(merge,whole);
    assert.deepEqual(content(result).moved,[]);
    assert.deepEqual(result.decision.classes.map(item=>item.class),['own-tool-work']);
    assert.deepEqual(content(await call(merge,whole)),content(result));
    const before = await state();
    await release.withdraw(scope);
    assert.deepEqual(await listed(claims),[]);
    for (const input of [args,whole]) {
      const denied = await call(merge,input);
      assert.equal(denied.result?.structuredContent,undefined);
      assert.ok(denied.body.error || denied.result?.isError);
    }
    assert.deepEqual(await state(),before);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS separate effect catalogue enrollment, ordinary grant isolation and withdrawn discovery and replay');
  } finally { await runtime.close(); }
}

export async function groupingJourneys() {
  await wholeMerges();
  await qualifiedGrouping();
  await registryJourney();
  await localRaces();
  await localRaces(true);
  await sponsorChanges();
  await corrections();
}
if (import.meta.main) await groupingJourneys();
