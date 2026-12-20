import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {agentRuntime} from './agent-door-runtime.mjs';
import {autonomousPolicy, heldPolicy, seconds, signJws} from '../src/modules/agent-door/conformance/crypto.mjs';

const service = 'agent-foreign-service', other = 'agent-service';
const read = 'oncall.templates.read', publish = 'oncall.templates.publish';
const definition = {severityWording:{critical:'Down',warning:'Slow',info:'Watching'}, impactPrompt:'What changed?',
  incidentTypes:['Dependency'], checklist:[{id:'impact', text:'Record impact'}], reason:'Synthetic first response'};
const code = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body.error?.data?.code;
const content = answer => {
  assert.equal(answer.result?.isError, false, code(answer));
  return answer.result.structuredContent;
};
const args = ({baseVersion, delegation}, changes={}) => ({service, baseVersion, delegation, ...definition, ...changes, idempotency_key:randomUUID()});
const svc = state => state.services.find(row => row.id === service);
const publications = state => state.audit.filter(row => row.kind === 'service-template');

function native(runtime) {
  const json = async (path, input, status=200) => {
    const response = await runtime.http(path, input);
    assert.equal(response.status, status, path + ' ' + (input?.type ?? ''));
    return response.json();
  };
  const command = (input,status) => json('/api/command',input,status);
  const state = () => json('/api/state');
  const choice = async agent => ({type:'template-delegate',service,agent,workspaceRevision:(await state()).revision});
  const delegate = async (agent,status) => command(await choice(agent),status);
  const hold = async input => {
    const pending = await runtime.tool(publish,input);
    assert.equal(pending.result?.resultType,'input_required',code(pending));
    const path = '/agents/api/approvals/'+pending.result._meta['com.runeditrun/approval'].id;
    const {approval} = await json(path);
    return async () => (await json(path+'/approve',{revision:approval.revision,summary_sha256:approval.summary_sha256})).approval;
  };
  return {json,command,state,choice,delegate,hold};
}

