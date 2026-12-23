import type {Bindings} from '../auth.server';
import type {Alert, State} from '../family/response-operations/domain';
import {stopReason, telling} from '../family/response-operations/on-call-notifications/model';
import {told} from '../family/response-operations/on-call-notifications/together';
import {currentRecord} from '../family/response-operations/on-call-notifications/epoch';
import {pagingInputs} from './channels';
import {unknownOutcome} from './deliveries';

export type NobodyReached = {alert: string; message: string};
/** Alerts still waiting for somebody although their escalation ended and no sender took a page for them.
 * An alert named in the page of its outage has reached that person. */
export async function nobodyReached(env: Bindings, state: State, alerts: Alert[]): Promise<NobodyReached[]> {
  const {email, text} = pagingInputs(env);
  const ended = email || text ? alerts.filter(alert => alert.onCall?.state === 'completed' && !telling(alert.onCall) && !stopReason(state, alert)) : [];
  if (!ended.length) return [];
  const {results} = await env.DB.prepare(`SELECT alert,substr(id,instr(id,':')+1) AS record,status,detail,${unknownOutcome} AS perhaps
    FROM oc_page_deliveries WHERE alert IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ended.map(alert => alert.id)))
    .all<{alert: string; record: string; status: string; detail: string | null; perhaps: number}>();
  const pages = new Map<string, typeof results>();
  for (const page of results) pages.set(page.alert, [...pages.get(page.alert) ?? [], page]);
  return ended.flatMap(alert => {
    // Pages from before the escalation began again say nothing about this one.
    const own = (pages.get(alert.id) ?? []).filter(page => currentRecord(alert.onCall!, {id: page.record}));
    if (own.some(page => page.status === 'sent' || page.status === 'sending' || told.includes(page.detail!))) return [];
    const known = own.some(page => page.perhaps) ? 'Nobody is known to have been reached' : 'Nobody was reached';
    return [{alert: alert.id, message: `${known}. The escalation ended, and ${own.some(page => page.status === 'retry') ? 'Oncall still tries to send the page' : 'Oncall sends no more pages'}.`}];
  });
}
