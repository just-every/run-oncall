import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {localWorker} from './worker.mjs';

// A later critical trigger in an open generation raises a warning to high urgency.
// High-urgency rules then run once from that trigger, through intake, Cron and a restart.
const origin = 'https://paging.example.test';
const mailUrl = 'https://relay.example.test/api/managed-mail/send';
const key = randomBytes(32).toString('base64url');
const owner = 'raise-owner@example.test';
const sourceKey = 'synthetic-raise-' + randomBytes(24).toString('hex');

// The recorder stands in for the relay only and keeps the mail text, never its credential.
const fetchSource = `
let providerMode='normal',providerCalls=[],pkceChallenge='',pkceValid=true,revoked=false;
globalThis.fetch=async (input,init)=>{
 const request=new Request(input,init),call={valid:false};
 if(request.url===${JSON.stringify(new URL('reach',mailUrl).href)} && request.method==='POST' &&
    request.headers.get('Authorization')==='Bearer '+${JSON.stringify(key)})
   return Response.json({reachable:(await request.json()).to===${JSON.stringify(owner)}});
 providerCalls.push(call);
 if(request.url!==${JSON.stringify(mailUrl)}||request.method!=='POST'||request.headers.get('Authorization')!=='Bearer '+${JSON.stringify(key)})return new Response(null,{status:403});
 const body=await request.json();
 call.valid=body.to===${JSON.stringify(owner)}&&typeof body.text==='string';
 call.text=body.text;
 return Response.json({accepted:true,queued:true,messageId:'<oncall@relay.example.test>'},{status:202});
};`;