export async function templatePublishing() {
  const runtime = await agentRuntime();
  try {
    const {tool, context, mcp, adopt} = runtime;
    const {json,command,state,choice,delegate,hold} = native(runtime);
    const {agentId} = context;
    const current = async () => content(await tool(read,{service}));
    const paging = await json('/api/paging/state');
    const owner = (await json('/api/workspace')).member;
    assert.equal((await adopt()).status,200);
    const listing = (await mcp('tools/list')).result.tools;
    for (const [name,scope] of [[read,'templates:read'],[publish,'templates:write']]) {
      const listed = listing.find(row=>row.name===name);
      assert.equal(listed._meta['com.runeditrun/scope'],scope);
      assert.equal(listed.annotations.readOnlyHint,name===read);
      assert.ok((await (await runtime.http('/docs/agents')).text()).includes(name));
    }
    const empty = await current();
    assert.deepEqual(empty,{service,baseVersion:0,template:null,delegation:null});
    const responder = await runtime.memberSession('Synthetic lead','responder');
    const grant = await choice(agentId);
    assert.equal((await responder.http('/api/command',grant)).status,403);
    assert.equal((await responder.http('/api/command',{type:'service-template',service,baseVersion:0,...definition})).status,403);
    await delegate('unknown-agent',403);
    const unauthorized = args({...empty,delegation:randomUUID()});
    assert.equal(code(await tool(publish,unauthorized)),'native_authority_required');
    const chosen = await command(grant);
    await command(grant,409);
    const first = args(await current());
    assert.equal(first.delegation,chosen.id);
    const prior = await state();
    assert.equal(code(await tool(publish,first,{scope:'incidents:write services:write templates:read'})),'insufficient_scope');
    assert.equal(code(await tool(publish,first,{act:{sub:'different-'+randomUUID(),name:'Second agent',specialist:'oncall-responder'}})),'native_authority_required');
    assert.equal(code(await tool(publish,{...first,expected_revision:1})),'revision_conflict');
    assert.equal(code(await tool(publish,{...first,service:other})),'native_authority_required');
    assert.equal(code(await tool(publish,{...first,checklist:[...first.checklist,...first.checklist]})),'native_request_invalid');
    await json('/agents/api/pause',{paused:true});
    assert.equal(code(await tool(publish,first)),'agents_paused');
    await json('/agents/api/pause',{paused:false});
    const blocked = autonomousPolicy();
    blocked.rules[0].do='blocked';
    assert.equal((await adopt(blocked)).status,200);
    assert.equal(code(await tool(publish,first)),'policy_blocked');
    assert.equal((await adopt()).status,200);
    assert.deepEqual(await state(),prior);
    await runtime.db.exec("CREATE TRIGGER refuse_template BEFORE INSERT ON oc_admin_audit WHEN NEW.kind='command.service-template' AND NEW.workspace_after>NEW.workspace_before BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    try {
      const failed = await tool(publish,{...first,idempotency_key:randomUUID()});
      assert.ok(failed.result?.isError||failed.body.error);
      assert.deepEqual(await state(),prior);
    } finally { await runtime.db.exec('DROP TRIGGER refuse_template'); }

    const made = await tool(publish,first);
    const v1 = content(made);
    assert.deepEqual(made.decision.classes.map(row=>row.class),['standard']);
    assert.equal(v1.baseVersion,1);
    assert.deepEqual(v1.template,{...definition,by:agentId,sponsor:owner.id,delegation:chosen.id,version:1,at:v1.template.at});
    const link = made.result.content.find(row=>row.type==='resource_link');
    assert.equal(link.uri,'oncall://templates/'+service);
    assert.deepEqual((await runtime.completeResource(link.uri)).value,v1);
    assert.deepEqual(svc(await state()).incidentTemplates,[v1.template]);
    assert.equal(publications(await state())[0].metadata.agent.sponsor,owner.id);
    const commits = () => runtime.db.prepare("SELECT COUNT(*) AS n FROM oc_admin_audit WHERE kind='command.service-template' AND workspace_after>workspace_before").first('n');
    assert.equal(await commits(),1);
    assert.deepEqual((await state()).apiOutbox,prior.apiOutbox);
    assert.deepEqual((await state()).incidents,prior.incidents);
    await runtime.restart();
    assert.deepEqual(content(await tool(publish,first)),v1);
    assert.equal(code(await tool(publish,{...first,reason:'Changed retry'})),'idempotency_conflict');
    assert.equal(code(await tool(publish,args(empty,{delegation:chosen.id}))),'revision_conflict');
    assert.equal(await commits(),1);

    const declare = {service,title:'Synthetic dependency',summary:'Synthetic observation',severity:'warning',incidentType:'Dependency'};
    const invalid = await tool('oncall.incidents.declare',{...declare,incidentType:'Unknown',idempotency_key:randomUUID()});
    assert.equal(code(invalid),'native_request_invalid');
    const incident = content(await tool('oncall.incidents.declare',{...declare,idempotency_key:randomUUID()}));
    assert.deepEqual(incident.template,{...v1.template,service,incidentType:declare.incidentType,
      checklist:definition.checklist.map(item=>({...item,done:false,history:[]}))});
    const acknowledged = await command({type:'transition',incident:incident.id,revision:incident.revision,state:'acknowledged',summary:'Taking command'});
    const progress = {change:'template-check',incident:incident.id,revision:acknowledged.revision,item:'impact',done:true,idempotency_key:randomUUID()};
    assert.equal(code(await tool('oncall.incidents.update',progress)),'native_authority_required');
    await delegate(null);
    const assigned = await command({type:'checklist-delegate',incident:incident.id,revision:acknowledged.revision,agent:agentId});
    const done = content(await tool('oncall.incidents.update',{...progress,revision:assigned.revision}));
    assert.equal(done.template.checklist[0].done,true);
    assert.equal(code(await tool(publish,args(v1,{delegation:assigned.checklistDelegation}))),'native_authority_required');
    await command({type:'checklist-standing',service,agent:agentId,workspaceRevision:(await state()).revision});
    assert.equal(code(await tool(publish,args(v1))),'native_authority_required');
    await delegate(agentId);
    const held = heldPolicy();
    held.rules = held.rules.filter(row=>row.class==='*');
    const beforeHold = await current();
    assert.equal((await adopt(held)).status,200);
    const approveWithdrawn = await hold(args(beforeHold));
    await delegate(null);
    const renewed = await delegate(agentId);
    const refused = await approveWithdrawn();
    assert.equal(refused.state,'refused');
    assert.equal(refused.code,'revision_conflict');
    assert.equal(await commits(),1);
    const revision = args({...v1,delegation:renewed.id},{reason:'New checklist',checklist:[{id:'region',text:'Check affected regions'}]});
    const approve = await hold(revision);
    assert.equal(await commits(),1);
    assert.equal((await approve()).state,'executed');
    const v2 = content(await tool(publish,revision));
    assert.equal(v2.baseVersion,2);
    assert.deepEqual(v2.template.checklist,revision.checklist);
    const [approver] = publications(await state()).at(-1).metadata.agent.approvers;
    assert.equal(approver.id,owner.id);
    const stale = await hold(args(v2));
    const v3 = await command({type:'service-template',service,baseVersion:2,...definition,reason:'Manual revision'});
    assert.equal(v3.by,owner.id);
    assert.equal((await stale()).code,'revision_conflict');
    assert.equal((await adopt()).status,200);
    const concurrent = await Promise.all([1,2].map(n=>tool(publish,args({...v2,baseVersion:3},{reason:'Competing '+n}))));
    assert.equal(concurrent.filter(row=>!row.result?.isError&&row.result?.structuredContent).length,1);
    assert.ok(concurrent.some(row=>code(row)==='revision_conflict'));
    assert.equal(await commits(),4);
    const latest = await current();
    assert.equal(latest.baseVersion,4);
    const later = await command({type:'declare',...declare,title:'Later declaration'});
    assert.equal(later.template.version,4);
    const earlier = content(await tool('oncall.incidents.read',{id:incident.id})).data[0];
    assert.deepEqual(earlier,{...done,erasureConfirmation:'erase '+done.id});
    assert.deepEqual((await state()).incidents.find(row=>row.id===incident.id),done);
    assert.deepEqual(await json('/api/paging/state'),{...paging,workspaceRevision:(await state()).revision});
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS administrator grant, native and MCP publication, frozen declarations, policy, approvals, concurrent edits, replay and atomic audit');
  } finally { await runtime.close(); }
}

