import type {Bindings} from '../../../auth.server';
import {pagingMail} from '../../../mail.server.mjs';
import {textRelay} from '../../../paging/text-relay';
import {pagingSnapshot} from '../../../paging-store';
import {workspaceWrite} from '../../../workspace-store';
import {claimEmailPages, closeInterruptedEmailPages, heldEmailPages, holdEmailPages, resumeEmailPages, sendClaimedEmailPage, skipPages, type Outcome} from './email';
import {claimTextPages, closeInterruptedTextPages, dueTextRetries, retryTextPages, sendClaimedTextPage} from './text';
import {tellOwnerMailIsSilent} from './mail-silent';
import {advanceOnCall, startOnCall, type DuePage} from './model';
import {handOver} from './handover';
import {lapseQuiets} from '../../../quiet/model';
import {holdDue} from '../../../hold-due';
import {lapseWindows} from '../window-end';
import {expirePageBudgets} from './budget';
import {choose, queues, recipient, sentFor, togetherDetail, waitedDetail} from './together';

const patience = 60_000;
type Isolated = (work: () => Promise<void>) => Promise<void>;
type Attempt = {id: string; page: DuePage; held?: boolean; send: (tell: boolean) => Promise<Outcome>};

/** Each message waits for the result of the one before it, so a page that failed never spares the next one.
 * A slow provider must not hold the others back: after a minute each person's pages go out by themselves. */
async function dispatch(db: D1Database, env: Bindings, {outage, attempts}: ReturnType<typeof queues<Attempt>>[number], at: number, isolated: Isolated) {
  const waited = new Set(attempts.filter(attempt => attempt.held).map(({page}) => recipient(page)));
  const paged = new Set<string>(), silent = new Set<string>(), known: string[] = [], together: string[] = [], hold: string[] = [];
  const send = async (list: Attempt[], until: number) => {
    let sent = outage ? await sentFor(db, outage) : [];
    while (list.length && Date.now() < until) {
      const attempt = list.shift()!, who = recipient(attempt.page);
      // Asked once in each sweep. The rest for this person wait as well, so an answer in between cannot send them side by side.
      if (silent.has(who)) {if (!attempt.held) hold.push(attempt.id); continue;}
      if (waited.has(who) && paged.has(who)) {together.push(attempt.id); continue;}
      const choice = outage ? choose(outage, attempt.page, sent, at) : {send: 'page'};
      if (choice.send === 'nothing') {known.push(attempt.id); continue;}
      await isolated(async () => {
        const outcome = await attempt.send(choice.send === 'tell');
        if (outcome === 'held') silent.add(who);
        if (outcome === 'sent' && choice.send === 'page') paged.add(who);
      });
      if (outage) sent = await sentFor(db, outage);
    }
  };
  await send(attempts, at + patience);
  await Promise.all([...new Set(attempts.map(({page}) => recipient(page)))].map(who => send(attempts.filter(({page}) => recipient(page) === who), Infinity)));
  await skipPages(db, known, togetherDetail, at);
  await skipPages(db, together, waitedDetail, at);
  if (hold.length) await holdEmailPages(env, hold);
}

/** When to look at these alerts again: at the next step of a running escalation, when something that holds an alert ends,
 * or when the rota changes hands. An alert with nothing ahead leaves the index. A row that another write moved stays. */
async function wakeAgain(db: D1Database, due: string[], ahead: {alert: string; at: string}[], at: number) {
  const now = new Date(at).toISOString(), first = new Map<string, string>();
  for (const wake of ahead) if (!first.has(wake.alert) || wake.at < first.get(wake.alert)!) first.set(wake.alert, wake.at);
  const running = `EXISTS(SELECT 1 FROM oc_alerts a WHERE a.id=oc_on_call_due.alert AND json_extract(a.data,'$.onCall.state')='running')`;
  await db.batch([
    db.prepare(`UPDATE oc_on_call_due SET due_at=(SELECT r.due_at FROM oc_on_call_due_rows r WHERE r.alert=oc_on_call_due.alert)
      WHERE alert IN (SELECT value FROM json_each(?)) AND due_at<=julianday(?) AND ${running}`).bind(JSON.stringify(due), now),
    db.prepare(`INSERT INTO oc_on_call_due(alert,due_at) SELECT json_extract(value,'$.alert'),julianday(json_extract(value,'$.at')) FROM json_each(?) WHERE 1
      ON CONFLICT(alert) DO UPDATE SET due_at=CASE WHEN due_at<=julianday(?) THEN excluded.due_at ELSE min(due_at,excluded.due_at) END`)
      .bind(JSON.stringify([...first].map(([alert, at]) => ({alert, at}))), now),
    db.prepare(`DELETE FROM oc_on_call_due WHERE alert IN (SELECT value FROM json_each(?)) AND due_at<=julianday(?) AND NOT ${running}`)
      .bind(JSON.stringify(due.filter(alert => !first.has(alert))), now),
  ]);
}

