import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {agentRuntime} from './agent-door-runtime.mjs';
import {heldPolicy} from '../src/modules/agent-door/conformance/crypto.mjs';

const code = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body.error?.data?.code;

/** Company call approval and the follow-up's own completion policy are independent. */
export async function actionCompletionPolicy() {
 const runtime = await agentRuntime();
 try {
  const {http, tool, context} = runtime;
  const json = async (path, input) => {
   const response = await http(path, input);
   assert.equal(response.status, 200, path);
   return response.json();
  };
  const command = input => json('/api/command', input);
  const write = (operation, args, scope='actions:write') =>
   tool('oncall.actions.'+operation, {idempotency_key:randomUUID(), ...args}, {scope});
  const owner = (await json('/api/workspace')).member;
  const responder = (await json('/api/state')).members.find(row => row.active && row.role==='responder');
  const incident = await command({type:'declare', service:'agent-foreign-service', title:'Synthetic completion policies',
   summary:'Retain coordination only', severity:'warning', alerts:[]});
  const current = async () => (await json('/api/state')).incidents.find(row => row.id===incident.id);
  const paging = await json('/api/paging/state');
  assert.equal(paging.paging, 'OFF');
  const fields = {incident:incident.id, owner:responder.id, due:'2027-04-12', priority:'P1', escalationRecipient:owner.id};
  assert.equal((await runtime.adopt()).status, 200);

  const first = await write('create', {...fields, revision:incident.revision, title:'Review the correction', completionPolicy:'human-review'});
  assert.equal(first.result.isError, false);
  const open = first.result.structuredContent;
  const review = open.actions[0];
  assert.equal(review.completionPolicy, 'human-review');
  // Extra arguments cannot override the policy or manufacture acceptance.
  const submission = {incident:incident.id, revision:open.revision, action:review.id, evidence:'https://evidence.example.invalid/review'};
  const overreach = await write('submit', {...submission, completionPolicy:'evidence', accept:true});
  assert.equal(overreach.result.isError, true);
  assert.deepEqual([...overreach.result._meta['com.runeditrun/error'].arguments].sort(), ['accept', 'completionPolicy']);
  const submitted = await write('submit', submission);
  assert.equal(submitted.result.isError, false);
  const pending = submitted.result.structuredContent;
  assert.deepEqual(pending.actions[0], {...review, evidence:'https://evidence.example.invalid/review',
   submission:{by:context.agentId, at:pending.timeline.at(-1).at, evidence:'https://evidence.example.invalid/review'}});
  assert.equal(pending.actions[0].done, false);
  assert.equal(pending.actions[0].accepted, undefined);
  const create = {...fields, revision:pending.revision, title:'Record the check', completionPolicy:'evidence'};
  assert.equal(code(await write('create', create, 'actions:read')), 'insufficient_scope');
  assert.equal(code(await write('create', {...create, completionPolicy:'unknown'})), 'invalid_arguments');
  assert.deepEqual(await current(), pending);
  const created = await write('create', create);
  assert.equal(created.result.isError, false);
  const parent = created.result.structuredContent;
  const action = parent.actions.at(-1);
  assert.deepEqual(action, {id:action.id, title:create.title, owner:fields.owner, due:fields.due, priority:'P1',
   escalationRecipient:owner.id, completionPolicy:'evidence', evidence:'', done:false});
  assert.equal(parent.timeline.at(-1).metadata.agent.agent.id, context.agentId);
  await runtime.restart();
  assert.deepEqual(await current(), parent);
  const target = {incident:incident.id, action:action.id, revision:parent.revision};
  const evidence = 'https://evidence.example.invalid/check';
  assert.equal(code(await write('submit', target)), 'invalid_arguments');
  assert.equal(code(await write('submit', {...target, evidence:'file:///invalid'})), 'native_request_invalid');
  assert.equal(code(await write('submit', {...target, evidence}, 'actions:read')), 'insufficient_scope');
  assert.equal(code(await write('submit', {...target, evidence, revision:pending.revision})), 'revision_conflict');
  await json('/agents/api/pause', {paused:true});
  assert.equal(code(await write('submit', {...target, evidence})), 'agents_paused');
  await json('/agents/api/pause', {paused:false});
  assert.deepEqual(await current(), parent);

  const args = {...target, evidence, idempotency_key:randomUUID()};
  const completed = await write('submit', args);
  assert.equal(completed.result.isError, false);
  assert.equal(completed.decision.disposition, 'autonomous');
  assert.deepEqual(completed.decision.classes.map(row => row.class), ['standard','sensitive']);
  const saved = completed.result.structuredContent;
  const entry = saved.timeline.at(-1);
  assert.equal(entry.kind, 'complete');
  assert.equal(entry.actionId, action.id);
  assert.equal(entry.actor, context.agentId);
  assert.equal(entry.metadata.agent.for.id, owner.id);
  assert.equal(entry.metadata.agent.agent.id, context.agentId);
  const attribution = {by:context.agentId, at:entry.at};
  assert.deepEqual(saved, {...parent, revision:parent.revision+1, timeline:[...parent.timeline, entry],
   actions:[pending.actions[0], {...action, done:true, evidence, submission:{...attribution,evidence}, accepted:attribution}]});
  await runtime.restart();
  assert.deepEqual(await current(), saved);
  assert.deepEqual((await write('submit', args)).result.structuredContent, saved);
  assert.equal(code(await tool('oncall.actions.read', {incident:incident.id}, {scope:'actions:write'})), 'insufficient_scope');
  const read = await tool('oncall.actions.read', {incident:incident.id}, {scope:'actions:read'});
  assert.deepEqual(read.result.structuredContent.data, {incident:incident.id, revision:saved.revision, actions:saved.actions});
  const list = await tool('oncall.actions.list', {}, {scope:'actions:read'});
  for (const row of saved.actions) {
   const {value} = await runtime.completeResource('oncall://actions/'+row.id, {overrides:{scope:'actions:read'}});
   assert.deepEqual(value, {...row, incident:incident.id, revision:saved.revision, service:incident.service});
   assert.deepEqual(list.result.structuredContent.data.find(item => item.id===row.id), value);
  }
  const material = await json('/api/reviews/'+incident.id+'/material');
  assert.deepEqual(material.followups, saved.actions);
  assert.equal(material.assertions.at(-1).classification, 'agent coordination record');
  assert.equal(material.accepted, null);
  const accept = {type:'accept-action', incident:incident.id, revision:saved.revision, action:review.id, reason:'Checked the retained correction'};
  assert.equal(code(await write('accept', accept)), 'tool_not_found');
  assert.equal((await runtime.agentHttp('/api/command', accept)).status, 401);
  assert.deepEqual(await current(), saved);
  console.log('PASS P1 completion: scoped MCP creation and submission, missing/invalid evidence, Stop, stale revision, restart, replay and reads. Human-review evidence stays pending and agents cannot accept it.');

  const accepted = await command(accept);
  assert.deepEqual(accepted.actions[0], {...pending.actions[0], done:true, accepted:{by:owner.id, at:accepted.timeline.at(-1).at}});
  assert.deepEqual(accepted.actions[1], saved.actions[1]);
  const extra = await command({type:'action', ...fields, revision:accepted.revision, title:'Check after approval', completionPolicy:'evidence'});
  assert.equal((await runtime.adopt(heldPolicy())).status, 200);
  const held = {...target, action:extra.actions.at(-1).id, revision:extra.revision, evidence};
  const request = await write('submit', held);
  assert.equal(request.result.resultType, 'input_required');
  const path = '/agents/api/approvals/'+request.result._meta['com.runeditrun/approval'].id;
  const {approval} = await json(path);
  assert.equal(approval.state, 'pending');
  assert.deepEqual(await current(), extra);
  assert.equal((await runtime.adopt(heldPolicy(), {revoked:{agents:[], consents:[context.consent]}})).status, 200);
  assert.equal((await write('submit', held)).status, 401);
  assert.equal((await write('submit', args)).status, 401);
  const closed = (await json(path)).approval;
  assert.deepEqual([closed.state, closed.code], ['refused', 'approval_authority_lost']);
  const late = await http(path+'/approve', {revision:approval.revision, summary_sha256:approval.summary_sha256});
  assert.equal((await late.json()).approval.state, 'refused', 'Approving a withdrawn call runs nothing');
  assert.deepEqual(await current(), extra);
  assert.deepEqual(await json('/api/paging/state'), {...paging, workspaceRevision:paging.workspaceRevision+6});
  assert.deepEqual(await runtime.outboundRequests(), []);
  console.log('PASS P1 authority: separate human acceptance, held submission, revoked consent blocks execution and replay, unchanged paging and zero outbound requests.');

  const archive = await json('/api/archive');
  const recorded = state => state.incidents.find(row => row.id===incident.id);
  assert.deepEqual(recorded(archive), extra);
  for (const corrupt of [
   row => { row.timeline.find(entry => entry.actionId===action.id).actionId = randomUUID(); },
   row => { delete row.actions[1].accepted; },
   row => { row.actions[1].submission.evidence = 'https://evidence.example.invalid/mismatch'; },
   row => { row.actions[1].accepted.by = owner.id; },
   row => { row.actions[0].accepted.by = context.agentId; },
   row => { row.actions[2].completionPolicy = 'other'; },
   row => { delete row.actions[2].completionPolicy; },
   row => { row.actions[2].evidence = evidence; },
  ]) {
   const bad = structuredClone(archive);
   corrupt(recorded(bad));
   assert.equal((await http('/api/restore', {mode:'replace', archive:bad})).status, 400);
   assert.deepEqual(await json('/api/archive'), archive);
  }
  const restored = await runtime.nativeRequest('/api/restore', {mode:'replace', archive}, runtime.cookie);
  assert.equal(restored.status, 200);
  await runtime.restart();
  // Restore replaces the workspace session and retains the owner's parent session.
  const cookies = runtime.cookie.split('; ').filter(pair => !pair.startsWith(restored.cookie.split('=')[0]+'='));
  const state = await runtime.nativeRequest('/api/state', undefined, [...cookies, restored.cookie].join('; '));
  assert.equal(state.status, 200);
  assert.deepEqual(recorded(state.value), extra);
  assert.deepEqual(await runtime.outboundRequests(), []);
  console.log('PASS P1 archive: invalid policy, evidence or attribution refused atomically. Open and completed evidence records and a human acceptance survive restore and restart.');
 } finally { await runtime.close(); }
}

if (import.meta.main) await actionCompletionPolicy();