export async function templateRestore() {
  const runtime = await agentRuntime();
  try {
    const {tool,context} = runtime;
    const {json,command,state,delegate} = native(runtime);
    const {agentId} = context;
    assert.equal((await runtime.adopt()).status,200);
    const current = async () => content(await tool(read,{service}));
    await current();
    const decision = await delegate(agentId);
    const first = content(await tool(publish,args(await current())));
    const incident = await command({type:'declare',service,title:'Before restore',severity:'info',summary:'Synthetic example'});
    await delegate(null);
    const renewed = await delegate(agentId);
    const next = content(await tool(publish,args(await current(),{reason:'Updated response'})));
    const archive = await json('/api/archive');
    const frozen = a => a.incidents.find(row=>row.id===incident.id);
    for (const corrupt of [
      a => {svc(a).templateDelegation=decision.id;},
      a => {svc(a).incidentTemplates[1].delegation=decision.id;},
      a => {svc(a).incidentTemplates[1].by=first.template.sponsor;},
      a => {frozen(a).template.sponsor='other';},
      a => {frozen(a).template.delegation=renewed.id;},
      a => {frozen(a).template.checklist[0].text='changed';},
      a => {a.audit.find(row=>row.id===decision.id).checklistService=other;},
      a => {a.audit.find(row=>row.id===renewed.id).checklistAgent='another';},
      a => {delete publications(a)[0].metadata;},
      a => {publications(a)[0].metadata.agent.label='Forged attribution';},
      a => {a.audit=a.audit.filter(row=>row.id!==decision.id);},
    ]) {
      const bad = structuredClone(archive);
      corrupt(bad);
      await json('/api/restore',{mode:'replace',archive:bad},400);
    }
    assert.deepEqual(await json('/api/archive'),archive);
    await json('/api/restore',{mode:'replace',archive});
    await runtime.restart();
    const restored = await state();
    assert.deepEqual(restored.audit,archive.audit);
    assert.deepEqual(frozen(restored),incident);
    assert.deepEqual(svc(restored).incidentTemplates,[first.template,next.template]);
    assert.equal(svc(restored).templateDelegation,undefined);
    assert.equal((await current()).delegation,null);
    assert.equal(code(await tool(publish,args(next))),'native_authority_required');
    await delegate(agentId);
    const fresh = args(await current());
    assert.notEqual(fresh.delegation,renewed.id);
    assert.equal(code(await tool(publish,args(next))),'native_authority_required');
    const {signer, origin, business, person, now} = context;
    const iat = seconds(now);
    const settings = await signJws(signer.privateKey,signer.kid,'rer-business-settings+jwt',{
      v:1,iss:signer.issuer,aud:origin,sub:signer.installationId,business,email:person.email,owner_id:person.sub,
      jti:randomUUID(),iat,exp:iat+300,rev:2,values:{},logo:null,team:null,detached:true});
    await json('/api/rer/business-settings',{settings});
    assert.equal((await tool(publish,fresh)).status,401);
    assert.deepEqual(svc(await state()).incidentTemplates,[first.template,next.template]);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS rejected archive tampering, retained attribution, inactive restore, reauthorization and Business Stop');
  } finally { await runtime.close(); }
}

