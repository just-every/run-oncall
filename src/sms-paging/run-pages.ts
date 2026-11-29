import type {Bindings} from '../auth.server';
import {deliveryColumns, type Delivery} from './deliveries';
import {smsPaging} from './state';
import {pagingEnabled, pagingSender} from './words';

type RunView = {alert: string; policy: {scheduleId: string}; records: {id: string; person: {name: string} | null}[]};
export type RunPage = Delivery & {channel: 'email' | 'sms'};

/** Read the installation-local receipts beside the durable escalation record. */
export async function withPages<R extends RunView>(db: D1Database, env: Bindings, view: {runs: R[]}) {
  const [state, rows] = await Promise.all([
    smsPaging(db, env),
    db.prepare(`SELECT ${deliveryColumns} FROM oc_page_deliveries WHERE alert IN (SELECT value FROM json_each(?)) ORDER BY created_at,id`).bind(JSON.stringify(view.runs.map(run => run.alert))).all<Delivery>(),
  ]);
  const sender = pagingSender(state);
  const pages = new Map<string, RunPage[]>();
  for (const row of rows.results) {
    const channel = row.id.startsWith('email:') ? 'email' : 'sms';
    pages.set(row.alert!, [...pages.get(row.alert!) ?? [], {...row, channel}]);
  }
  return {sender, runs: view.runs.map(run => {
    const names = new Map(run.records.map(record => ['email:' + record.id, record.person?.name]));
    const deliveries = (pages.get(run.alert) ?? []).map(page => page.detail === 'owner-only mail'
      ? {...page, detail: `owner-only mail: not sent to ${names.get(page.id) ?? 'unknown member'}`}
      : page);
    return {...run, sender, paging: pagingEnabled(state, run.policy.scheduleId) ? 'on' : sender === 'none' ? 'not-configured' : 'off', pages: deliveries};
  })};
}
