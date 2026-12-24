import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {localWorker} from './worker.mjs';

const origin = 'https://paging.example.test';
const relay = 'https://relay.example.test';
const mailUrl = relay + '/api/managed-mail/send';
const textUrl = relay + '/api/managed-mail/text';
const accountUrl = relay + '/account';
const key = randomBytes(32).toString('base64url');
const owner = 'paging-owner@example.test';
const legacyNumber = '2025550147';
const retryAfter = 91;
const privateMarker = 'private synthetic relay response';

// Both transports use the emitted Worker. The recorder substitutes only for
// the relay and never stores authorization headers or unmasked destinations.
const fetchSource = `
let release,providerMode='normal',providerCalls=[],pkceChallenge='',pkceValid=true,revoked=false;
globalThis.fetch=async (input,init)=>{
 const request=new Request(input,init);
 const channel=request.url===${JSON.stringify(mailUrl)}?'email':request.url===${JSON.stringify(textUrl)}?'sms':'unexpected';
 const auth=request.headers.get('Authorization')==='Bearer '+${JSON.stringify(key)};
 const call={channel,valid:false};
 if(request.url===${JSON.stringify(new URL('reach',mailUrl).href)} && request.method==='POST' &&
    request.headers.get('Authorization')==='Bearer '+${JSON.stringify(key)})
   return providerMode.startsWith('mail-silent')?new Response(null,{status:503}):Response.json({reachable:(await request.json()).to===${JSON.stringify(owner)}});
 providerCalls.push(call);
 if (channel==='unexpected'||request.method!=='POST'||!auth) return new Response(null,{status:403});
 const body=await request.json();
 if (channel==='email') {
  call.valid=body.to===${JSON.stringify(owner)}&&typeof body.text==='string';
  call.text=body.text;
  if (providerMode==='hold') await new Promise(resolve=>{release=resolve;});
  return Response.json({accepted:true,queued:true,messageId:'<oncall@relay.example.test>'},{status:202});
 }
 call.valid=Object.keys(body).join()==='text'&&typeof body.text==='string'&&body.text.length>0&&body.text.length<=300;
 call.text=body.text;
 if (providerMode==='phone-required') return Response.json({code:'business_text_owner_phone_required',
  error:'The owner has not confirmed a mobile number yet: he adds it under Account at '+${JSON.stringify(accountUrl)}},{status:409});
 const privateError=${JSON.stringify(privateMarker + ' ' + legacyNumber)};
 if (providerMode==='mail-silent-text-lost') throw Error('no answer');
 if (providerMode==='unavailable'||providerMode==='mail-silent-text-refused') return Response.json({code:'managed_text_unavailable',error:privateError},{status:503});
 if (providerMode==='forbidden') return Response.json({code:'business_text_recipient_forbidden',error:privateError},{status:403});
 if (providerMode==='limited') return Response.json({code:'managed_text_limited',error:privateError},
  {status:429,headers:{'Retry-After':${JSON.stringify(String(retryAfter))}}});
 return Response.json({accepted:true,queued:true,textId:'text-00000000-0000-4000-8000-000000000001',to:'…1234'},{status:202});
};`;

const openWorker = recipients => localWorker({
  AUTH_LOCAL: 'false', AUTH_ORIGIN: origin, OWNER_EMAIL: owner,
  MAIL_PROVIDER: 'rer', MAIL_RECIPIENTS: recipients, MAIL_API_KEY: key,
  MAIL_FROM: 'Oncall <oncall@example.test>', MAIL_RELAY_URL: mailUrl, TEXT_RELAY_URL: textUrl,
}, {clock: true, requestOrigin: origin, fetchSource, outboundLedger: true, workspaceSource: `
  class FixtureWorkspace extends WorkspaceControls {
    async fetch(request) {
      if (new URL(request.url).pathname!=='/__release') return super.fetch(request);
      release();
      return Response.json({ok:true});
    }
  }`});