export async function scopedTemplateClients() {
  const runtime = await agentRuntime();
  try {
    const {tool} = runtime;
    const {json,command,state,choice,delegate} = native(runtime);
    assert.equal((await runtime.adopt()).status,200);
    const client = async (name,services,permissions) => {
      const key = randomBytes(32).toString('hex');
      const row = await json('/api/automation/clients',{name,services,permissions,key},201);
      return {key,row,agent:'oncall-client:'+row.id};
    };
    const permissions = ['templates:read','templates:write'];
    const publisher = await client('Template writer',[service],permissions);
    const incidentOnly = await client('Coordination editor',[service],['services:write','incidents:write','templates:read']);
    const foreign = await client('Other template writer',[other],permissions);
    await delegate(incidentOnly.agent,403);
    await delegate(foreign.agent,403);
    const admin = await runtime.memberSession('Second administrator','admin');
    assert.equal((await admin.http('/api/command',await choice(publisher.agent))).status,403);
    const grant = await delegate(publisher.agent);
    const call = (name,input,key=publisher.key) => tool(name,input,{},key);
    const empty = content(await call(read,{service}));
    assert.equal(empty.delegation,grant.id);
    assert.equal(content(await call(read,{service},incidentOnly.key)).delegation,null);
    assert.equal(code(await call(publish,args(empty),incidentOnly.key)),'insufficient_scope');
    assert.equal(code(await call(read,{service:other})),'not_found');
    assert.equal(code(await call(publish,args(empty,{service:other}))),'not_found');
    assert.equal(code(await call(publish,args(empty),foreign.key)),'not_found');
    const first = content(await call(publish,args(empty)));
    assert.equal(first.template.by,publisher.row.id);
    assert.equal(first.template.sponsor,publisher.row.owner);
    assert.equal(publications(await state())[0].metadata.agent.clientRevision,1);
    const incident = await command({type:'declare',service,title:'Local template',severity:'warning',summary:'Synthetic only'});
    await json('/api/automation/clients/'+publisher.row.id+'/revoke',{revision:publisher.row.revision});
    assert.equal((await call(publish,args(first))).status,401);
    assert.equal(svc(await state()).templateDelegation,undefined);
    await delegate(publisher.agent,403);
    const narrowed = await json('/api/archive');
    const former = narrowed.apiClients.find(row=>row.id===publisher.row.id);
    former.permissions = ['templates:read'];
    former.services = [other];
    await json('/api/restore',{mode:'replace',archive:narrowed});
    assert.deepEqual(svc(await state()).incidentTemplates,svc(narrowed).incidentTemplates);
    assert.equal(svc(await state()).templateDelegation,undefined);
    assert.equal((await call(publish,args(first))).status,401);
    await json('/api/erasure/client/'+publisher.row.id,{confirmation:'erase '+publisher.row.id,workspaceRevision:(await state()).revision});
    const erased = await json('/api/archive');
    assert.ok(!JSON.stringify(erased).includes(publisher.row.id));
    const by = svc(erased).incidentTemplates[0].by;
    assert.match(by,/^erased-/);
    assert.equal(erased.incidents.find(row=>row.id===incident.id).template.by,by);
    const next = await client('New template publisher',[service],permissions);
    const renewed = await delegate(next.agent);
    const checkpoint = await json('/api/recovery/checkpoint');
    assert.equal(svc(checkpoint.coordination).templateDelegation,renewed.id);
    await json('/api/recovery/restore',{mode:'replace',checkpoint});
    const restored = await json('/api/archive');
    assert.equal(svc(restored).templateDelegation,undefined);
    assert.deepEqual(svc(restored).incidentTemplates,svc(erased).incidentTemplates);
    assert.deepEqual(restored.audit,checkpoint.coordination.audit);
    assert.equal((await call(read,{service},next.key)).status,401);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS least-privilege client publication, sponsor and service checks, revocation, erasure and inactive checkpoint');
  } finally { await runtime.close(); }
}

