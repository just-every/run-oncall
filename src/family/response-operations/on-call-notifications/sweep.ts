import type {Bindings} from '../../../auth.server';
import {pagingMail} from '../../../mail.server.mjs';
import {textRelay} from '../../../paging/text-relay';
import {pagingSnapshot} from '../../../paging-store';
import {workspaceWrite} from '../../../workspace-store';
import {claimEmailPages, sendClaimedEmailPage} from './email';
import {closeInterruptedPages, resumePages, untoldPages, waitingPages} from './waiting';
import {dispatchPages, type Attempt, type Isolated} from './dispatch';
import {claimTextPages, sendClaimedTextPage} from './text';
import {tellOwnerMailIsSilent} from './mail-silent';
import {tellOwnerNobodyWasTold} from './nobody-told';
import {answersToCheck, checkAnswers} from './answered';
import {advanceOnCall, endStepWait, startOnCall, telling, type DuePage} from './model';
import {handOver} from './handover';
import {unheard} from './late-rule';
import {lapseQuiets} from '../../../quiet/model';
import {holdDue} from '../../../hold-due';
import {checkAnswerAt} from '../../../orchestration/outage';
import {lapseWindows} from '../window-end';
import {expirePageBudgets} from './budget';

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

/** The minute Cron advances saved rules and dispatches pages in due order for each person and alert, or outage. */
export async function sweepOnCall(db: D1Database, env: Bindings) {
  const at = Date.now(), mail = pagingMail(env), relay = textRelay(env), senders = {mail, relay};
  await closeInterruptedPages(db, senders, at);
  const [woken, waiting, untold] = await Promise.all([
    db.prepare('SELECT alert,due_at=julianday(?) AS answered FROM oc_on_call_due WHERE due_at<=julianday(?)').bind(checkAnswerAt, new Date(at).toISOString()).all<{alert: string; answered: number}>().then(read => read.results),
    waitingPages(db, senders),
    untoldPages(db, at),
  ]);
  const due = woken.map(row => row.alert), answered = new Set(woken.filter(row => row.answered).map(row => row.alert));
  // A text to the owner can be due while the waiting mails are not.
  if (!due.length && !untold.length && !waiting.some(row => row.next <= at || relay && row.id.startsWith('email:'))) return;
  await expirePageBudgets(db, at);

  const snapshot = await pagingSnapshot(db), state = snapshot.workspace;
  // A lost settlement reply belongs to its own page. Later pages still
  // run through their own checks; the failure is raised once the pass is done.
  const failures: unknown[] = [];
  const isolated: Isolated = async work => {
    try {await work();} catch (error) {failures.push(error);}
  };
  const attempts: Attempt[] = [];
  // Pages that waited for the mail service or the text relay join what this sweep claims. A sweep that lost its write leaves them waiting.
  let saved = true, wakes: ReturnType<typeof handOver>['wakes'] = [];
  if (due.length || untold.length) {
    const before = JSON.stringify(state.alerts), revision = state.revision;
    // An alert still open when its maintenance or quiet time ends pages now, before its due rules are collected.
    lapseWindows(state, new Set(due), at);
    lapseQuiets(state, new Set(due), at);
    const channels = {email: !!mail, text: !!relay};
    startOnCall(state, snapshot.archive.policies, snapshot.archive.schedules, at, channels);
    for (const page of untold) endStepWait(state, page, at, channels);
    const looks = await answersToCheck(db, state, new Set([...due, ...untold.map(page => page.alert)]), answered);
    const undecided = await checkAnswers(db, env, state, looks, snapshot.archive, at, channels);
    const next = advanceOnCall(state, snapshot.archive.schedules, at, channels, await unheard(db, state, new Set(due), channels));
    const handover = handOver(state, new Set(due), snapshot.archive.policies, snapshot.archive.schedules, at, channels), pages = [...next, ...handover.pages];
    // What becomes of an update is known after this sweep has sent it.
    const told = next.filter(({run}) => telling(run)).map(({alert}) => alert.id);
    wakes = [...handover.wakes, ...[...undecided, ...told].map(alert => ({alert, at: checkAnswerAt}))];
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
        ...texts.map(claim => ({id: claim.id, page: claim.page, statement: claim.statement, send: () => sendClaimedTextPage(db, env, relay!, claim)})),
      ];
      const results = await db.batch([...writes, ...claims.map(claim => claim.statement)]);
      saved = results[0].meta.changes === 1;
      if (saved) attempts.push(...claims.filter((_, index) => results[writes.length + index].meta.changes === 1));
    }
  }
  if (saved) attempts.push(...await resumePages(db, env, senders, state, waiting, at));
  await dispatchPages(db, env, state, attempts, at, isolated);
  if (relay) {
    if (mail) await isolated(() => tellOwnerMailIsSilent(db, env, relay, state, at));
    if (saved) await isolated(async () => {wakes.push(...await tellOwnerNobodyWasTold(db, env, relay, state, at));});
  }
  if ((due.length || wakes.length) && saved) await wakeAgain(db, due, [...holdDue(state, at).filter(hold => due.includes(hold.alert)), ...wakes], at);
  if (failures.length) throw new AggregateError(failures, 'On-call page settlement failed');
}