async function exercise(w, recipients) {
  let cookie;
  const request = (path, data, status = 200) => w.request(path, data, cookie, {origin, 'CF-Connecting-IP': '192.0.2.30'})
    .then(response => {
      assert.equal(response.status, status, path.split('?')[0]);
      return response;
    });
  const read = async (path, data, status) => (await request(path, data, status)).value;
  const calls = async () => (await read('/__provider_calls')).calls;
  const channels = () => read('/api/paging/channels');
  const assertCalls = async (...expected) => {
    const attempts = await calls();
    assert.deepEqual(attempts.map(call => [call.channel, call.valid]), expected.map(channel => [channel, true]));
    return attempts;
  };
  const cron = async () => assert.equal((await w.send('/cdn-cgi/local/scheduled', undefined, {}, 'GET')).status, 200);
  const tick = async at => {await w.time(at); await cron();};

  await request('/auth/bootstrap', {token: w.vars.SETUP_TOKEN, displayName: 'Paging operator'}, 303);
  await request('/auth/magic-link', {email: owner}, 202);
  const [signIn] = await assertCalls('email');
  const confirm = new URL(signIn.text.split('\n').at(-1));
  assert.ok(confirm.origin === origin && confirm.pathname === '/auth/confirm', 'relay mail carries the owner sign-in link');
  cookie = (await request('/auth/confirm', {token: confirm.searchParams.get('token')}, 303)).cookie;
  // Like a deploy whose owner never opened a mailed link: no click counts, and
  // the owner relay alone vouches for OWNER_EMAIL as an email page recipient.
  if (recipients === 'owner') w.sql("UPDATE oa_tokens SET revoked_at=1 WHERE kind='magic'");
  const admin = (await read('/api/session')).member;
  const backup = await read('/api/members', {
    name: 'Backup responder', role: 'responder', password: 'synthetic-backup-responder-password',
  }, 201);

  const contact = {
    email: {id: 'inbox', type: 'email', label: 'Work email', address: owner, countryCode: null},
    text: {id: 'account-mobile', type: 'sms', label: 'Account mobile', address: '', countryCode: null},
    legacy: {id: 'old-mobile', type: 'sms', label: 'Old mobile', address: legacyNumber, countryCode: 1},
    other: {id: 'other-inbox', type: 'email', label: 'Other email', address: 'paging-other@example.test', countryCode: null},
    backup: {id: 'backup-inbox', type: 'email', label: 'Backup email', address: 'paging-backup@example.test', countryCode: null},
  };
  const rule = (id, destination, delayMinutes) => ({id, contact: destination.id, delayMinutes, urgency: 'high'});
  const saveRules = (member, revision, contacts, rules) => read('/api/members/' + member.id + '/notification-rules', {revision, contacts, rules});
  const saved = await saveRules(admin, 0, [contact.email, contact.text, contact.legacy, contact.other],
    [rule('text-first', contact.legacy, 0), rule('email-first', contact.email, 0), rule('email-other', contact.other, 0)]);
  await saveRules(backup, 0, [contact.legacy, contact.backup], [rule('backup-text', contact.legacy, 0), rule('backup-email', contact.backup, 0)]);
  const service = 'checkout';
  const intakeKey = randomBytes(32).toString('hex');
  await read('/api/command', {type: 'service', id: service, name: 'Checkout', environment: 'production', owner: admin.id, runbook: [], pager: ''});
  const rotation = member => ({anchorLocal: '2026-01-01T00:00', periodDays: 1, members: [member.id], ambiguity: 'earlier'});
  const schedule = await read('/api/paging/schedules', {
    id: service, service, name: 'Checkout rota', revision: 0, timezone: 'UTC',
    validFrom: '2026-01-01T00:00:00.000Z', validUntil: null, primary: rotation(admin), backup: rotation(backup), overrides: [],
  });
  await read('/api/paging/policies', {service, scheduleId: schedule.id, revision: 0, secondStep: 'backup',
    primaryWaitSeconds: 300, backupWaitSeconds: 180, retrySeconds: 10, maxAttempts: 1});
  await read('/api/response/services/' + service, {
    baseVersion: 0, defaultMode: 'incident', recoveredNotice: 'silent', rules: [], reason: 'Coordinate checkout',
  }, 201);
  await read('/api/intake/sources', {id: service, name: 'Checkout monitor', provider: 'pagerduty', service, key: intakeKey, revision: 0}, 201);

  const trigger = (id, severity = 'critical') => read('/v2/enqueue', {routing_key: intakeKey, event_action: 'trigger', dedup_key: id,
    payload: {summary: 'Checkout timeout ' + id, source: 'checkout monitor', severity, custom_details: {privateMarker}}}, 202);
  const run = async alert => {
    const {runs} = await read('/api/on-call/notifications?alert=' + encodeURIComponent(alert.id));
    assert.equal(runs.length, 1);
    return runs[0];
  };
  const page = async alert => (await run(alert)).pages.find(item => item.channel === 'sms');
  const expectPage = async (alert, status, attempts) => {
    const row = await page(alert);
    assert.ok(row, 'the notification run contains an SMS page');
    assert.deepEqual([row.alert, row.step, row.schedule, row.member, row.status, row.attempts],
      [alert.id, 1, schedule.id, admin.id, status, attempts]);
    const serialized = JSON.stringify(row);
    assert.ok(![owner, key, legacyNumber, privateMarker].some(privateValue => serialized.includes(privateValue)), 'the page log keeps only safe relay details');
    return row;
  };
  const acknowledge = async alert => {
    const {incidents} = await read('/api/state');
    const incident = incidents.find(item => item.alerts.includes(alert.id));
    assert.ok(incident);
    await read('/api/command', {type: 'transition', incident: incident.id, revision: incident.revision, state: 'acknowledged', summary: 'On it'});
  };
  let at = Date.now();
  const start = async (id, mode = 'normal') => {
    at += 600_000;
    await w.time(at);
    await read('/__provider_control', {mode});
    await trigger(id);
    const {alerts} = await read('/api/state');
    const alert = alerts.find(item => item.key === id);
    assert.ok(alert);
    await assertCalls();
    return alert;
  };

  // Even with any selected, a different owner mailbox must be skipped before handoff.
  if (recipients === 'any') {
    const path = '/api/members/' + admin.id + '/notification-rules';
    const contacts = [contact.email, contact.other, contact.text];
    const tiedRules = second => [rule('first', contact.email, 0), rule('second', second, 0), rule('sms', contact.text, 0)];
    await read(path, {revision: saved.revision, contacts, rules: tiedRules(contact.email)}, 409);
    assert.deepEqual(await read(path), saved, 'duplicate rejection preserves the complete set and revision');
    await saveRules(admin, saved.revision, contacts, tiedRules(contact.other));

    // The first response is still outstanding when the acknowledgement commits.
    // Neither of the other tied claims may consume a request or an hourly unit.
    const tied = await start('tied', 'hold');
    const usage = () => w.sql("SELECT coalesce(sum(used),0) AS used FROM oc_page_budget")[0].used;
    const before = usage(), pending = cron();
    const deadline = Date.now() + 8000;
    while (!(await calls()).length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    await assertCalls('email');
    await acknowledge(tied);
    const claimed = await run(tied);
    assert.equal(claimed.status, 'answered');
    assert.deepEqual(claimed.records.map(r => r.dueAt), [claimed.startedAt, claimed.startedAt, claimed.startedAt]);
    assert.deepEqual(claimed.pages.map(p => p.channel), ['email', 'email', 'sms']);
    assert.deepEqual(claimed.pages.map(p => p.status), ['sending', 'skipped', 'sending']);
    await read('/__release', {});
    await pending;
    await assertCalls('email');
    const settled = await run(tied);
    assert.deepEqual(settled.pages.map(p => [p.channel, p.status]).sort(),
      [['email', 'sent'], ['email', 'skipped'], ['sms', 'failed']]);
    assert.equal(usage(), before + 1);
    assert.deepEqual(await w.outboundRequests(), []);
    return;
  }

  assert.deepEqual(await channels(), {email: 'team', text: 'unverified'});
  const queued = await start('queued');
  await trigger('queued');
  await assertCalls();
  await Promise.all([cron(), cron()]);
  const [sentMail, sentText] = await assertCalls('email', 'sms');
  for (const {text} of [sentMail, sentText]) {
    assert.ok(text.includes('Checkout timeout queued'));
    assert.ok(text.includes('/alerts/' + queued.id));
    assert.ok(![owner, legacyNumber, key, privateMarker].some(privateValue => text.includes(privateValue)), 'the page carries only the alert summary and its link');
  }
  const accepted = await expectPage(queued, 'sent', 1);
  assert.equal(accepted.toHint, '1234');
  assert.ok(/queued.*relay/i.test(accepted.detail), 'the record describes relay queue acceptance');
  const ownerMail = (await run(queued)).pages.filter(item => item.channel === 'email').map(item => [item.member, item.status, item.attempts, item.detail]).sort((a, b) => a[1].localeCompare(b[1]));
  assert.deepEqual(ownerMail, [[admin.id, 'sent', 1, null], [admin.id, 'skipped', 0, "Email rule must use the owner's verified address"]],
    'relay mail pages the owner address with no click, and refuses another address');
  assert.deepEqual(await channels(), {email: 'team', text: 'on'});
  await tick(at + 301_000);
  await assertCalls('email', 'sms');
  const skipped = (await run(queued)).pages.find(item => item.channel === 'sms' && item.step === 2);
  assert.ok(skipped, 'the non-owner escalation leaves a page record');
  assert.deepEqual([skipped.member, skipped.status, skipped.attempts], [backup.id, 'skipped', 0]);
  assert.ok(/installation owner/i.test(skipped.detail), 'the non-owner refusal is visible');
  const backupMail = (await run(queued)).pages.find(item => item.channel === 'email' && item.step === 2);
  assert.deepEqual([backupMail?.member, backupMail?.status, backupMail?.attempts], [backup.id, 'skipped', 0]);
  assert.ok(backupMail.detail, 'unconfirmed responder gets a refusal reason');
  await acknowledge(queued);

  for (const [mode, detail, textState] of [
    ['phone-required', /account/i, 'owner-phone-required'],
    ['forbidden', /refused/i, undefined],
  ]) {
    const alert = await start(mode, mode);
    await tick(at + 1_000);
    await assertCalls('email', 'sms');
    const failed = await expectPage(alert, 'failed', 1);
    assert.ok(detail.test(failed.detail), 'the run shows the safe reason the text was refused');
    if (mode === 'phone-required') assert.ok(failed.detail.includes(accountUrl), 'the refusal links to Account');
    if (textState) assert.equal((await channels()).text, textState);
    if (mode === 'phone-required') assert.equal((await channels()).confirmAt, accountUrl);
    await tick(at + 180_000);
    await assertCalls('email', 'sms');
    await acknowledge(alert);
  }

  // A relay in trouble is asked again each minute, and the text goes out once it takes it.
  const unavailable = await start('unavailable', 'unavailable');
  await tick(at + 1_000);
  assert.match((await expectPage(unavailable, 'retry', 1)).detail, /platform/i);
  assert.equal((await channels()).text, 'unavailable');
  await tick(at + 61_000);
  await expectPage(unavailable, 'retry', 2);
  await assertCalls('email', 'sms', 'sms');
  await read('/__provider_control', {mode: 'normal'});
  await tick(at + 121_000);
  await tick(at + 181_000);
  await expectPage(unavailable, 'sent', 3);
  await assertCalls('sms');
  await acknowledge(unavailable);

  const limited = await start('limited', 'limited');
  const initialAttempt = at + 1_000;
  await tick(initialAttempt);
  await assertCalls('email', 'sms');
  const deferred = await expectPage(limited, 'retry', 1);
  const retryAt = initialAttempt + retryAfter * 1_000;
  assert.equal(deferred.nextAttempt, retryAt, 'the next attempt follows the relay’s Retry-After');
  await tick(retryAt - 1);
  await assertCalls('email', 'sms');
  await w.time(retryAt);
  await Promise.all([cron(), cron()]);
  await expectPage(limited, 'retry', 2);
  await assertCalls('email', 'sms', 'sms');
  await read('/__provider_control', {mode: 'normal'});
  await tick(at + 290_000);
  await expectPage(limited, 'sent', 3);
  await assertCalls('sms');
  await acknowledge(limited);

  await saveRules(admin, 1, [contact.email, contact.text], [
    rule('email-first', contact.email, 0), rule('text-first', contact.text, 0),
    rule('email-later', contact.email, 2), rule('text-later', contact.text, 2),
  ]);
  const answered = await start('answered', 'limited');
  await tick(at + 1_000);
  await expectPage(answered, 'retry', 1);
  await acknowledge(answered);
  await tick(at + 301_000);
  await assertCalls('email', 'sms');
  const stopped = await run(answered);
  assert.equal(stopped.status, 'answered');
  assert.deepEqual(stopped.records.filter(record => record.rule?.delayMinutes === 2).map(record => record.state), ['stopped', 'stopped']);
  assert.deepEqual(stopped.pages.map(item => [item.channel, item.step, item.status, item.attempts]),
    [['email', 1, 'sent', 1], ['sms', 1, 'failed', 1]]);

  // Checks that fail together: every alert pages by itself until the owner of the service chooses one page.
  await saveRules(admin, 2, [contact.email, contact.text], [rule('email-first', contact.email, 0), rule('text-first', contact.text, 0)]);
  await start('single-one');
  await trigger('single-two');
  await cron();
  await assertCalls('email', 'sms', 'email', 'sms');
  const open = async (...ids) => {
    const {alerts} = await read('/api/state');
    return ids.map(id => alerts.find(item => item.key === id));
  };
  for (const alert of await open('single-one', 'single-two')) await acknowledge(alert);
  await w.time(at + 60_000);
  await read('/api/command', {type: 'service', id: service, field: 'pageTogether', from: null, to: 15});

  // One page names all that is down, and one answer stops the escalation of all.
  const down = ['home', 'cart', 'login'];
  const home = await start('home');
  for (const id of down.slice(1)) await trigger(id);
  await tick(at + 1_000);
  for (const {text} of await assertCalls('email', 'sms')) {
    for (const id of down) assert.ok(text.includes('Checkout timeout ' + id), 'the page names ' + id);
  }
  await acknowledge(home);
  for (const alert of await open(...down)) assert.equal((await run(alert)).status, 'answered');
  // One that joins while somebody is at work tells that person by mail, and wakes nobody.
  await tick(at + 120_000);
  await trigger('search');
  await tick(at + 121_000);
  const [, , told] = await assertCalls('email', 'sms', 'email');
  assert.ok(told.text.includes('Checkout timeout search'));
  await tick(at + 600_000);
  await assertCalls('email', 'sms', 'email');
  // What comes after the outage is over is a new page.
  for (const id of [...down, 'search']) await read('/v2/enqueue', {routing_key: intakeKey, event_action: 'resolve', dedup_key: id}, 202);
  at += 600_000;
  const again = await start('again');
  await tick(at + 1_000);
  await assertCalls('email', 'sms');
  await acknowledge(again);
  // An answer to a warning is no answer to something worse.
  await read('/v2/enqueue', {routing_key: intakeKey, event_action: 'resolve', dedup_key: 'again'}, 202);
  at += 600_000;
  await w.time(at);
  await trigger('slow', 'warning');
  await acknowledge((await open('slow'))[0]);
  await read('/__provider_control', {mode: 'normal'});
  await trigger('dead');
  await tick(at + 1_000);
  await assertCalls('email', 'sms');

  // The mail service stops answering, and the owner has no text rule. A text says that pages wait, and for which alert.
  await acknowledge((await open('dead'))[0]);
  for (const id of ['slow', 'dead']) await read('/v2/enqueue', {routing_key: intakeKey, event_action: 'resolve', dedup_key: id}, 202);
  await saveRules(admin, 3, [contact.email], [rule('email-first', contact.email, 0)]);
  at += 600_000;
  const silent = await start('silent', 'mail-silent');
  await tick(at + 1_000);
  await assertCalls();
  await tick(at + 61_000);
  const [notice] = await assertCalls('sms');
  assert.match(notice.text, /^Mail is not working: 1 page was not sent\. First: Checkout timeout silent\n/);
  assert.ok(notice.text.endsWith('/alerts/' + silent.id));
  // It can be slept through, so it comes again after 5 and after 10 minutes, once each, and then no more.
  await tick(at + 121_000);
  await tick(at + 301_000);
  await assertCalls('sms');
  await w.time(at + 361_000);
  await Promise.all([cron(), cron()]);
  await assertCalls('sms', 'sms');
  await tick(at + 601_000);
  await assertCalls('sms', 'sms');
  await w.time(at + 661_000);
  await Promise.all([cron(), cron()]);
  for (const {text} of await assertCalls('sms', 'sms', 'sms')) assert.equal(text, notice.text);
  for (const seconds of [721, 961, 1_261, 4_261]) await tick(at + seconds * 1_000);
  await assertCalls('sms', 'sms', 'sms');
  const waiting = async () => (await read('/api/readiness')).signals.find(row => row.id === 'waiting-pages');
  assert.deepEqual((await waiting()).values, {waiting: 1, oldestWaitingAt: new Date(at + 1_000).toISOString(), ownerToldByText: true});
  assert.ok((await run(silent)).pages.every(page => page.status !== 'sent'), 'the text to the owner is no page of the alert');
  const {address} = await read('/api/readiness/monitor/show', {}), monitor = () => read(new URL(address).pathname);
  assert.equal((await monitor()).pagesLate, true,'a monitor outside Oncall can see that mail has not taken a page');
  await read('/__provider_control', {mode: 'normal'});
  await tick(at + 4_321_000);
  await assertCalls('email');
  assert.equal((await waiting()).state, 'ok');
  assert.equal((await monitor()).pagesLate, false);
  await acknowledge(silent);
  await read('/v2/enqueue', {routing_key: intakeKey, event_action: 'resolve', dedup_key: 'silent'}, 202);
  // Mail works again after the first text: no other follows.
  at += 7_200_000;
  const short = await start('silent-short', 'mail-silent');
  await tick(at + 1_000);
  await tick(at + 61_000);
  await assertCalls('sms');
  await read('/__provider_control', {mode: 'normal'});
  for (const seconds of [121, 361, 661]) await tick(at + seconds * 1_000);
  await assertCalls('email');
  await acknowledge(short);
  // Mail stops again within the hour: the owner already knows. A new urgent alert that waits for it is news, and brings one
  // text of its own. Once somebody answered, nothing waits and no text goes out.
  at += 600_000;
  const later = await start('silent-again', 'mail-silent');
  for (const seconds of [1, 61, 121, 361, 661]) await tick(at + seconds * 1_000);
  assert.match((await assertCalls('sms'))[0].text, /^Mail is not working: 1 page was not sent\. New: Checkout timeout silent-again\n/);
  await acknowledge(later);
  at += 3_600_000;
  const answeredWhileSilent = await start('silent-answered', 'mail-silent');
  await tick(at + 1_000);
  await acknowledge(answeredWhileSilent);
  await tick(at + 121_000);
  await assertCalls();
  // An answer after the first text ends the texts as well.
  at += 3_600_000;
  const answeredAfterText = await start('silent-answered-later', 'mail-silent');
  await tick(at + 1_000);
  await tick(at + 61_000);
  await assertCalls('sms');
  await acknowledge(answeredAfterText);
  for (const seconds of [361, 661]) await tick(at + seconds * 1_000);
  await assertCalls('sms');
  // A text the relay refused is tried again after ten minutes. One that may have arrived is not.
  at += 3_600_000;
  const untold = await start('silent-refused', 'mail-silent-text-refused');
  await tick(at + 1_000);
  await tick(at + 61_000);
  for (const seconds of [361, 601]) await tick(at + seconds * 1_000);
  await assertCalls('sms');
  await tick(at + 661_000);
  await assertCalls('sms', 'sms');
  await acknowledge(untold);
  at += 3_600_000;
  const perhaps = await start('silent-lost', 'mail-silent-text-lost');
  await tick(at + 1_000);
  await tick(at + 61_000);
  for (const seconds of [361, 661, 1_261]) await tick(at + seconds * 1_000);
  await assertCalls('sms');
  await acknowledge(perhaps);

  // Nobody has an address that takes a page. The alert says so once its escalation ended, and the owner gets one text an hour.
  at += 3_600_000;
  await saveRules(admin, 4, [contact.other], [rule('elsewhere', contact.other, 0)]);
  const pass = async (from, to) => {for (let second = from; second <= to; second += 60) await tick(at + second * 1_000);};
  const lost = await start('nobody'), ended = at;
  await pass(1, 541);
  const [plain] = await assertCalls('sms');
  assert.match(plain.text, /^Nobody was reached about 1 open alert, and Oncall sends no more pages\. First: Checkout timeout nobody\n/);
  assert.equal((await run(lost)).nobodyReached, 'Nobody was reached. The escalation ended, and Oncall sends no more pages.');
  await acknowledge(lost);
  await read('/v2/enqueue', {routing_key: intakeKey, event_action: 'resolve', dedup_key: 'nobody'}, 202);
  const next = await start('nobody-next');
  await pass(1, 541);
  await assertCalls();
  await tick(ended + 4_200_000);
  assert.match((await assertCalls('sms'))[0].text, /First: Checkout timeout nobody-next\n/);
  await acknowledge(next);
  at = ended + 7_200_000;
  // A rule that comes after the wait of its step is still kept when the escalation has reached nobody.
  await saveRules(admin, 5, [contact.other, contact.email], [rule('elsewhere', contact.other, 0), rule('late', contact.email, 20)]);
  const late = await start('late');
  await pass(1, 1_141);
  await assertCalls();
  await pass(1_201, 1_741);
  await assertCalls('email');
  assert.deepEqual([(await run(late)).state, (await run(late)).nobodyReached], ['completed', null]);
  await acknowledge(late);
  // The answer to every text is lost. Copies go out until somebody answers, and after an hour only one each half hour.
  at += 3_600_000;
  await saveRules(admin, 6, [contact.text], [rule('text-only', contact.text, 0)]);
  const copies = await start('copies', 'mail-silent-text-lost');
  await pass(1, 3_541);
  const {attempts} = await page(copies);
  assert.ok(attempts > 10, 'the first hour keeps its pace');
  await pass(3_601, 7_141);
  await expectPage(copies, 'retry', attempts + 2);
  await calls();
  await read('/__provider_control', {mode: 'normal'});
  await pass(7_201, 9_001);
  await expectPage(copies, 'sent', attempts + 3);
  await acknowledge(copies);

  assert.deepEqual(await w.outboundRequests(), []);
}

for (const recipients of ['owner', 'any']) {
  const w = await openWorker(recipients);
  try {
    await exercise(w, recipients);
  } finally {
    await w.close();
  }
}
console.log('PASS Oncall relay paging from intake and Cron, email first, masked acceptance, visible refusals, owner-only SMS, texts tried again until taken, acknowledgment, and one page and one answer for an outage');