/** The minute Cron advances saved rules and dispatches pages in due order for each alert, or each outage. */
export async function sweepOnCall(db: D1Database, env: Bindings) {
  const at = Date.now(), mail = pagingMail(env), relay = textRelay(env);
  if (mail) await closeInterruptedEmailPages(db, at);
  if (relay) await closeInterruptedTextPages(db, at);
  const [due, retries, held] = await Promise.all([
    db.prepare('SELECT alert FROM oc_on_call_due WHERE due_at<=julianday(?)').bind(new Date(at).toISOString()).all<{alert: string}>().then(read => read.results.map(row => row.alert)),
    dueTextRetries(db, at),
    mail ? heldEmailPages(db) : [],
  ]);
  if (!due.length && !retries.length && !held.length) return;
  await expirePageBudgets(db, at);

  const snapshot = await pagingSnapshot(db), state = snapshot.workspace;
  // A lost settlement reply belongs to its own page. Later pages and retries still
  // run through their own checks; the failure is raised once the pass is done.
  const failures: unknown[] = [];
  const isolated: Isolated = async work => {
    try {await work();} catch (error) {failures.push(error);}
  };
  const attempts: Attempt[] = [];
  // Pages that waited for the mail service join what this sweep claims. A sweep that lost its write leaves them waiting.
  let saved = true, wakes: ReturnType<typeof handOver>['wakes'] = [];
  if (due.length) {
    const before = JSON.stringify(state.alerts), revision = state.revision;
    // An alert still open when its maintenance or quiet time ends pages now, before its due rules are collected.
    lapseWindows(state, new Set(due), at);
    lapseQuiets(state, new Set(due), at);
    const channels = {email: !!mail, text: !!relay};
    startOnCall(state, snapshot.archive.policies, snapshot.archive.schedules, at, channels);
    const next = advanceOnCall(state, snapshot.archive.schedules, at, channels);
    const handover = handOver(state, new Set(due), snapshot.archive.policies, snapshot.archive.schedules, at, channels), pages = [...next, ...handover.pages];
    wakes = handover.wakes;
    if (before !== JSON.stringify(state.alerts)) {
      const token = crypto.randomUUID();
      const writes = workspaceWrite(db, state, revision, {sql: 'EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)', values: [snapshot.revision]}, token, true);
      const email = mail ? pages.filter(page => page.record.contact?.type === 'email') : [];
      const text = relay ? pages.filter(page => page.record.contact?.type === 'sms') : [];
      const [emails, texts] = await Promise.all([
        mail ? claimEmailPages(db, env, mail, state, email, token, at) : [],
        relay ? claimTextPages(db, env, state, text, token, at) : [],
      ]);
      const claims: (Attempt & {statement: D1PreparedStatement})[] = [
        ...emails.map(claim => ({id: claim.id, page: claim.page, statement: claim.statement, send: (tell: boolean) => sendClaimedEmailPage(db, env, mail!, claim, tell)})),
        ...texts.map(claim => ({id: claim.id, page: claim.page, statement: claim.statement, send: async (): Promise<Outcome> => {await sendClaimedTextPage(db, env, relay!, claim); return 'ended';}})),
      ];
      const results = await db.batch([...writes, ...claims.map(claim => claim.statement)]);
      saved = results[0].meta.changes === 1;
      if (saved) attempts.push(...claims.filter((_, index) => results[writes.length + index].meta.changes === 1));
    }
  }
  if (mail && saved) attempts.push(...await resumeEmailPages(db, env, mail, state, held, at));
  await Promise.all(queues(state, attempts, at).map(queue => dispatch(db, env, queue, at, isolated)));
  if (due.length && saved) await wakeAgain(db, due, [...holdDue(state, at).filter(hold => due.includes(hold.alert)), ...wakes], at);
  await retryTextPages(db, env, relay, state, retries, at, isolated);
  if (mail && relay) await isolated(() => tellOwnerMailIsSilent(db, env, relay, state, at));
  if (failures.length) throw new AggregateError(failures, 'On-call page settlement failed');
}
