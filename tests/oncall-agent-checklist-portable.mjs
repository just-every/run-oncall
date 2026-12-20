import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {agentRuntime} from './agent-door-runtime.mjs';
import {automationRuntime} from './worker.mjs';
import {setup} from './oncall-agent-checklist.mjs';
import {createPortability,readArchive} from '../src/modules/portability/index.mjs';
import policy from '../scripts/installer/archive-policy.mjs';

const source = await agentRuntime();
let archive, saved, rule, publisher, published, declared, grouping, child;
try {
  const {command, current, record, json} = await setup(source);
  assert.equal((await source.adopt()).status,200);
  const update = i => source.tool('oncall.incidents.update',{incident:i.id,revision:i.revision,
    change:'template-check',item:'impact',done:true,idempotency_key:randomUUID()});
  assert.equal((await update(record)).result._meta['com.runeditrun/error'].code,'native_authority_required');
  rule = await command({type:'checklist-standing',service:record.service,agent:source.context.agentId,
    workspaceRevision:(await json('/api/state')).revision});
  saved = (await update(await current())).result.structuredContent;
  assert.equal(saved.checklistDelegation,rule.id);
  // A service with publication authority alone must also be held on import.
  const service = 'agent-service';
  publisher = await command({type:'template-delegate',service,agent:source.context.agentId,
    workspaceRevision:(await json('/api/state')).revision});
  const {baseVersion,delegation} = (await source.tool('oncall.templates.read',{service})).result.structuredContent;
  published = (await source.tool('oncall.templates.publish',{service,baseVersion,delegation,idempotency_key:randomUUID(),
    severityWording:saved.template.severityWording,impactPrompt:'Record synthetic impact',incidentTypes:[],
    checklist:[{id:'region',text:'Identify the region'}],reason:'Prepare future incidents'})).result.structuredContent.template;
  declared = await command({type:'declare',service,title:'Portable declaration',summary:'Synthetic',severity:'info'});
  assert.equal(declared.template.delegation,publisher.id);
  // This service has no other delegation that could cause it to be rewritten.
  const isolated = 'warehouse';
  const owner = (await json('/api/workspace')).member.id;
  await command({type:'service',id:isolated,name:'Warehouse',environment:'production',owner,runbook:[],pager:''});
  grouping = await command({type:'grouping-delegate',service:isolated,agent:source.context.agentId,wholeMerge:true,
    workspaceRevision:(await json('/api/state')).revision});
  const key = randomUUID();
  await json('/api/sources',{id:'scanner',key,scopes:[isolated]});
  const response = await source.request(source.origin+'/api/ingress/scanner',{method:'POST',
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({source:'scanner',eventId:randomUUID(),key:'scanner',generation:'a',service:isolated,
      environment:'production',intent:'trigger',severity:'warning',title:'Scanner delays',observedAt:new Date().toISOString(),evidence:''})});
  assert.equal(response.status,201);
  const event = await response.json();
  const alert = (await json('/api/state')).alerts.find(row=>row.events.includes(event.id));
  const parent = await command({type:'declare',service:isolated,title:'Inventory',summary:'Delayed',severity:'warning',alerts:[alert.id]});
  const correction = await source.tool('oncall.incidents.split',{service:isolated,incident:parent.id,revision:parent.revision,
    delegation:grouping.id,alerts:[{id:alert.id,revision:alert.revision??1}],title:'Scanning',summary:'Scanners offline',
    reason:'Separate hardware fault',idempotency_key:randomUUID()});
  assert.equal(correction.result.isError,false);
  child = (await json('/api/state')).incidents.find(row=>row.id===correction.result.structuredContent.target.id);
  assert.equal(child.splitFrom.incident,parent.id);
  const {exports} = await createPortability({db:source.db,policy});
  const id = await exports.create();
  let status = await exports.status(id);
  while (status.phase==='building') status = await exports.advance(id,{expectedPart:status.completed,maxParts:16});
  assert.equal(status.phase,'complete');
  archive = await Array.fromAsync(readArchive(await exports.download(id)));
  assert.deepEqual(await source.outboundRequests(),[]);
} finally { await source.close(); }

const destination = await automationRuntime();
try {
  const {imports} = await createPortability({db:destination.db,policy});
  const id = await imports.create(archive[0]);
  for (const part of archive.slice(1,-1)) await imports.uploadPart(id,part.index,part);
  const {archiveHash,contentHash} = archive.at(-1);
  assert.equal((await imports.finalize(id,{archiveHash,contentHash})).phase,'complete');
  await destination.restart();
  const row = async (table,id) => JSON.parse((await destination.db.prepare('SELECT data FROM '+table+' WHERE id=?').bind(id).first()).data);
  assert.deepEqual(await row('oc_audit',rule.id),rule);
  const {checklistDelegation,...inactive} = saved;
  assert.equal(checklistDelegation,rule.id);
  assert.deepEqual(await row('oc_incidents',saved.id),inactive);
  assert.equal((await row('oc_services',saved.service)).checklistStanding,undefined);
  assert.deepEqual(await row('oc_audit',publisher.id),publisher);
  const service = await row('oc_services',declared.service);
  assert.equal(service.templateDelegation,undefined);
  assert.deepEqual(service.incidentTemplates,[published]);
  assert.deepEqual(await row('oc_incidents',declared.id),declared);
  assert.deepEqual(await row('oc_incidents',child.id),child);
  assert.deepEqual(await row('oc_audit',grouping.id),grouping);
  assert.equal((await row('oc_services',child.service)).groupingDelegation,undefined);
  assert.deepEqual(await destination.outboundRequests(),[]);
  console.log('PASS portable export to empty installation, audit and edits retained, checklist, grouping and publication grants inactive after restart');
} finally { await destination.close(); }