export async function templateSponsor() {
  const runtime = await agentRuntime();
  try {
    const {tool} = runtime;
    const {json,command,state,choice,delegate} = native(runtime);
    const sponsor = await runtime.memberSession('Synthetic template sponsor','admin');
    const id = sponsor.member.id, businessId = randomUUID(), email = 'publisher@example.invalid';
    await runtime.settings([{id:businessId,email,name:sponsor.member.name,role:'admin',invite:1}],3);
    const link = await runtime.http('/api/rer/people-link',{businessId,memberId:id,revision:3});
    assert.equal(link.status,303);
    assert.equal((await runtime.adopt()).status,200);
    const agent = 'publisher-'+randomUUID();
    const identity = {sub:businessId,email,act:{sub:agent,name:'Synthetic publishing agent',specialist:'oncall-responder'},
      scope:'templates:read templates:write',consent:randomUUID()};
    const current = async () => content(await tool(read,{service},identity));
    assert.equal((await current()).delegation,null);
    await delegate(agent,403);
    assert.equal((await sponsor.http('/api/command',await choice(agent))).status,200);
    const saved = content(await tool(publish,args(await current()),identity));
    assert.equal(saved.template.sponsor,id);
    assert.equal(saved.template.by,agent);
    const input = args(saved);
    await command({type:'member',id,role:'responder',active:true});
    assert.equal(svc(await state()).templateDelegation,undefined);
    assert.equal(code(await tool(publish,input,identity)),'native_authority_required');
    assert.equal((await sponsor.http('/api/command',await choice(agent))).status,403);
    await command({type:'member',id,role:'admin',active:true});
    assert.equal(code(await tool(publish,input,identity)),'native_authority_required');
    assert.equal((await sponsor.http('/api/command',await choice(agent))).status,200);
    const latest = args(await current());
    assert.equal((await runtime.adopt(autonomousPolicy(),{revoked:{agents:[],consents:[identity.consent]}})).status,200);
    assert.equal((await tool(publish,latest,identity)).status,401);
    assert.deepEqual(svc(await json('/api/archive')).incidentTemplates,[saved.template]);
    assert.deepEqual(await runtime.outboundRequests(),[]);
    console.log('PASS distinct Business sponsor, administrator demotion, no silent reactivation and revoked consent');
  } finally { await runtime.close(); }
}

export async function templateJourneys() {
  await templatePublishing();
  await templateRestore();
  await scopedTemplateClients();
  await templateSponsor();
}
if (import.meta.main) await templateJourneys();
