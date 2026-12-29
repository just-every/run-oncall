import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium, expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {automationRuntime} from './worker.mjs';
import {shiftRechecks} from './shift-recheck.mjs';

// Retained rows only. There is no service, live rule, automation recipient or
// signing material. Never invoke the scheduler to manufacture evidence.
const minute = 60_000;
const iso = at => new Date(at).toISOString();
async function retainedWork(db, member, now, next) {
 const at = iso(now - minute), end = iso(now + 4 * minute);
 const records = ['email', 'sms'].map(type => ({
  id:'prior:1:' + type, member, step:1, state:'recorded', dueAt:at, recordedAt:at, outcome:'Recorded', sender:'none',
  rule:{id:type, contact:type, urgency:'high', delayMinutes:0},
  contact:{id:type, type, label:'Work', address:type === 'email' ? 'shift@example.test' : '', countryCode:null},
 }));
 const alert = {id:'prior', source:'prior', service:'retained', environment:'test', state:'active', events:[], owner:member,
  suppressed:false, urgency:'high', onCall:{id:'prior', state:'running', urgency:'high', assignee:member, incident:null,
   startedAt:at, secondStepAt:end, endsAt:end, endedAt:null, step:1, outcome:'Waiting', records,
   policy:{service:'retained', revision:0, scheduleId:'', secondStep:'none', primaryWaitSeconds:300, backupWaitSeconds:0}}};
 const page = (id, status, attempts, due, detail = null, linked = 'prior', revoked = 0) =>
  db.prepare(`INSERT INTO oc_page_deliveries(id,alert,member,step,status,attempts,next_attempt,detail,created_at,updated_at,revoked)
    VALUES(?,?,?,1,?,?,?,?,?,?,?)`).bind(id, linked, member, status, attempts, due, detail, now - minute, now - minute, revoked);
 const event = (n, status, due, authorized = true) => {
  const id = 'unpublished-event-' + n;
  return db.prepare('INSERT INTO oc_api_outbox(id,ordinal,data) VALUES(?,?,?)').bind(id, n, JSON.stringify({
   id, at, status, authorized, due:iso(due), attempts:status === 'queued' ? 0 : 1, event:'trigger', revision:1,
   owner:member, service:'retained', incident:'retained', history:[{at, status, reason:'domain-commit'}],
  }));
 };
 await db.batch([
  db.prepare('INSERT INTO oc_alerts(id,ordinal,data) VALUES(?,1,?)').bind(alert.id, JSON.stringify(alert)),
  page('email:prior:1:email', 'retry', 0, now, 'Waiting with another page'),
  page('sms:prior:1:sms', 'retry', 1, next, 'Text relay outcome unknown'),
  page('sms:later', 'retry', 1, next + 1, null, 'later'),
  page('page:retired', 'retry', 2, now, null, 'older'),
  page('sms:notice', 'retry', 1, now, null, null),
  page('email:revoked', 'retry', 1, now, null, 'older', 1),
  page('email:closed', 'sent', 1, now, null, 'older'),
  event(1, 'queued', now), event(2, 'failed', next), event(3, 'queued', next + 1),
  event(4, 'queued', now, false), event(5, 'uncertain', now), event(6, 'interrupted', now), event(7, 'terminal', now),
 ]);
}

