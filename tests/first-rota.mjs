import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { admit } from '../src/family/response-operations/domain.ts';
import { markOnCallStart, startOnCall } from '../src/family/response-operations/on-call-notifications/model.ts';
import { applyFirstRota } from '../src/first-run/rota.ts';
import { automationRuntime } from './worker.mjs';

const email = 'owner@example.com';
const content = {name: 'Juniper Signal', timeZone: 'Australia/Adelaide', people: [
  {name: 'Noor Bell', email: 'noor@example.com'}, {name: 'Lina Park', email}, {name: 'Eli Reed'},
  {name: 'Noor Bell', email: 'NOOR@example.com'},
]};
const claim = randomUUID();
async function bootstrap(w, displayName) {
  const response = await fetch(w.origin + '/auth/bootstrap', {method: 'POST', redirect: 'manual',
    headers: {origin: w.origin, 'content-type': 'application/json', 'CF-Connecting-IP': '127.0.0.1'},
    body: JSON.stringify({token: claim, displayName})});
  assert.equal(response.status, 303);
  return response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
}

const w = await automationRuntime(undefined, {bindings: () => ({OWNER_EMAIL: email, SETUP_TOKEN: claim})});
const apply = (values = content) => applyFirstRota({DB: w.db}, values);
const rows = async (table, columns = '*') => (await w.db.prepare(`SELECT ${columns} FROM ${table} ORDER BY rowid`).all()).results;
const tables = ['oc_members', 'oc_schedule_records', 'operator_members', 'oc_services', 'paging_schedules', 'paging_policies', 'oc_audit', 'workspace_control', 'paging_control'];
const snapshot = () => Promise.all(tables.map(table => rows(table)));
try {
  const empty = await snapshot();
  await apply();
  assert.deepEqual(await snapshot(), empty, 'no provisional owner or workspace before the native claim');
  const cookie = await bootstrap(w, 'Owner');
  const request = (path, data) => w.request(path, data, cookie);

  // A credential-free restore still requires its explicit owner mapping.
  const archived = {id: 'archived-owner', name: 'Archived Owner', active: true, role: 'admin'};
  await w.db.prepare('INSERT INTO oc_members VALUES(?,0,?)').bind(archived.id, JSON.stringify(archived)).run();
  const restored = await snapshot();
  await apply();
  assert.deepEqual(await snapshot(), restored);
  await w.db.prepare('DELETE FROM oc_members WHERE id=?').bind(archived.id).run();
  await w.db.prepare("CREATE TRIGGER fail_first_policy BEFORE INSERT ON paging_policies BEGIN SELECT RAISE(ABORT,'test rollback'); END").run();
  await assert.rejects(apply(), /test rollback/);
  assert.deepEqual(await snapshot(), empty);
  assert.equal((await rows('oa_operators', 'display_name'))[0].display_name, 'Owner');
  await w.db.prepare('DROP TRIGGER fail_first_policy').run();
  await Promise.all([apply(), apply()]);

  const coverage = await request('/api/on-call');
  assert.equal(coverage.status, 200);
  const [rota] = coverage.value.rotas;
  assert.equal(rota.zone, content.timeZone);
  assert.equal(rota.name, content.name + ' on-call');
  assert.equal(rota.now.primary.name, 'Lina Park');
  assert.equal(rota.now.backup.name, 'Noor Bell');
  assert.equal(rota.next.primary.name, 'Noor Bell');
  assert.equal(rota.next.backup.name, 'Eli Reed');
  const state = (await request('/api/state')).value;
  assert.equal(state.services[0].owner, rota.now.primary.id);
  assert.deepEqual(state.members.map(m => m.role), ['admin', 'responder', 'responder']);
  assert.equal(state.audit.filter(row => row.kind === 'first_run.applied' && row.actor === 'system:installer').length, 1);
  const [policy] = (await rows('paging_policies', 'data')).map(row => JSON.parse(row.data));
  assert.equal(policy.scheduleId, rota.id);
  assert.equal(policy.service, rota.service.id);
  assert.equal(policy.secondStep, 'backup');
  assert.equal((await rows('credentials', 'member')).length, 0);
  assert.equal((await rows('oa_operators', 'id')).length, 1);
  assert.deepEqual(await w.outboundRequests(), []);
  assert.equal((await w.request('/api/on-call')).status, 401);
  const lobby = await fetch(w.origin);
  assert.equal(lobby.status, 200);
  assert.doesNotMatch(await lobby.text(), /Lina Park|Noor Bell|Eli Reed|noor@example.com/);
  const archive = (await request('/api/paging/archive')).value;
  const preferences = (await rows('oc_schedule_records', 'data')).map(row => JSON.parse(row.data));
  assert.equal(preferences.length, 2, 'only people with known mailboxes get contact rules');
  state.scheduleRecords = preferences;
  const at = new Date();
  admit(state, {source: 'local-check', eventId: 'first', intent: 'trigger', key: 'first-alert', generation: '1',
    service: rota.service.id, environment: state.services[0].environment, title: 'Coverage check',
    severity: 'critical', observedAt: at.toISOString(), evidence: ''}, at.toISOString());
  const [alert] = state.alerts;
  markOnCallStart(state, alert);
  startOnCall(state, archive.policies, archive.schedules, at.getTime(), {email: false, text: false});
  const [firstPage] = alert.onCall.records;
  assert.equal(firstPage.member, rota.now.primary.id);
  assert.equal(firstPage.contact.address, email);
  assert.equal(firstPage.sender, 'none');
  assert.equal(firstPage.outcome, 'Notification recorded');
  const seeded = await snapshot();
  await apply();
  assert.deepEqual(await snapshot(), seeded);

  const renamed = await request('/api/command', {type: 'service', id: state.services[0].id, field: 'name', from: state.services[0].name, to: 'Owner-edited service'});
  assert.equal(renamed.status, 200);
  const edited = await snapshot();
  await apply({...content, timeZone: 'UTC', people: []});
  assert.deepEqual(await snapshot(), edited, 'changed answers preserve every owner edit');
  console.log('PASS first rota: native owner, current/next coverage, escalation, no delivery, rollback, concurrent and changed answers');
} finally {
  await w.close();
}

const solo = await automationRuntime(undefined, {bindings: () => ({OWNER_EMAIL: email, SETUP_TOKEN: claim})});
try {
  const cookie = await bootstrap(solo, 'Saved Owner Name');
  const session = await solo.request('/api/session', undefined, cookie);
  const member = session.value.member.id;
  const preferencesPath = '/api/members/' + member + '/notification-rules';
  const saved = {revision: 0, contacts: [], rules: []};
  assert.equal((await solo.request(preferencesPath, saved, cookie)).status, 200);
  const originalPreferences = (await solo.request(preferencesPath, undefined, cookie)).value;
  await applyFirstRota({DB: solo.db}, {timeZone: content.timeZone, people: []});
  const result = await solo.request('/api/on-call', undefined, cookie);
  assert.equal(result.status, 200);
  const [rota] = result.value.rotas;
  assert.equal(rota.service.name, 'Operations');
  assert.equal(rota.now.primary.name, 'Saved Owner Name');
  assert.equal(rota.now.backup, null);
  const policy = JSON.parse((await solo.db.prepare('SELECT data FROM paging_policies').first()).data);
  assert.equal(policy.secondStep, 'none');
  assert.deepEqual((await solo.request(preferencesPath, undefined, cookie)).value, originalPreferences);
  assert.deepEqual(await solo.outboundRequests(), []);
  console.log('PASS first rota: owner-only coverage retains the claimed name and has no backup escalation');
} finally {
  await solo.close();
}
