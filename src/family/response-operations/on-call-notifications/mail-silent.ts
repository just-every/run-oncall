import type {Bindings} from '../../../auth.server';
import type {TextRelay} from '../../../paging/text-relay';
import type {State} from '../domain';
import {refused} from './email';
import {alertTitle, minute, textOwner} from './owner-text';

// Pages that mail has not taken: waiting for more than one sweep, or refused just now while nobody has answered.
const unsent = `SELECT d.alert,d.created_at AS at FROM oc_page_deliveries d WHERE d.id GLOB 'email:*' AND d.revoked=0 AND (
    d.status='retry' AND d.created_at<=?
    OR d.status='failed' AND d.detail GLOB '${refused}*' AND d.updated_at>=?
      AND EXISTS(SELECT 1 FROM oc_alerts a WHERE a.id=d.alert AND json_extract(a.data,'$.onCall.state')='running'))
  ORDER BY d.created_at,d.rowid`;

/** Texts the installation owner that mail is not working, once for each time it stops and at most once an hour. */
export async function tellOwnerMailIsSilent(db: D1Database, env: Bindings, relay: TextRelay, state: State, at: number) {
  const since = [at - minute, at] as const;
  const pages = (await db.prepare(unsent).bind(...since).all<{alert: string; at: number}>()).results;
  const alert = state.alerts.find(alert => alert.id === pages[0]?.alert);
  if (!alert?.onCall) return;
  await textOwner(db, env, relay, at, {kind: 'mail-silent', alert, since: Math.min(pages[0].at, at - 60 * minute),
    words: `Mail is not working: ${pages.length === 1 ? '1 page was' : pages.length + ' pages were'} not sent. First: ${alertTitle(state, alert)}`,
    still: {sql: `EXISTS(${unsent})`, values: [...since]}});
}