const w = await localWorker({
  AUTH_LOCAL: 'false', AUTH_ORIGIN: origin, OWNER_EMAIL: owner, MAIL_PROVIDER: 'rer', MAIL_RECIPIENTS: 'owner',
  MAIL_API_KEY: key, MAIL_FROM: 'Oncall <oncall@example.test>', MAIL_RELAY_URL: mailUrl,
}, {clock: true, requestOrigin: origin, fetchSource, outboundLedger: true});
try {
  let cookie, at = Date.now();
  const iso = ms => new Date(ms).toISOString();
  const request = (path, data, status = 200, headers = {}, as = cookie) => w.request(path, data, as, {origin, 'CF-Connecting-IP': '192.0.2.31', ...headers})
    .then(response => {
      assert.equal(response.status, status, path.split('?')[0] + ' ' + JSON.stringify(response.value).slice(0, 300));
      return response;
    });
  const read = async (path, data, status, as) => (await request(path, data, status, {}, as)).value;
  const clock = async time => {at = time; await w.time(at);};
  const cron = async () => assert.equal((await w.send('/cdn-cgi/local/scheduled', undefined, {}, 'GET')).status, 200);
  const tick = async time => {await clock(time); await cron();};
  // Each case reads only its own mail. A restart begins a fresh recorder.
  const mails = async () => (await read('/__provider_calls')).calls.map(call => (assert.ok(call.valid), call.text));
  const resetMail = () => read('/__provider_control', {mode: 'normal'});

  await clock(at);
  await request('/auth/bootstrap', {token: w.vars.SETUP_TOKEN, displayName: 'Raise owner'}, 303);
  await request('/auth/magic-link', {email: owner}, 202);
  const confirm = new URL((await mails())[0].split('\n').at(-1));
  cookie = (await request('/auth/confirm', {token: confirm.searchParams.get('token')}, 303)).cookie;
  const admin = (await read('/api/session')).member;
  await read('/api/command', {type: 'service', id: 'checkout', name: 'Checkout', environment: 'production', owner: admin.id, runbook: [], pager: ''});
  await read('/api/command', {type: 'policy', service: 'checkout', severity: '*', action: 'route', owner: admin.id, reason: 'Checkout signals go to the owner'});
  await read('/api/response/services/checkout', {baseVersion: 0, defaultMode: 'incident', recoveredNotice: 'silent', rules: [], reason: 'Coordinate checkout'}, 201);
  await read('/api/sources', {id: 'raise-monitor', key: sourceKey, scopes: ['checkout']});
  const pagerKey = randomBytes(32).toString('hex');
  await read('/api/intake/sources', {id: 'raise-pager', name: 'Checkout pager', provider: 'pagerduty', service: 'checkout', key: pagerKey, revision: 0}, 201);

  const inbox = {id: 'inbox', type: 'email', label: 'Work email', address: owner, countryCode: null};
  const rule = (id, urgency, delayMinutes = 0) => ({id, contact: inbox.id, delayMinutes, urgency});
  let rulesRevision = 0;
  const rules = async (...list) => {
    rulesRevision = (await read('/api/members/' + admin.id + '/notification-rules', {revision: rulesRevision, contacts: [inbox], rules: list})).revision;
  };
  const signal = (key, eventId, severity, intent = 'trigger', generation = key + '-generation') => ({source: 'raise-monitor', eventId, service: 'checkout',
    environment: 'production', key, generation, intent, severity, title: 'Checkout ' + key, observedAt: iso(at), evidence: ''});
  const ingest = async (input, status = 201) => (await request('/api/ingress/raise-monitor', input, status, {authorization: 'Bearer ' + sourceKey}, undefined)).value;
  const enqueue = (dedup, severity) => read('/v2/enqueue', {routing_key: pagerKey, event_action: 'trigger', dedup_key: dedup,
    payload: {summary: 'Checkout ' + dedup, source: 'checkout monitor', severity}}, 202);
  const alertFor = async (key, generation = key + '-generation') => {
    const alert = (await read('/api/state')).alerts.find(a => a.key === key && (a.source !== 'raise-monitor' || a.generation === generation));
    assert.ok(alert, key);
    return alert;
  };
  const runs = async alert => (await read('/api/on-call/notifications?alert=' + encodeURIComponent(alert.id))).runs;
  const runOf = async alert => {
    const found = await runs(alert);
    assert.equal(found.length, 1);
    return found[0];
  };
  // The due decisions after admission: pending records whose time has come, by rule urgency.
  const dueNow = run => run.records.filter(r => r.state === 'pending' && r.status === 'due').map(r => r.rule.urgency);
  const sentPages = run => run.pages.map(page => [page.channel, page.step, page.status]);
  const incidentFor = async alert => (await read('/api/state')).incidents.find(item => item.alerts.includes(alert.id));
  const triage = (alert, urgency) => read('/api/triage?status=open&q=' + encodeURIComponent(alert.key) + '&urgency=' + urgency);
  const acknowledge = async alert => {
    const incident = await incidentFor(alert);
    await read('/api/command', {type: 'transition', incident: incident.id, revision: incident.revision, state: 'acknowledged', summary: 'On it'});
  };

  // A fresh critical keeps exactly one high page due; a repeat and a duplicate add nothing.
  await rules(rule('low-now', 'low'), rule('high-now', 'high'));
  await resetMail();
  await clock(at + 60_000);
  const fresh = await ingest(signal('fresh', 'fresh-1', 'critical'));
  const freshAlert = await alertFor('fresh');
  let run = await runOf(freshAlert);
  assert.deepEqual([run.urgency, run.raise ?? null, run.startedAt, dueNow(run)], ['high', null, fresh.acceptedAt, ['high']]);
  await ingest(signal('fresh', 'fresh-2', 'critical'));
  assert.equal((await ingest(signal('fresh', 'fresh-1', 'critical'), 200)).duplicate, true);
  assert.deepEqual(await runOf(freshAlert), run, 'repeated and duplicate triggers keep one run');
  await cron();
  let sent = await mails();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes('Urgency: high') && sent[0].includes('/alerts/' + freshAlert.id));
  await tick(at + 120_000);
  assert.deepEqual([(await runOf(freshAlert)).state, (await mails()).length], ['completed', 1]);
  await acknowledge(freshAlert);

  // High-only responder, no earlier run: the critical starts the run, and its page survives a restart.
  await rules(rule('high-now', 'high'));
  await resetMail();
  await clock(at + 600_000);
  const quiet = await ingest(signal('high-only', 'high-only-1', 'warning'));
  const highOnly = await alertFor('high-only');
  assert.equal(highOnly.urgency, 'low');
  assert.deepEqual(await runs(highOnly), [], 'no low-urgency rule opens no run');
  await tick(at + 60_000);
  await clock(at + 240_000);
  const raising = await ingest(signal('high-only', 'high-only-2', 'critical'));
  run = await runOf(highOnly);
  assert.deepEqual([run.urgency, run.state, run.startedAt, run.raise, dueNow(run)],
    ['high', 'running', raising.acceptedAt, {event: raising.id, prior: null}, ['high']]);
  assert.equal(run.records[0].dueAt, raising.acceptedAt, 'the high rule delay counts from the raising trigger');
  assert.notEqual(run.startedAt, quiet.acceptedAt);
  const incident = (await read('/api/state')).incidents.find(item => item.alerts.includes(highOnly.id));
  assert.equal(incident.assignee, admin.id, 'the raise assigns the declared incident once');
  assert.equal(incident.timeline.filter(entry => entry.kind === 'on-call-assigned').length, 1);
  await ingest(signal('high-only', 'high-only-2', 'critical'), 200);
  await ingest(signal('high-only', 'high-only-3', 'critical'));
  assert.deepEqual(await runOf(highOnly), run, 'a duplicate or repeat of the raise changes nothing');
  assert.deepEqual(await mails(), []);
  await w.stop();
  await w.start();
  await clock(at);
  await cron();
  await cron();
  sent = await mails();
  assert.equal(sent.length, 1, 'one high page after restart');
  assert.ok(sent[0].includes('Urgency: high') && sent[0].includes('/alerts/' + highOnly.id));
  run = await runOf(highOnly);
  assert.deepEqual(sentPages(run), [['email', 1, 'sent']]);
  await tick(at + 600_000);
  assert.deepEqual([(await runOf(highOnly)).state, (await mails()).length], ['completed', 1]);
  await acknowledge(highOnly);

  // A completed low run stays as history; the raise adds one high page without repeating low.
  await rules(rule('low-now', 'low'), rule('high-now', 'high'));
  await resetMail();
  await clock(at + 600_000);
  const lowStart = at;
  await enqueue('prior-low', 'warning');
  const priorLow = (await read('/api/state')).alerts.find(a => a.key === 'prior-low');
  run = await runOf(priorLow);
  assert.deepEqual([run.urgency, dueNow(run)], ['low', ['low']]);
  await cron();
  assert.ok((await mails())[0].includes('Urgency: low'));
  await tick(lowStart + 60_000);
  const lowRun = await runOf(priorLow);
  assert.equal(lowRun.state, 'completed');
  await clock(lowStart + 300_000);
  await enqueue('prior-low', 'critical');
  run = await runOf(priorLow);
  assert.deepEqual([run.urgency, run.state, run.startedAt, dueNow(run)], ['high', 'running', iso(at), ['high']]);
  assert.deepEqual(run.raise.prior, {state: 'completed', policy: lowRun.policy, urgency: 'low', incident: lowRun.incident, assignee: lowRun.assignedOnCall.id, startedAt: lowRun.startedAt,
    secondStepAt: lowRun.secondStepAt, endsAt: lowRun.endsAt, step: lowRun.step, endedAt: lowRun.endedAt, outcome: lowRun.outcome});
  assert.deepEqual(run.records[0], {...lowRun.records[0], status: 'closed'}, 'the low record keeps its due and recorded times');
  await cron();
  await cron();
  sent = await mails();
  assert.deepEqual(sent.map(text => /Urgency: (\w+)/.exec(text)[1]), ['low', 'high']);
  run = await runOf(priorLow);
  assert.deepEqual(sentPages(run), [['email', 1, 'sent'], ['email', 1, 'sent']]);
  assert.equal(new Set(run.pages.map(page => page.id)).size, 2);
  await tick(at + 600_000);
  assert.equal((await mails()).length, 2);
  await acknowledge(priorLow);

  // A running low run stops its pending low record; only the high page follows.
  await rules(rule('low-now', 'low'), rule('low-later', 'low', 3), rule('high-now', 'high'));
  await resetMail();
  await clock(at + 600_000);
  const runningStart = at;
  await ingest(signal('running-low', 'running-low-1', 'warning'));
  const runningLow = await alertFor('running-low');
  const warning = await incidentFor(runningLow);
  assert.deepEqual((await triage(runningLow, 'low')).items.map(i => i.id), [warning.id]);
  const ranked = await read('/api/command', {type: 'set-priority', incident: warning.id, revision: warning.revision, priority: 'P3'});
  await cron();
  await clock(runningStart + 60_000);
  const critical = signal('running-low', 'running-low-2', 'critical');
  const receipt = await ingest(critical);
  const high = await triage(runningLow, 'high');
  assert.deepEqual(high.items.map(i => [i.id, i.urgency, i.priority, i.revision]), [[warning.id, 'high', 'P3', ranked.revision + 1]]);
  assert.equal((await triage(runningLow, 'low')).total, 0);
  const raisedIncident = await incidentFor(runningLow);
  assert.deepEqual([raisedIncident.severity, raisedIncident.assignee], ['warning', admin.id]);
  assert.deepEqual(raisedIncident.timeline.slice(0, -1), ranked.timeline);
  assert.equal(raisedIncident.timeline.at(-1).metadata.event, receipt.id);
  assert.equal((await ingest(critical, 200)).duplicate, true);
  await ingest(signal('running-low', 'running-low-3', 'info'));
  assert.deepEqual(await incidentFor(runningLow), raisedIncident, 'a retry and a lower observation leave the raise alone');
  run = await runOf(runningLow);
  assert.deepEqual([run.raise.prior.state, run.raise.prior.urgency, dueNow(run)], ['stopped', 'low', ['high']]);
  assert.deepEqual(run.records.filter(r => r.rule.urgency === 'low').map(r => [r.rule.id, r.state]), [['low-now', 'recorded'], ['low-later', 'stopped']]);
  await cron();
  await tick(runningStart + 180_000);
  await tick(runningStart + 600_000);
  assert.deepEqual((await mails()).map(text => /Urgency: (\w+)/.exec(text)[1]), ['low', 'high']);
  await acknowledge(runningLow);

  // A delayed high rule is due its delay after the raise, not after the first warning.
  await rules(rule('high-later', 'high', 2));
  await resetMail();
  await clock(at + 600_000);
  await ingest(signal('delayed', 'delayed-1', 'warning'));
  const delayed = await alertFor('delayed');
  const original = await incidentFor(delayed);
  const elevated = await read('/api/command', {type: 'set-urgency', incident: original.id, revision: original.revision, urgency: 'high'});
  await read('/api/command', {type: 'set-urgency', incident: original.id, revision: elevated.revision, urgency: 'low', reason: 'Planned load test'});
  await clock(at + 600_000);
  const late = await ingest(signal('delayed', 'delayed-2', 'critical'));
  assert.equal((await incidentFor(delayed)).urgency, 'low', 'explicit incident triage survives a paging raise');
  assert.deepEqual((await triage(delayed, 'low')).items.map(i => i.id), [original.id]);
  assert.equal((await alertFor('delayed')).urgency, 'high');
  run = await runOf(delayed);
  assert.deepEqual([run.records.length, run.records[0].dueAt, run.records[0].status], [1, iso(Date.parse(late.acceptedAt) + 120_000), 'waiting']);
  await tick(Date.parse(late.acceptedAt) + 119_999);
  assert.deepEqual(await mails(), []);
  await tick(Date.parse(late.acceptedAt) + 120_000);
  assert.equal((await mails()).length, 1);
  await acknowledge(delayed);

  // Stops before the raise: an acknowledged run is not revived, and its history stays.
  await rules(rule('low-now', 'low'), rule('high-now', 'high'));
  await resetMail();
  await clock(at + 600_000);
  await ingest(signal('answered', 'answered-1', 'warning'));
  const answered = await alertFor('answered');
  await cron();
  await acknowledge(answered);
  const stopped = await runOf(answered);
  assert.equal(stopped.status, 'answered');
  const answeredIncident = await incidentFor(answered);
  await clock(at + 60_000);
  await ingest(signal('answered', 'answered-2', 'critical'));
  await cron();
  assert.deepEqual(await incidentFor(answered), answeredIncident);
  assert.deepEqual(await runOf(answered), stopped, 'the answered low run stays as it was');
  assert.equal((await mails()).length, 1);

  // Recovery after the raise stops the pending high page; recovery before it leaves nothing to raise.
  await rules(rule('high-later', 'high', 2));
  await resetMail();
  await clock(at + 600_000);
  await ingest(signal('recover-after', 'recover-after-1', 'warning'));
  const recoverAfter = await alertFor('recover-after');
  await clock(at + 60_000);
  await ingest(signal('recover-after', 'recover-after-2', 'critical'));
  await clock(at + 60_000);
  await ingest(signal('recover-after', 'recover-after-3', 'warning', 'recover'));
  const awaitingResolution = await incidentFor(recoverAfter);
  assert.deepEqual([awaitingResolution.state, awaitingResolution.urgency], ['declared', 'high']);
  assert.ok(awaitingResolution.sourceRecovery);
  run = await runOf(recoverAfter);
  assert.deepEqual([run.state, run.outcome, run.records.map(r => r.state)], ['stopped', 'Stopped by source recovery', ['stopped']]);
  await tick(at + 600_000);
  await rules(rule('high-now', 'high'));
  await clock(at + 60_000);
  await ingest(signal('recover-before', 'recover-before-1', 'warning'));
  await ingest(signal('recover-before', 'recover-before-2', 'warning', 'recover'));
  await ingest(signal('recover-before', 'recover-before-3', 'critical'));
  assert.deepEqual(await runs(await alertFor('recover-before')), [], 'a recovered generation is never raised');
  await cron();
  assert.deepEqual(await mails(), []);
  // A new generation of the same key is a fresh critical with its own single high page.
  const next = await ingest(signal('recover-before', 'recover-before-4', 'critical', 'trigger', 'recover-before-next'));
  const nextAlert = await alertFor('recover-before', 'recover-before-next');
  run = await runOf(nextAlert);
  assert.deepEqual([run.raise, run.startedAt, dueNow(run)], [null, next.acceptedAt, ['high']]);
  const nextIncident = await incidentFor(nextAlert);
  await ingest(signal('recover-before', 'recover-before-5', 'warning', 'recover'), 409);
  assert.deepEqual(await incidentFor(nextAlert), nextIncident);
  assert.deepEqual(await runOf(nextAlert), run);
  await cron();
  assert.equal((await mails()).length, 1);

  // An unanswered merge or split before the raise: one high page follows, and every on-call assignment stays in its own incident.
  const incidentsOf = async alert => (await read('/api/state')).incidents.filter(item => item.alerts.includes(alert.id));
  const assignedIn = async alert => (await read('/api/state')).incidents
    .filter(item => item.timeline.some(entry => entry.id === 'on-call-assigned:on-call:' + alert.id)).map(item => item.id);
  const urgencies = async alert => (await mails()).filter(text => text.includes('/alerts/' + alert.id)).map(text => /Urgency: (\w+)/.exec(text)[1]);
  await rules(rule('low-now', 'low'), rule('high-now', 'high'));
  await resetMail();
  await clock(at + 600_000);
  await ingest(signal('merged', 'merged-1', 'warning'));
  await ingest(signal('merge-target', 'merge-target-1', 'warning'));
  const merged = await alertFor('merged');
  await cron();
  const [mergedSource] = await incidentsOf(merged), [mergeTarget] = await incidentsOf(await alertFor('merge-target'));
  await read('/api/command', {type: 'merge-incidents', incident: mergeTarget.id, revision: mergeTarget.revision,
    sources: [{id: mergedSource.id, revision: mergedSource.revision}], reason: 'Same checkout fault'});
  assert.deepEqual((await incidentsOf(merged)).map(item => item.id).sort(), [mergedSource.id, mergeTarget.id].sort());
  await clock(at + 60_000);
  await ingest(signal('merged', 'merged-2', 'critical'));
  run = await runOf(merged);
  assert.deepEqual([run.urgency, run.raise.prior.urgency, run.raise.prior.incident, run.incident, dueNow(run)], ['high', 'low', mergedSource.id, mergedSource.id, ['high']],
    'the raise keeps the merged source incident that still holds the alert');
  assert.deepEqual(await assignedIn(merged), [mergedSource.id]);
  await cron();
  assert.deepEqual(await urgencies(merged), ['low', 'high']);

  await resetMail();
  await clock(at + 60_000);
  await ingest(signal('split', 'split-1', 'warning'));
  const split = await alertFor('split');
  await cron();
  const [splitSource] = await incidentsOf(split);
  await read('/api/command', {type: 'split-incident', incident: splitSource.id, revision: splitSource.revision, alerts: [split.id],
    title: 'Checkout child', summary: 'Separate cause', reason: 'Independent cause'});
  const [splitChild] = await incidentsOf(split);
  assert.deepEqual([splitChild.splitFrom.incident, (await read('/api/state')).incidents.find(item => item.id === splitSource.id).alerts], [splitSource.id, []]);
  await clock(at + 60_000);
  await ingest(signal('split', 'split-2', 'critical'));
  run = await runOf(split);
  assert.deepEqual([run.urgency, run.raise.prior.incident, run.incident, dueNow(run)], ['high', splitSource.id, splitChild.id, ['high']],
    'the raise follows the alert into its split incident, never the one it left');
  assert.deepEqual(await assignedIn(split), [splitSource.id], 'the earlier assignment stays where it was written');
  await cron();
  assert.deepEqual(await urgencies(split), ['low', 'high']);
  await tick(at + 600_000);
  assert.deepEqual([await urgencies(split), (await mails()).length], [['low', 'high'], 2], 'no page repeats');

  // Maintenance interrupts an already assigned incident. Its urgency changes at admission, before the window ends.
  await resetMail();
  await ingest(signal('interrupted', 'interrupted-1', 'warning'));
  const interrupted = await alertFor('interrupted');
  const assigned = await incidentFor(interrupted);
  assert.deepEqual([assigned.urgency, assigned.assignee], ['low', admin.id]);
  await cron();
  await tick(at + 60_000);
  assert.deepEqual(await urgencies(interrupted), ['low']);
  const start = at + 60_000, end = start + 180_000;
  await read('/api/command', {type: 'policy', service: 'checkout', severity: 'critical', action: 'suppress', owner: admin.id,
    reason: 'Checkout maintenance', baseVersion: 0, suppressionWindow: {start: iso(start), end: iso(end)}});
  await resetMail();
  await clock(start);
  const during = signal('interrupted', 'interrupted-2', 'critical');
  const heldTrigger = await ingest(during);
  const suppressed = await alertFor('interrupted');
  assert.deepEqual([suppressed.suppressed, suppressed.urgency], [true, 'high']);
  const elevatedDuring = await incidentFor(interrupted);
  assert.deepEqual([elevatedDuring.urgency, elevatedDuring.revision, elevatedDuring.assignee], ['high', assigned.revision + 1, admin.id]);
  assert.deepEqual(elevatedDuring.timeline.slice(0, -1), assigned.timeline);
  const raise = elevatedDuring.timeline.at(-1);
  assert.deepEqual([raise.kind, raise.at, raise.actor, raise.metadata.event], ['urgency-raised', heldTrigger.acceptedAt, 'source:raise-monitor', heldTrigger.id]);
  assert.deepEqual((await triage(interrupted, 'high')).items.map(i => i.id), [assigned.id]);
  assert.equal((await ingest(during, 200)).duplicate, true);
  await clock(start + 60_000);
  await ingest(signal('interrupted', 'interrupted-3', 'critical'));
  await ingest(signal('first-held', 'first-held-1', 'critical'));
  const firstHeld = await alertFor('first-held');
  assert.equal(await incidentFor(firstHeld), undefined);
  await cron();
  await tick(end - 1);
  assert.deepEqual(await mails(), [], 'maintenance holds notifications');
  assert.equal((await alertFor('interrupted')).suppressed, true);
  assert.deepEqual(await incidentFor(interrupted), elevatedDuring);
  await tick(end);
  assert.equal((await alertFor('interrupted')).suppressed, false);
  assert.deepEqual((await triage(interrupted, 'high')).items.map(i => i.id), [assigned.id]);
  assert.equal((await triage(interrupted, 'low')).total, 0);
  assert.deepEqual(await incidentFor(interrupted), elevatedDuring, 'expiry neither reassigns nor repeats the raise');
  assert.deepEqual(await urgencies(firstHeld), ['high'], 'an alert first seen in maintenance pages at expiry');
  assert.equal((await incidentFor(firstHeld)).createdAt, iso(end));
  await tick(end + 60_000);
  assert.deepEqual(await urgencies(interrupted), [], 'the already paged incident gets no new page at expiry');
  assert.equal((await mails()).length, 1);

  // Capture the automatic raise before a responder lowers the incident. Both snapshots must restore as recorded.
  const checkpoint = await read('/api/recovery/checkpoint');
  const lowered = await read('/api/command', {type: 'set-urgency', incident: assigned.id, revision: elevatedDuring.revision,
    urgency: 'low', reason: 'Planned checkout work confirmed'});
  assert.equal(lowered.urgency, 'low');
  await resetMail();

  // Strict archives keep a raised run and refuse a forged raise.
  const archive = await read('/api/archive');
  const raised = archive.alerts.find(a => a.id === priorLow.id);
  assert.equal(raised.onCall.raise.prior.urgency, 'low');
  const forged = structuredClone(archive);
  const forgedRun = forged.alerts.find(a => a.id === priorLow.id).onCall;
  forgedRun.raise.event = raised.events[0];
  await clock(at);
  const before = await read('/api/state');
  await request('/api/restore', {mode: 'replace', archive: forged}, 400);
  assert.deepEqual(await read('/api/state'), before);
  const rejectHistory = async (id, change) => {
    const invalid = structuredClone(archive);
    change(invalid.incidents.find(i => i.id === id));
    await request('/api/restore', {mode: 'replace', archive: invalid}, 400);
    assert.deepEqual(await read('/api/state'), before);
  };
  await rejectHistory(warning.id, i => {i.timeline.find(e => e.kind === 'urgency-raised').metadata.event = runningLow.events[0];});
  await rejectHistory(warning.id, i => {i.urgency = 'low';});
  await rejectHistory(assigned.id, i => {i.timeline.splice(-1, 0, {...raise, id: crypto.randomUUID()});});
  await rejectHistory(original.id, i => {
    // A real raising trigger cannot override this incident's earlier explicit urgency decision.
    i.urgency = 'high';
    i.timeline.push({...raise, id: crypto.randomUUID(), at: late.acceptedAt, metadata: {event: late.id}});
    i.revision++;
  });
  const recovered = await request('/api/recovery/restore', {mode: 'replace', checkpoint});
  cookie = [recovered.cookie, cookie].filter(Boolean).join('; ');
  assert.deepEqual(await incidentFor(interrupted), elevatedDuring);
  assert.deepEqual((await triage(interrupted, 'high')).items.map(i => i.id), [assigned.id]);
  assert.deepEqual(await incidentFor(recoverAfter), awaitingResolution);
  const restore = await request('/api/restore', {mode: 'replace', archive});
  const held = await read('/api/state', undefined, 200, [restore.cookie, cookie].filter(Boolean).join('; '));
  assert.deepEqual(held.incidents.find(i => i.id === assigned.id), lowered);
  assert.deepEqual(await mails(), [], 'restoring either snapshot sends nothing');
  const kept = held.alerts.find(a => a.id === priorLow.id).onCall;
  assert.deepEqual([kept.raise, kept.records.length], [raised.onCall.raise, raised.onCall.records.length]);
  assert.ok(held.alerts.filter(a => a.onCall).every(a => a.onCall.state !== 'running'));
  // Erasure validates the whole workspace: a source and then the incident a split left behind.
  const as = [restore.cookie, cookie].filter(Boolean).join('; ');
  await read('/api/erasure/intake/raise-pager', {workspaceRevision: held.revision, confirmation: 'erase raise-pager'}, 200, as);
  await read('/api/erasure/incident/' + splitSource.id, {workspaceRevision: (await read('/api/state', undefined, 200, as)).revision, confirmation: 'erase ' + splitSource.id}, 200, as);
  const erased = (await read('/api/state', undefined, 200, as)).alerts.find(a => a.id === split.id).onCall;
  assert.deepEqual([erased.incident, erased.raise.prior.incident], [splitChild.id, null]);
  assert.deepEqual(await w.outboundRequests(), []);
} finally {
  await w.close();
}
console.log('PASS Oncall urgency raise, paging and triage across restart, retries, acknowledgment, recovery, merge and split. Maintenance holds pages while incident urgency rises. Checkpoint and archive restores preserve the recorded decisions and erasure stays usable.');
