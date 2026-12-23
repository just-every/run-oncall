import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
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
  assert.ok(await w.db.prepare('SELECT 1 FROM oa_first_run WHERE singleton=1').first());
  return response.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
}

// These fixtures also exercise a legacy claim before its first rota was applied.
const reopenLegacyClaim = w => w.db.prepare('DELETE FROM oa_first_run WHERE singleton=1').run();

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
  await reopenLegacyClaim(w);
  const claimed = await snapshot();
  const request = (path, data) => w.request(path, data, cookie);

  // A credential-free restore still requires its explicit owner mapping.
  const archived = {id: 'archived-owner', name: 'Archived Owner', active: true, role: 'admin'};
  await w.db.prepare('INSERT INTO oc_members VALUES(?,1,?)').bind(archived.id, JSON.stringify(archived)).run();
  const restored = await snapshot();
  await apply();
  assert.deepEqual(await snapshot(), restored);
  await w.db.prepare('DELETE FROM oc_members WHERE id=?').bind(archived.id).run();
  await w.db.prepare("CREATE TRIGGER fail_first_policy BEFORE INSERT ON paging_policies BEGIN SELECT RAISE(ABORT,'test rollback'); END").run();
  await assert.rejects(apply(), /test rollback/);
  assert.deepEqual(await snapshot(), claimed);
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
  const preferences = (await rows('oc_schedule_records', 'data')).map(row => JSON.parse(row.data));
  assert.equal(preferences.length, 2, 'only people with known mailboxes get contact rules');
  const key = randomBytes(32).toString('hex');
  const source = await request('/api/intake/sources', {id: 'first-monitor', name: 'First monitor',
    provider: 'pagerduty', service: rota.service.id, key, revision: 0});
  assert.equal(source.status, 201);
  const intake = await w.request('/v2/enqueue', {routing_key: key, event_action: 'trigger', dedup_key: 'first-alert',
    payload: {summary: 'Coverage check', source: 'first-monitor', severity: 'critical'}});
  assert.equal(intake.status, 202);
  const [alert] = (await request('/api/state')).value.alerts;
  assert.equal(alert.owner, rota.now.primary.id);
  const [firstPage] = alert.onCall.records;
  assert.equal(firstPage.member, rota.now.primary.id);
  assert.equal(firstPage.contact.address, email);
  assert.equal(firstPage.sender, 'none');
  assert.match(firstPage.outcome, /^Not sent/, 'With no sender the record says that nobody was reached');
  assert.deepEqual(await w.outboundRequests(), []);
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

test('different responders may share a name and a mailbox identifies duplicates', async () => {
  const runtime = await automationRuntime(undefined, {bindings: () => ({OWNER_EMAIL: email, SETUP_TOKEN: claim})});
  try {
    const cookie = await bootstrap(runtime, 'Owner');
    await reopenLegacyClaim(runtime);
    await applyFirstRota({DB: runtime.db}, {...content, people: [
      {name: 'Alex Reed', email: 'other@example.com'},
      {name: 'Alex Reed', email},
      {name: 'Alex R.', email: 'OTHER@example.com'},
    ]});
    const {value: {rotas: [rota]}} = await runtime.request('/api/on-call', undefined, cookie);
    assert.equal(rota.now.primary.name, 'Alex Reed');
    assert.equal(rota.now.backup.name, 'Alex Reed');
    assert.notEqual(rota.now.primary.id, rota.now.backup.id);
    const {value: {members}} = await runtime.request('/api/state', undefined, cookie);
    assert.equal(members.length, 2);
    const {value: contacts} = await runtime.request('/api/members/' + rota.now.backup.id + '/notification-rules', undefined, cookie);
    assert.equal(contacts.contacts[0].address, 'other@example.com');
  } finally {
    await runtime.close();
  }
});

test('company roster accepts long names while preserving the saved owner identity', async () => {
  const runtime = await automationRuntime(undefined, {bindings: () => ({OWNER_EMAIL: email, SETUP_TOKEN: claim})});
  try {
    const ownerName = 'Owner ' + 'Long '.repeat(22).trim();
    const responderName = 'Responder ' + 'Long '.repeat(29).trim();
    const cookie = await bootstrap(runtime, ownerName);
    await applyFirstRota({DB: runtime.db}, {...content, people: [{name: responderName, email: 'responder@example.com'}]});
    const {value: {rotas: [rota]}} = await runtime.request('/api/on-call', undefined, cookie);
    assert.equal(rota.now.primary.name, ownerName.slice(0, 99) + '…');
    assert.equal(rota.now.backup.name, responderName.slice(0, 99) + '…');
    const owner = await runtime.db.prepare('SELECT display_name FROM oa_operators').first();
    assert.equal(owner.display_name, ownerName);
  } finally {
    await runtime.close();
  }
});

test('weekly handover retains coverage through the spring clock change', async t => {
  const start = '2026-03-01T07:30:15Z';
  const runtime = await automationRuntime(undefined, {bindings: () => ({OWNER_EMAIL: email, SETUP_TOKEN: claim})});
  try {
    const cookie = await bootstrap(runtime, 'Owner');
    await reopenLegacyClaim(runtime);
    t.mock.timers.enable({apis: ['Date'], now: Date.parse(start)});
    await applyFirstRota({DB: runtime.db}, {...content, timeZone: 'America/New_York'});
    t.mock.timers.reset();
    const read = async at => {
      const response = await runtime.request('/api/on-call?at=' + encodeURIComponent(at), undefined, cookie);
      assert.equal(response.status, 200, JSON.stringify(response.value));
      return response.value.rotas[0];
    };
    const initial = await read(start);
    assert.equal(initial.now.primary?.name, 'Lina Park', 'the owner has coverage at setup');
    assert.equal(initial.next.primary?.name, 'Noor Bell');
    const afterChange = await read('2026-03-08T16:00:00Z');
    assert.equal(afterChange.now.primary?.name, 'Noor Bell', 'coverage continues after the missing Sunday 02:30');
  } finally {
    t.mock.timers.reset();
    await runtime.close();
  }
});

test('first setup preserves a restored owner-only workspace with no rota', async () => {
  const runtime = await automationRuntime(undefined, {bindings: () => ({OWNER_EMAIL: email, SETUP_TOKEN: claim})});
  try {
    const cookie = await bootstrap(runtime, 'Owner');
    const archive = await runtime.request('/api/archive', undefined, cookie);
    assert.equal(archive.status, 200);
    const restored = await runtime.request('/api/restore', {mode: 'replace', archive: archive.value}, cookie);
    assert.equal(restored.status, 200, JSON.stringify(restored.value));
    const read = () => runtime.request('/api/on-call', undefined, cookie);
    const before = await read();
    assert.equal(before.status, 200);
    assert.deepEqual(before.value.rotas, []);
    await applyFirstRota({DB: runtime.db}, content);
    const after = await read();
    assert.equal(after.status, 200);
    assert.deepEqual(after.value.rotas, []);
    assert.equal((await runtime.db.prepare("SELECT display_name FROM oa_operators").first()).display_name, 'Owner');
  } finally {
    await runtime.close();
  }
});
