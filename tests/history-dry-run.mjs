import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium, expect} from '@playwright/test';
import {agentRuntime, agentReadSnapshot, assertAgentReadUnchanged} from './agent-door-runtime.mjs';
import {ownerDoor} from './worker.mjs';

const at = minutes => new Date(Date.parse('2026-02-01T11:20:00Z') + minutes * 60_000).toISOString();
const period = {from: at(0), to: at(60)};
const service = 'catalogue', other = 'indexer';
const first = {at: at(0), service, key: 'lag', title: 'Index behind', urgency: 'high', escalations: 0};
const fresh = {...first, at: at(20), title: 'New ticket', pages: 2};

// The file can name a second responder. The supplied re-ask time alone cannot.
async function importLog(w, mira, alex) {
  const page = (kind, rows) => [{[kind]: rows, offset: 0, limit: 100, total: rows.length, more: false}];
  const ref = (type, id, summary) => ({type: type + '_reference', id, summary});
  const source = ref('service', 'PSERVICE', service), primary = ref('user', 'PONE', mira.name), backup = ref('user', 'PTWO', alex.name);
  const ticket = (id, event, status) => ({id, type: 'incident', title: event.title, summary: event.title, service: source,
    created_at: event.at, status, urgency: event.urgency, incident_key: event.key});
  const entry = (id, type, minutes, agent, user) => ({id: id + type + minutes, type: type + '_log_entry',
    created_at: at(minutes), agent, user, incident: ref('incident', id, id)});
  const door = ownerDoor({request: w.nativeRequest}, w.cookie);
  const file = await door.preview('pagerduty', JSON.stringify({
    services: page('services', [{...source, type: 'service', name: service, status: 'active', teams: []}]),
    incidents: page('incidents', [ticket('ONE', first, 'acknowledged'), ticket('TWO', fresh, 'triggered'),
      ticket('EARLIER', {...first, at: at(-60)}, 'triggered')]),
    log_entries: page('log_entries', [
      entry('ONE', 'trigger', 0, source), entry('ONE', 'notify', 0, source, primary), entry('ONE', 'acknowledge', 2, primary),
      entry('ONE', 'unacknowledge', 6, source), entry('ONE', 'notify', 6, source, backup), entry('ONE', 'acknowledge', 8, backup),
      entry('TWO', 'trigger', 20, source), entry('TWO', 'notify', 20, source, primary), entry('TWO', 'notify', 25, source, backup),
      entry('EARLIER', 'trigger', -60, source), entry('EARLIER', 'notify', -60, source, primary), entry('EARLIER', 'acknowledge', -58, primary),
      entry('EARLIER', 'unacknowledge', -54, source), entry('EARLIER', 'notify', -54, source, backup),
    ]),
  }));
  assert.equal(file.status, 200);
  assert.equal((await door.apply('pagerduty', file.value)).status, 200);
}

async function ownerPage(w, report, lateReport) {
  const browser = await chromium.launch({executablePath: process.env.ONCALL_CHROMIUM_PATH ?? process.env.CHROMIUM_EXECUTABLE_PATH});
  try {
    const context = await browser.newContext({baseURL: w.origin, viewport: {width: 1440, height: 900}});
    await context.addCookies(w.cookie.split('; ').map(pair => {
      const at = pair.indexOf('=');
      return {name: pair.slice(0, at), value: pair.slice(at + 1), url: w.origin, httpOnly: true, sameSite: 'Lax'};
    }));
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === w.origin) return route.continue();
      errors.push('unexpected outbound request');
      return route.abort();
    });
    for (const run of [lateReport, report]) {
      await page.goto('/settings/move-in');
      await page.locator(`a[href="${new URL(run.url).pathname}"]`).click();
      await expect(page.getByRole('heading', {name: run.headline})).toBeVisible();
      for (const row of run.all) {
        const item = page.locator(new URL(row.url).hash);
        await expect(item).toHaveAttribute('data-better', row.better ?? 'none');
        for (const text of [row.title, row.old, row.new, row.note].filter(Boolean)) await expect(item).toContainText(text);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.setViewportSize({width: 390, height: 844});
    const repeat = report.all[1];
    await page.goto(repeat.url);
    await page.reload();
    await expect(page.locator(':target')).toContainText(repeat.title);
    await expect(page.locator(':target')).toBeInViewport();
    await page.locator('.dry-run select').selectOption('old');
    assert.deepEqual(await page.locator('.dry-run-cases > li').evaluateAll(items => items.map(item => item.id)), ['case-1', 'case-2']);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  } finally {await browser.close();}
}