async function installation(browser, text, previousBuild) {
 const now = Math.floor(Date.now() / minute) * minute + 30_000, next = now + 30_000;
 // A loopback string is a presence marker only. The Worker edge refuses every request.
 const runtime = await automationRuntime(undefined, {clock:now, bindings:origin => text
  ? {MAIL_PROVIDER:'none', TEXT_RELAY_URL:origin, MAIL_API_KEY:origin} : {MAIL_PROVIDER:'none'}});
 let context;
 try {
  const name = 'Sky Linden', password = randomUUID();
  const owner = await runtime.request('/api/setup', {name, password});
  assert.equal(owner.status, 200);
  const read = () => runtime.request('/api/readiness', undefined, owner.cookie);
  assert.equal((await runtime.request('/api/readiness')).status, 401);
  const empty = await read();
  assert.equal(empty.status, 200);
  assert.equal(empty.value.scheduledContact.responseEvents.pending, 0);
  context = await browser.newContext({baseURL:runtime.origin, viewport:{width:1440, height:960}, serviceWorkers:'block'});
  const external = [], errors = [];
  await context.route('**/*', route => {
   if (new URL(route.request().url()).origin === runtime.origin) return route.continue();
   external.push(route.request().method());
   return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.name));
  await page.goto('/signin/local');
  await page.getByLabel('Name', {exact:true}).fill(name);
  await page.getByLabel('Password', {exact:true}).fill(password);
  await page.getByRole('button', {name:'Sign in', exact:true}).click();
  await page.waitForURL('**/on-call');
  const panel = page.getByRole('region', {name:'Next scheduled run'});
  const check = page.getByRole('link', {name:'check the next scheduled run'});
  await check.click();
  await expect(panel).toContainText('No waiting pages or response events are due by the next minute.');
  const snapshot = () => Promise.all(['oc_page_deliveries','oc_on_call_due','oc_api_outbox','oc_alerts','oc_admin_audit']
   .map(async table => (await runtime.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results));
  const refresh = async status => {
   const response = page.waitForResponse(res => res.url() === runtime.origin + '/api/readiness');
   await page.getByRole('button', {name:'Refresh readiness'}).click();
   const res = await response;
   assert.equal(res.request().method(), 'GET');
   assert.equal(res.status(), status);
   await panel.waitFor();
   return res.json();
  };
  await shiftRechecks({runtime, page, panel, refresh, snapshot, now, next, text, previousBuild});
  await page.goto('about:blank');

  await retainedWork(runtime.db, owner.value.member.id, now, next);
  await runtime.restart();
  const before = await snapshot();
  const result = await read(), report = result.value;
  assert.equal(result.status, 200);
  assert.equal(report.pagerCoverage.paging, text ? 'unknown' : 'off');
  assert.equal(report.pagerCoverage.sender, text ? null : 'none');
  assert.equal(report.matrix.find(row => row.id === 'paging').state, text ? 'unproven-live' : 'off');
  const work = report.scheduledContact;
  assert.equal(work.nextMinute, iso(next));
  assert.equal(work.emailConfigured, false);
  assert.equal(work.textRelayConfigured, text);
  assert.deepEqual(work.alertChecks, {pending:1, dueNow:0, dueByNextMinute:0});
  assert.deepEqual(work.pages.email, {pending:1, dueNow:1, dueByNextMinute:1, withAttempts:0, sending:0, oldestWaitingAt:iso(now - minute)});
  assert.deepEqual(work.pages.text, {pending:2, dueNow:0, dueByNextMinute:1, withAttempts:2, sending:0, oldestWaitingAt:iso(now - minute)});
  assert.deepEqual(work.responseEvents, {pending:3, dueNow:1, dueByNextMinute:2, withAttempts:1, retryable:1});
  assert.equal(report.signals.find(row => row.id === 'waiting-pages').values.waiting, 3);
  assert.doesNotMatch(JSON.stringify(work), /shift@example|unpublished-event|prior|127\.0\.0\.1|Text relay outcome/);
  assert.deepEqual(await snapshot(), before);

  await page.goto('/on-call');
  await check.click();
  await expect(panel).toContainText(text ? 'The next run may try owner texts and response events.' : 'The next run may try response events.');
  await expect(panel).toContainText('No email attempts while off');
  await expect(panel).toContainText('1 more by the next minute');
  await expect(panel).toContainText('0 with prior attempts');
  await expect(panel).toContainText('2 with prior attempts');
  await expect(panel).toContainText('even with paging off');
  assert.equal(await panel.getByRole('button').count(), 0);
  for (const width of [1440, 390]) {
   await page.setViewportSize({width, height:960});
   assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
   const axe = await new AxeBuilder({page}).include('.readiness-scheduled').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
   assert.deepEqual(axe.violations.filter(v => ['serious','critical'].includes(v.impact)), []);
  }
  const populated = await snapshot();
  assert.deepEqual((await refresh(200)).scheduledContact, work);
  assert.deepEqual(await snapshot(), populated);
  await runtime.time(now + 4 * minute);
  const later = (await refresh(200)).scheduledContact;
  assert.equal(later.alertChecks.dueNow, 1);
  assert.equal(later.responseEvents.dueNow, 3);
  if (text) await expect(panel).toContainText('Due alert checks could start pages.');
  await runtime.time(now);
  await runtime.db.prepare('ALTER TABLE oc_page_deliveries RENAME TO held_pages').run();
  try {
   const partial = await refresh(503);
   assert.equal(partial.scheduledContact.pages, null);
   assert.equal(partial.scheduledContact.pageRechecks, null);
   await expect(panel).toContainText('Rechecks after failed or skipped pages are unknown');
   assert.deepEqual(partial.scheduledContact.responseEvents, work.responseEvents);
   await expect(panel).toContainText('The next run may try response events. Some queues are unknown.');
   await expect(panel).toContainText('Unknown');
   await expect(panel).toContainText('2 queued');
  } finally {
   await runtime.db.prepare('ALTER TABLE held_pages RENAME TO oc_page_deliveries').run();
  }
  assert.deepEqual((await refresh(200)).scheduledContact, work);
  assert.deepEqual(await snapshot(), populated);
  await panel.getByRole('link', {name:'Alerts'}).click();
  await page.getByRole('link', {name:/Retained alert/}).first().click();
  const log = page.getByRole('list', {name:'Page delivery log'});
  await expect(page.getByText(/Page waiting for Sky Linden/)).toBeVisible();
  await expect(log).toContainText('0 recorded attempts');
  await expect(log).toContainText('1 recorded attempt');
  await expect(log).toContainText('may already have arrived');
  await page.goto('/settings/readiness');
  await panel.getByRole('link', {name:/Outbox/}).click();
  const box = page.locator('#response-api > details').filter({hasText:'Send next now'});
  await box.locator('summary').click();
  await expect(box).toContainText('0 attempts');
  await expect(box.getByRole('list')).toContainText('Held');
  await expect(box.getByRole('list')).toContainText('1 attempt');
  await expect(box).toContainText('even with paging off');
  await page.goto('/api/paging/email-choice');
  await expect(page.locator('article')).toContainText('texts to the installation owner unchanged');
  assert.deepEqual((await snapshot()).slice(0,4), populated.slice(0,4), 'inspection leaves queues and alerts untouched');

  // A stored claim can precede the attempt. Even a recorded handoff cannot
  // say that a person received a page. Exercise these as inert records too.
  if (text) {
   await runtime.db.batch([
    runtime.db.prepare("UPDATE oc_page_deliveries SET status='sending', attempts=1 WHERE id='email:prior:1:email'"),
    runtime.db.prepare("UPDATE oc_page_deliveries SET status='sent', detail=NULL WHERE id='sms:prior:1:sms'"),
    runtime.db.prepare("UPDATE oc_api_outbox SET data=json_set(data,'$.due','unknown') WHERE ordinal=1"),
   ]);
   const partial = await read();
   assert.equal(partial.status, 503);
   assert.equal(partial.value.scheduledContact.responseEvents, null);
   assert.equal(partial.value.scheduledContact.pages.email.sending, 1);
   assert.equal(partial.value.scheduledContact.pages.email.pending, 0);
   await page.goto('/alerts/prior');
   const claim = log.getByRole('listitem').filter({hasText:'Marked sending, outcome unknown'});
   await expect(claim).toBeVisible();
   await expect(claim).not.toContainText('recorded attempt');
   await expect(log).toContainText('Accepted by the sender');
   await expect(page.getByText('Sender acceptance does not confirm delivery or acknowledgment.')).toBeVisible();
   await page.goto('/settings/integrations#response-api');
   await box.locator('summary').click();
   await expect(box).toContainText('Due time unknown');
   await runtime.db.prepare("UPDATE oc_page_deliveries SET status='retry',next_attempt='unknown' WHERE id='email:prior:1:email'").run();
   assert.equal((await read()).value.scheduledContact.pages, null);
   await page.goto('/alerts/prior');
   await expect(log).toContainText('Retry possible (time unknown)');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal((await runtime.outboundRequests()).length, 0);
 } finally {
  try { await context?.close(); } finally { await runtime.close(); }
 }
}

export async function shiftStart(browser, previousBuild) {
 await installation(browser, false);
 await installation(browser, true, previousBuild);
 console.log('PASS shift start on retained stores with paging off and with text only, including refresh, missing source, page log and outbox. Zero outbound requests.');
}

if (import.meta.main) {
 const browser = await chromium.launch({executablePath:process.env.ONCALL_CHROMIUM_PATH ?? process.env.CHROMIUM_EXECUTABLE_PATH});
 try { await shiftStart(browser, process.argv[2]); } finally { await browser.close(); }
}
