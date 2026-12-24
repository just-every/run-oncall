import type {Bindings} from '../../../auth.server';
import {outageOf, outages} from '../../../orchestration/outage';
import type {TextRelay} from '../../../paging/text-relay';
import {liveQuiet} from '../../../quiet/model';
import type {Alert, State} from '../domain';
import {refused} from './email';
import {telling} from './model';
import {alertTitle, minute, notices, textOwner} from './owner-text';

const kind = 'mail-silent', hour = 60 * minute, day = 24 * hour;
// Pages that mail has not taken: waiting for more than one sweep, or refused just now while nobody has answered.
// A hold leaves the waiting page until that is due again, but the owner has no more to do about it.
const unsent = `SELECT d.alert,d.status,d.created_at AS at FROM oc_page_deliveries d JOIN oc_alerts a ON a.id=d.alert WHERE d.id GLOB 'email:*' AND d.revoked=0 AND (
    d.status='retry' AND d.created_at<=? AND json_extract(a.data,'$.onCall.state') IN ('running','completed')
    OR d.status='failed' AND d.detail GLOB '${refused}*' AND d.updated_at>=? AND json_extract(a.data,'$.onCall.state')='running')
  ORDER BY d.created_at,d.rowid`;

type Unsent = {alert: string; status: string; at: number};
/** Alerts nobody has answered whose page still waits for mail, the longest first. Left out is one the owner was paged for by
 * text: that text is the owner's news of it, and another about the same trouble would only be a second one. */
async function unheard(db: D1Database, state: State, pages: Unsent[]) {
  const waiting = [...new Set(pages.filter(page => page.status === 'retry').map(page => page.alert))];
  const texted = (await db.prepare(`SELECT DISTINCT alert FROM oc_page_deliveries WHERE id GLOB 'sms:*' AND status='sent' AND alert IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(waiting)).all<{alert: string}>()).results.map(row => row.alert);
  return waiting.flatMap(id => state.alerts.find(alert => alert.id === id && !texted.includes(id) && alert.onCall && !telling(alert.onCall)) ?? []);
}

/** The first urgent alert that waits and that the last text did not count: another trouble, not one more alert of the same outage. */
function news(state: State, waiting: Alert[], pages: Unsent[], last: number) {
  const counted = new Set(pages.filter(page => page.at <= last - minute).map(page => page.alert)), all = outages(state);
  return waiting.find(alert => alert.onCall!.urgency === 'high' && !counted.has(alert.id) && !outageOf(all, alert)?.some(down => counted.has(down.alert.id)));
}

/** Texts the installation owner that mail is not working, and again after 5 and after 10 minutes while pages still wait:
 * one text can be slept through. A silence lasts until mail takes a page. The next one within the hour brings no text of
 * its own, but an urgent alert that came after the last text does, once. */
export async function tellOwnerMailIsSilent(db: D1Database, env: Bindings, relay: TextRelay, state: State, at: number) {
  const since = [at - minute, at] as const;
  const held = new Set(state.alerts.filter(alert => liveQuiet(state, alert, at)?.mode === 'hold').map(alert => alert.id));
  const pages = (await db.prepare(unsent).bind(...since).all<Unsent>()).results.filter(page => !held.has(page.alert));
  const oldest = state.alerts.find(alert => alert.id === pages[0]?.alert);
  if (!oldest?.onCall) return;
  const words = (label: string, alert: Alert) => `Mail is not working: ${pages.length === 1 ? '1 page was' : pages.length + ' pages were'} not sent. ${label}: ${alertTitle(state, alert)}`;
  const from = Math.min(pages[0].at, at - hour);
  const newest = Math.max(...[...new Set(pages.map(page => page.alert))].map(id => pages.find(page => page.alert === id)!.at));
  const worked = await db.prepare("SELECT max(updated_at) AS at FROM oc_page_deliveries WHERE id GLOB 'email:*' AND status='sent'").first<number>('at') ?? 0;
  const texts = await notices(db, kind, Math.min(from, Math.max(worked, at - day))), last = texts.at(-1);
  if (!last || last.made < from) {
    await textOwner(db, env, relay, at, {kind, alert: oldest, since: from, newest, words: words('First', oldest), still: {sql: `EXISTS(${unsent})`, values: [...since]}});
    return;
  }
  const waiting = await unheard(db, state, pages), fresh = news(state, waiting, pages, last.at);
  const silence = texts.filter(text => text.made >= worked), known = texts.filter(text => text.made >= from);
  // Whether a text arrived is not always known. Then no other follows by itself.
  const again = silence.length < 3 && known.every(text => text.made >= worked && text.status === 'sent');
  const alert = fresh ?? waiting[0];
  if (!alert || !again && !fresh) return;
  // Half a minute short of five, because sweeps do not start on the exact second.
  await textOwner(db, env, relay, at, {kind, alert, since: last.made + 1, newest, gap: again ? 4.5 * minute : 10 * minute, words: words(fresh ? 'New' : 'First', alert),
    still: {sql: `EXISTS(SELECT 1 FROM (${unsent}) WHERE status='retry' AND alert IN (SELECT value FROM json_each(?)))`, values: [...since, JSON.stringify(waiting.map(alert => alert.id))]}});
}
