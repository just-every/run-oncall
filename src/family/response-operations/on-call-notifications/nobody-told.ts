import type {Bindings} from '../../../auth.server';
import {reachedWords, unreached} from '../../../paging/nobody-reached';
import type {TextRelay} from '../../../paging/text-relay';
import {liveQuiet} from '../../../quiet/model';
import type {State} from '../domain';
import {alertTitle, lastNotice, minute, textOwner} from './owner-text';

const kind = 'nobody-told', hour = 60 * minute;
/** What ended longer ago is no news. It also keeps an update from texting about alerts of last week. */
const news = 2 * hour;

/** Texts the installation owner that an escalation ended and nobody could be told, at most once an hour. A low-urgency alert
 * that nobody has a rule for is left out: nobody asked to hear of it. What still waits for the mail service is told as such.
 * Returns when to look again at the alerts whose notice has to wait. */
export async function tellOwnerNobodyWasTold(db: D1Database, env: Bindings, relay: TextRelay, state: State, at: number): Promise<{alert: string; at: string}[]> {
  // A page is given up after a day, long after its escalation ended.
  const ended = state.alerts.filter(alert => alert.onCall?.endedAt && Date.parse(alert.onCall.endedAt) >= at - 25 * hour && !liveQuiet(state, alert, at));
  if (!ended.length) return [];
  const recent = (await unreached(db, state, ended)).filter(row => !row.waits && row.since >= at - news && (row.tried || row.alert.onCall!.urgency === 'high'));
  if (!recent.length) return [];
  const last = await lastNotice(db, kind) ?? 0, rows = recent.filter(row => row.since > last);
  if (!rows.length) return [];
  const open = last + hour > at ? last + hour : at + 10 * minute, count = rows.length;
  if (last + hour <= at && await textOwner(db, env, relay, at, {kind, since: last + 1, newest: Math.max(...rows.map(row => row.since)), alert: rows[0].alert,
    words: `${reachedWords(rows.every(row => row.perhaps))} about ${count === 1 ? '1 open alert' : count + ' open alerts'}, and Oncall sends no more pages. First: ${alertTitle(state, rows[0].alert)}`,
    // Whatever was saved since this sweep read the alerts may have been the answer. Then the next look decides.
    still: {sql: 'EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)', values: [state.revision]}}) && (await lastNotice(db, kind) ?? 0) > last) return [];
  return rows.filter(row => row.since >= open - news).map(row => ({alert: row.alert.id, at: new Date(open).toISOString()}));
}
