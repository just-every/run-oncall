import {outageOf, outages} from '../../../orchestration/outage.ts';
import {unknownOutcome} from '../../../paging/deliveries.ts';
import type {Alert, State} from '../domain.ts';
import {currentRecord} from './epoch.ts';
import {namesToo, told} from './together.ts';

type Row = {alert: string; record: string; status: string; detail: string | null; at: number; updated: number; perhaps: number};
export type Untold = {alert: Alert; pages: Row[]};

/** Which of these alerts no message has named to anybody since their escalation began, with the pages that did not go out.
 * An alert named in the page of its outage has reached that person. */
export async function untold(db: D1Database, state: State, alerts: Alert[]): Promise<Untold[]> {
  if (!alerts.length) return [];
  const all = outages(state), ids = new Set(alerts.flatMap(alert => [alert.id, ...outageOf(all, alert)?.map(down => down.alert.id) ?? []]));
  const {results} = await db.prepare(`SELECT alert,substr(id,instr(id,':')+1) AS record,status,detail,next_attempt AS at,updated_at AS updated,${unknownOutcome} AS perhaps
    FROM oc_page_deliveries WHERE alert IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...ids])).all<Row>();
  const rows = new Map<string, Row[]>();
  for (const row of results) rows.set(row.alert, [...rows.get(row.alert) ?? [], row]);
  return alerts.flatMap(alert => {
    // Pages from before the escalation began again say nothing about this one.
    const run = alert.onCall!, pages = (rows.get(alert.id) ?? []).filter(row => currentRecord(run, {id: row.record})), outage = outageOf(all, alert);
    if (pages.some(row => row.status === 'sent' || row.status === 'sending' || told.includes(row.detail))) return [];
    if (outage?.some(down => down.alert !== alert && rows.get(down.alert.id)?.some(row => row.at >= Date.parse(run.startedAt) && namesToo(row, outage, alert)))) return [];
    return [{alert, pages}];
  });
}
