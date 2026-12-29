import assert from 'node:assert/strict';
import {expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {endStepWait} from '../src/family/response-operations/on-call-notifications/model.ts';
import {togetherDetail} from '../src/family/response-operations/on-call-notifications/together.ts';
import {unknown} from '../src/paging/deliveries.ts';

const minute = 60_000;
const iso = at => new Date(at).toISOString();

// One retained primary failure. No service, live rota, destination or sender.
// Only the timing calculation sees a copy of the alert. The saved wait stays put.
export async function shiftRechecks({runtime, page, panel, refresh, snapshot, now, next, text, previousBuild}) {
 let {db} = runtime;
 const start = now - minute, due = start + 5 * minute, at = iso(start);
 const record = {id:'on-call:early:1:first', step:1, member:'first', state:'recorded', dueAt:at, recordedAt:iso(now - 30_000),
  sender:'none', outcome:'Notification recorded', contact:{id:'mail',type:'email',label:'Work',address:'first@example.test',countryCode:null},
  rule:{id:'first',contact:'mail',urgency:'high',delayMinutes:0}};
 const alert = {id:'early', source:'fixture', service:'retained', environment:'test', state:'active', events:[], owner:'first',
  suppressed:false, urgency:'high', onCall:{id:'on-call:early', state:'running', urgency:'high', incident:null, assignee:'first',
   step:1, startedAt:at, secondStepAt:iso(due), endsAt:iso(due + 5 * minute), endedAt:null, outcome:'Waiting', records:[record],
   policy:{service:'retained', revision:1, scheduleId:'retained', secondStep:'backup', primaryWaitSeconds:300, backupWaitSeconds:300}}};
 const primary = 'email:' + record.id;
 const delivery = (id, status, time, linked = alert.id) => db.prepare(`INSERT INTO oc_page_deliveries
   (id,alert,step,status,attempts,next_attempt,created_at,updated_at) VALUES(?,?,1,?,1,?,?,?)`).bind(id, linked, status, time, start, now);
 const lead = panel.locator('p').first().locator('strong');
 const row = label => panel.locator('dl div').filter({hasText:label});
 const viewport = page.viewportSize();
 await page.setViewportSize({width:390, height:844});
 await db.batch([
  db.prepare('INSERT INTO oc_alerts(id,ordinal,data) VALUES(?,1,?)').bind(alert.id, JSON.stringify(alert)),
  delivery(primary, 'failed', now - 30_000),
 ]);
 const before = await snapshot();
 const stored = await db.prepare(`SELECT a.data, d.alert, substr(d.id,instr(d.id,':')+1) AS record,
   strftime('%Y-%m-%dT%H:%M:%fZ',q.due_at) AS due FROM oc_page_deliveries d
   JOIN oc_on_call_due q ON q.alert=d.alert JOIN oc_alerts a ON a.id=d.alert WHERE d.id=? AND d.status='failed'`).bind(primary).first();
 const copy = JSON.parse(stored.data);
 assert.equal(stored.due, iso(next + 210_000));
 endStepWait({alerts:[copy]}, stored, next, {email:false, text});
 assert.equal(copy.onCall.secondStepAt, iso(next));
 const enter = async () => {
  await page.goto('/on-call');
  await page.getByRole('link',{name:'check the next scheduled run'}).click();
  await expect(lead).toBeInViewport({ratio:1});
 };
 await enter();
 await expect(lead).toContainText('1 alert may be checked again after a failed or skipped page.');
 const recheck = (await refresh(200)).scheduledContact;
 assert.deepEqual(recheck.alertChecks, {pending:1, dueNow:0, dueByNextMinute:0});
 assert.equal(recheck.pages.email.pending + recheck.pages.text.pending + recheck.responseEvents.pending, 0);
 assert.equal(recheck.pageRechecks, 1);
 assert.doesNotMatch(JSON.stringify(recheck), /first@example|on-call:early|retained/);
 await expect(lead).toContainText(text ? 'could page another responder early' : 'Paging is off');
 await expect(lead).not.toContainText('No waiting pages');
 await expect(row('Scheduled alert checks')).toContainText('1 later');
 assert.deepEqual(await snapshot(), before);
 assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
 const axe = await new AxeBuilder({page}).include('.readiness-scheduled').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
 assert.deepEqual(axe.violations.filter(v => ['serious','critical'].includes(v.impact)), []);

 // The optional comparison loads the two real builds on this same store.
 if (previousBuild) {
  for (const build of [previousBuild, 'dist']) {
   await page.goto('about:blank');
   await runtime.useBuild(build);
   db = runtime.db;
   await enter();
   const work = (await refresh(200)).scheduledContact;
   if (build === previousBuild) {
    await expect(lead).toHaveText('No waiting pages or response events are due by the next minute.');
    assert.deepEqual(work.alertChecks, recheck.alertChecks);
    assert.deepEqual(work.pages, recheck.pages);
    assert.deepEqual(work.responseEvents, recheck.responseEvents);
   } else {
    await expect(lead).toContainText('could page another responder early');
    assert.deepEqual(work, recheck);
   }
   assert.deepEqual(await snapshot(), before);
  }
  console.log('PASS parent and candidate on the same held alert, deadline, queues and audit. Only the candidate warns about the early recheck.');
 }

 // Same deadline, accepted primary. A separate skipped record in that step
 // cannot bring it forward either. Check both sides of the ten-minute cutoff.
 const setPrimary = (status, time, detail = null) => db.prepare('UPDATE oc_page_deliveries SET status=?,next_attempt=?,detail=? WHERE id=?')
  .bind(status, time, detail, primary).run();
 const count = async expected => assert.equal((await refresh(200)).scheduledContact.pageRechecks, expected);
 await setPrimary('sent', now);
 await count(0);
 await expect(lead).toHaveText('No waiting pages or response events are due by the next minute.');
 await delivery('sms:secondary','skipped',now).run();
 await count(0);
 for (const status of ['sending','retry']) {
  await setPrimary(status, now);
  await count(0);
 }
 for (const detail of [unknown.email + '. Later stopped', togetherDetail]) {
  await setPrimary('failed', now, detail);
  await count(0);
 }
 await setPrimary('failed', now);
 await count(1);
 await db.prepare("DELETE FROM oc_page_deliveries WHERE id='sms:secondary'").run();
 await setPrimary('skipped', next - 10 * minute);
 await count(1);
 await setPrimary('failed', next - 10 * minute - 1);
 await count(0);
 if (!text) {
  // Isolate the recheck read. The normal schedule and channel counts still work.
  await db.prepare('ALTER TABLE oc_page_deliveries RENAME COLUMN detail TO held_detail').run();
  try {
   const unreadable = await refresh(503);
   assert.equal(unreadable.complete, false);
   assert.equal(unreadable.scheduledContact.pageRechecks, null);
   assert.deepEqual(unreadable.scheduledContact.alertChecks, recheck.alertChecks);
   assert.deepEqual(unreadable.scheduledContact.pages, recheck.pages);
   await expect(lead).toContainText('Some queues are unknown.');
   await expect(panel).toContainText('Rechecks after failed or skipped pages are unknown');
  } finally {
   await db.prepare('ALTER TABLE oc_page_deliveries RENAME COLUMN held_detail TO detail').run();
  }
  await count(0);
 } else {
  await db.batch([
   delivery('email:orphan','failed',now,'no-check'),
   db.prepare(`WITH RECURSIVE past(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM past WHERE n<2048)
    INSERT INTO oc_page_deliveries(id,alert,step,status,next_attempt,created_at,updated_at)
    SELECT 'email:past:'||n,'early',1,'failed',?1,?1,?1 FROM past`).bind(now - 86_400_000),
   db.prepare(`WITH RECURSIVE past(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM past WHERE n<2048)
    INSERT INTO oc_api_outbox(id,ordinal,data)
    SELECT 'past:'||n,n,json_object('status',CASE WHEN n%2=0 THEN 'sent' ELSE 'terminal' END,'authorized',1,'due',?1) FROM past`).bind(at),
  ]);
  const history = (await refresh(200)).scheduledContact;
  assert.equal(history.pageRechecks, 0);
  assert.equal(history.responseEvents.pending, 0);
  assert.equal(history.sendingResponseEvents, 0);
  await expect(lead).toHaveText('No waiting pages or response events are due by the next minute.');
  await setPrimary('failed', now);
  await count(1);
  await db.batch([
   db.prepare("DELETE FROM oc_page_deliveries WHERE id GLOB 'email:past:*' OR id='email:orphan'"),
   db.prepare("DELETE FROM oc_api_outbox WHERE id GLOB 'past:*'"),
  ]);

  await setPrimary('sent', now);
  await retryTiming({db, delivery, refresh, snapshot, row, lead, at, now, next});
  await responseEvents({db, page, refresh, snapshot, row, lead, at, next});
 }
 await db.batch([db.prepare('DELETE FROM oc_page_deliveries WHERE id=?').bind(primary),db.prepare("DELETE FROM oc_alerts WHERE id='early'")]);
 await page.setViewportSize(viewport);
}

async function retryTiming({db, delivery, refresh, snapshot, row, lead, at, now, next}) {
 await db.batch([delivery('email:good','retry',now,'other'),delivery('sms:bad','retry','unknown','other')]);
 const malformed = await snapshot();
 const partial = await refresh(503);
 assert.equal(partial.complete, false);
 assert.equal(partial.scheduledContact.pages, null);
 assert.deepEqual(partial.scheduledContact.partialPages.email, {pending:1, dueNow:1, dueByNextMinute:1, withAttempts:1, sending:0, oldestWaitingAt:at});
 assert.equal(partial.scheduledContact.partialPages.text.dueNow, null);
 assert.equal(partial.scheduledContact.partialPages.text.dueByNextMinute, null);
 await expect(lead).toContainText('Text retry timing is unknown');
 await expect(row('Email pages')).toContainText('1 waiting · 1 due now · 1 with prior attempts');
 await expect(row('Owner texts')).toContainText('Retry timing unknown');
 await expect(row('Owner texts')).not.toContainText(/due now|later/);
 assert.deepEqual(await snapshot(), malformed);
 await db.prepare("UPDATE oc_page_deliveries SET next_attempt=CASE WHEN id='sms:bad' THEN ? ELSE 'unknown' END WHERE id IN ('email:good','sms:bad')").bind(next).run();
 const reversed = (await refresh(503)).scheduledContact.partialPages;
 assert.equal(reversed.email.dueNow, null);
 assert.equal(reversed.text.dueByNextMinute, 1);
 await expect(lead).toContainText('The next run may try owner texts. Email retry timing is unknown.');
 await expect(row('Owner texts')).toContainText('1 more by the next minute');
 await db.prepare("DELETE FROM oc_page_deliveries WHERE id IN ('email:good','sms:bad')").run();
}

async function responseEvents({db, page, refresh, snapshot, row, lead, at, next}) {
 const event = {id:'one',at,status:'queued',authorized:true,due:iso(next),attempts:0};
 await db.prepare("INSERT INTO oc_api_outbox(id,ordinal,data) VALUES('one',1,?)").bind(JSON.stringify(event)).run();
 const queued = (await refresh(200)).scheduledContact;
 assert.equal(queued.responseEvents.pending, 1);
 assert.equal(queued.sendingResponseEvents, 0);
 await expect(row('Authorized response events')).toContainText('1 queued');
 await expect(row('Authorized response events')).not.toContainText('marked sending');
 // Change only the retained row during a refresh. Either observation is
 // possible. The incoming operator must see exactly one event in total.
 const change = page.waitForRequest(req => new URL(req.url()).pathname === '/api/readiness')
  .then(() => db.prepare("UPDATE oc_api_outbox SET data=json_set(data,'$.status','sending') WHERE id='one'").run());
 const [during] = await Promise.all([refresh(200), change]);
 const {responseEvents, sendingResponseEvents} = during.scheduledContact;
 assert.equal(responseEvents.pending + sendingResponseEvents, 1);
 await expect(row('Authorized response events')).toContainText(responseEvents.pending ? '1 queued' : '1 marked sending');
 if (responseEvents.pending) await expect(row('Authorized response events')).not.toContainText('marked sending');
 const claimed = await snapshot();
 const sending = (await refresh(200)).scheduledContact;
 assert.equal(sending.responseEvents.pending, 0);
 assert.equal(sending.sendingResponseEvents, 1);
 await expect(row('Authorized response events')).toContainText('0 queued · 0 retryable · 1 marked sending, outcome unknown');
 await expect(lead).toContainText('A response event is unresolved.');
 assert.deepEqual(await snapshot(), claimed);
 // A broken due time is a separate uncertainty from the outstanding claim.
 await db.prepare("INSERT INTO oc_api_outbox(id,ordinal,data) VALUES('two',2,?)")
  .bind(JSON.stringify({...event, id:'two', due:'unknown'})).run();
 const partial = (await refresh(503)).scheduledContact;
 assert.equal(partial.responseEvents, null);
 assert.equal(partial.sendingResponseEvents, 1);
 await expect(row('Authorized response events')).toContainText('Unknown · 1 marked sending, outcome unknown');
 await db.prepare("DELETE FROM oc_api_outbox WHERE id IN ('one','two')").run();
}
