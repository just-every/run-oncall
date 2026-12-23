import type {Bindings} from '../auth.server';
import type {Alert, State} from '../family/response-operations/domain';
import {stopReason, telling} from '../family/response-operations/on-call-notifications/model';
import {untold} from '../family/response-operations/on-call-notifications/untold';
import {pagingInputs} from './channels';

/** An alert nobody was told of. `tried`: somebody had a rule for it. `perhaps`: a page may have arrived. `waits`: Oncall
 * still tries to send one. `since`: when the last of it was over. */
export type Unreached = {alert: Alert; tried: boolean; perhaps: boolean; waits: boolean; since: number};
/** Alerts still waiting for somebody although their escalation ended and no sender took a page for them. */
export async function unreached(db: D1Database, state: State, alerts: Alert[]): Promise<Unreached[]> {
  const ended = alerts.filter(alert => alert.onCall?.state === 'completed' && !telling(alert.onCall) && !stopReason(state, alert));
  return (await untold(db, state, ended)).map(({alert, pages}) => ({alert, tried: !!pages.length, perhaps: pages.some(page => page.perhaps),
    waits: pages.some(page => page.status === 'retry'), since: Math.max(Date.parse(alert.onCall!.endedAt!), ...pages.map(page => page.updated))}));
}

export const reachedWords = (perhaps: boolean) => perhaps ? 'Nobody is known to have been reached' : 'Nobody was reached';
export type NobodyReached = {alert: string; message: string};
export async function nobodyReached(env: Bindings, state: State, alerts: Alert[]): Promise<NobodyReached[]> {
  const {email, text} = pagingInputs(env);
  return !email && !text ? [] : (await unreached(env.DB, state, alerts)).map(row => ({alert: row.alert.id,
    message: `${reachedWords(row.perhaps)}. The escalation ended, and ${row.waits ? 'Oncall still tries to send the page' : 'Oncall sends no more pages'}.`}));
}