const w = await agentRuntime();
try {
  const api = async (path, input) => {
    const response = await w.http(path, input);
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const {members} = await api('/api/state'), alex = (await api('/api/workspace')).member;
  const mira = members.find(m => m.role === 'responder'), jordan = members.find(m => m.role === 'admin' && m.id !== alex.id);
  for (const [index, member] of [mira, alex].entries()) {
    await api('/api/members/' + member.id + '/notification-rules', {revision: 0,
      contacts: [{id: 'work', type: 'email', label: 'Work', address: 'reader' + index + '@example.invalid', countryCode: null}],
      rules: [{id: 'now', contact: 'work', urgency: 'high', delayMinutes: 0}]});
  }
  const rota = member => ({anchorLocal: '2026-01-01T00:00', periodDays: 7, members: [member.id], ambiguity: 'earlier'});
  for (const id of [service, other]) {
    await api('/api/command', {type: 'service', id, name: id, environment: 'test', owner: alex.id, runbook: ['Check the index'], pager: ''});
    await api('/api/paging/schedules', {id, service: id, name: id + ' rota', revision: 0, timezone: 'UTC',
      validFrom: '2026-01-01T00:00:00.000Z', validUntil: null, primary: rota(mira), backup: rota(alex), overrides: []});
    await api('/api/paging/policies', {service: id, scheduleId: id, revision: 0, secondStep: 'backup',
      primaryWaitSeconds: 300, backupWaitSeconds: 180, retrySeconds: 10, maxAttempts: 1});
  }
  assert.equal((await w.adopt()).status, 200);
  await importLog(w, mira, alex);
  const call = async (tool, args) => {
    const {result} = await w.tool('oncall.' + tool, args);
    assert.equal(result?.isError, false, tool);
    return result.structuredContent;
  };
  const read = async (events, range = period) => {
    const answer = await call('analytics.read', {...range, events, view: 'dry_run', compare: 'without_acknowledgements'});
    assert.equal(answer.paging, 'OFF');
    assert.equal(answer.data.comparison.projection, 'rules_only');
    assert.deepEqual(answer.data.comparison.configured_pages, {replay: 0, alternative: 0, delta: 0});
    return answer.data;
  };
  const ask = (minutes, person) => ({at: at(minutes), to: person?.name});
  const original = {...first, pages: 2, asked: [ask(0, mira)], acknowledged_at: at(2), acknowledged_by: mira.name, asked_again_at: at(6)};
  const repeat = {...fresh, asked: [ask(20, mira), ask(25, alex)]};
  const events = [original, repeat], args = {...period, events, idempotency_key: randomUUID()};
  const late = {...first, pages: 2, acknowledged_at: at(16), acknowledged_by: jordan.name};
  const asked = [ask(0, mira), ask(15, alex)];
  const answers = [late, {...late, key: 'named', title: 'Named', asked},
    {...late, key: 'unknown', title: 'Unknown recipient', asked: [ask(0, mira), ask(15)]},
    {...late, key: 'backup', title: 'Backup answers', asked, acknowledged_by: alex.name}];
  const before = await agentReadSnapshot(w);
  const saved = await call('history.dry_run', args);
  const savedLate = await call('history.dry_run', {...period, events: answers, idempotency_key: randomUUID()});
  assert.deepEqual(Object.fromEntries(savedLate.examples.map(row => [row.title, row.better])),
    {[late.title]: null, Named: 'same', 'Unknown recipient': null, 'Backup answers': 'new'});
  assert.deepEqual(saved.examples.map(row => [row.title, row.better]), [[first.title, 'old'], [fresh.title, 'old']]);
  assert.ok(!saved.examples[0].old.includes(alex.name));
  const path = '/api/move-in/dry-runs', id = run => new URL(run.url).pathname.split('/').at(-1);
  const report = await api(path + '/' + id(saved));
  assert.deepEqual(report.all.map(row => row.outcome), ['paged', 'joined']);
  assert.deepEqual(report.examples, saved.examples);
  assert.equal(report.all[1].url, saved.url + '#case-2');
  const after = await agentReadSnapshot(w);
  assert.deepEqual(after.application, before.application);
  for (const name of ['paging_control', 'oc_page_deliveries', 'oc_notification_receipts', 'oc_api_outbox']) {
    assert.ok(name in before.records);
    assert.deepEqual(after.records[name], before.records[name], name);
  }

  await w.restart();
  assert.deepEqual(await call('history.dry_run', args), saved);
  assert.deepEqual((await api(path)).map(run => run.id), [id(savedLate), id(saved)]);
  assert.deepEqual(await api(path + '/' + id(saved)), report);
  const lateReport = await api(path + '/' + id(savedLate));
  assert.deepEqual(lateReport.all.map(row => row.better), [null, 'same', null, 'new']);
  const beforeReads = await agentReadSnapshot(w);
  const unconfirmed = await read(undefined, {from: at(-60), to: at(0)});
  assert.equal(unconfirmed.examples[0].old, saved.examples[0].old, 'A recorded second request alone leaves the handoff unknown');
  assert.equal(unconfirmed.examples[0].better, 'old');
  for (const input of [events, undefined]) {
    const {examples, comparison, measures, headline} = await read(input);
    assert.deepEqual(examples.map(row => row.better), ['old', 'old']);
    assert.equal(examples[0].old.includes(alex.name), !input, 'Only the import identifies the later responder');
    assert.deepEqual(measures, saved.measures);
    assert.equal(headline, saved.headline);
    const [a, b] = comparison.examples;
    assert.deepEqual([a.old_pages, a.acknowledged_at, a.replay.first_page_at, a.replay.pages, a.alternative.first_escalated_page_at], [2, at(2), at(1), 1, at(5)]);
    assert.deepEqual([b.old_pages, b.acknowledged_at, b.replay.outcome, b.replay.pages, b.replay.first_page_at], [2, null, 'joined', 0, null]);
  }
  for (const [close, target, outcome, pages] of [['timeout', service, 'nobody', 0], ['person', service, 'paged', 2], ['monitor', service, 'paged', 2], [null, other, 'paged', 2]]) {
    const previous = close ? {...original, resolved_at: at(12), closed_by: close} : original;
    const {comparison} = await read([previous, {...repeat, service: target}]);
    const {replay} = comparison.examples.find(row => row.n === 2);
    assert.deepEqual([replay.outcome, replay.pages, replay.first_page_at], [outcome, pages, pages ? at(21) : null]);
  }
  const {asked_again_at, ...answered} = original;
  const {pages, ...noCount} = fresh;
  for (const [ticket, expected] of [[fresh, 'old'], [{...noCount, asked: repeat.asked}, 'old'], [noCount, null], [{...noCount, asked: []}, 'same']]) {
    const {examples} = await read([answered, ticket]);
    assert.equal(examples.find(row => row.title === ticket.title).better, expected, 'A past answer alone cannot establish continuing ownership');
  }
  const active = await read([original, {...noCount, at: at(1)}]);
  assert.equal(active.examples.find(row => row.title === fresh.title).better, 'new', 'The earlier plan was still asking');
  const duringBackup = await read([first, {...fresh, at: at(6), asked: [ask(6, mira), ask(21, alex)],
    acknowledged_at: at(22), acknowledged_by: alex.name}]);
  assert.equal(duringBackup.examples.find(row => row.title === fresh.title).better, 'old', 'The backup page preceded this ticket');
  const lateRun = await read(answers);
  assert.deepEqual(lateRun.examples, savedLate.examples.map(({url, ...example}) => example));
  for (const {replay} of lateRun.comparison.examples)
    assert.deepEqual([replay.first_page_at, replay.first_escalated_page_at, replay.pages], [at(1), at(5), 2]);
  const stale = {...late, pages: 3, asked: [ask(0, mira), ask(1, jordan), ask(45, alex)], acknowledged_at: at(46)};
  assert.equal((await read([stale])).examples[0].better, 'same', 'A later request to Alex cannot refresh a much older request to Jordan');
  assertAgentReadUnchanged(beforeReads, await agentReadSnapshot(w));
  await ownerPage(w, report, lateReport);
  assert.equal((await w.outboundRequests()).length, 0);
  console.log('PASS history replay, fresh ownership and named requests, saved owner links and MCP after restart, no senders or outbound requests');
} finally {await w.close();}
