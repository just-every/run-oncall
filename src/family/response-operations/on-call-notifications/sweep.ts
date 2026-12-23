import type {Bindings} from '../../../auth.server';
import {pagingMail} from '../../../mail.server.mjs';
import {textRelay} from '../../../paging/text-relay';
import {pagingSnapshot} from '../../../paging-store';
import {workspaceWrite} from '../../../workspace-store';
import {claimEmailPages, closeInterruptedEmailPages, heldEmailPages, holdEmailPages, resumeEmailPages, sendClaimedEmailPage, skipPages, type Outcome} from './email';
import {claimTextPages, closeInterruptedTextPages, dueTextRetries, retryTextPages, sendClaimedTextPage} from './text';
import {tellOwnerMailIsSilent} from './mail-silent';
import {advanceOnCall, startOnCall, type DuePage} from './model';
import {lapseQuiets, problemQuiets} from '../../../quiet/model';
import {holdDue} from '../../../hold-due';
import {heldByWindow} from '../imported-window';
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
  let saved = true;
  if (due.length) {
    const before = JSON.stringify(state.alerts), revision = state.revision;
    // An alert still open when its maintenance or quiet time ends pages now, before its due rules are collected.
    lapseWindows(state, new Set(due), at);
    lapseQuiets(state, new Set(due), at);
    const channels = {email: !!mail, text: !!relay};
    startOnCall(state, snapshot.archive.policies, snapshot.archive.schedules, at, channels);
    const pages = advanceOnCall(state, snapshot.archive.schedules, at, channels);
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
  if (due.length && saved) {
    // A quiet or maintenance that ended with nothing left to page has no run to clear its index row.
    const idle = state.alerts.filter(alert => due.includes(alert.id) && alert.onCall?.state !== 'running' &&
      (problemQuiets(state, alert).length || state.events.some(event => alert.events.includes(event.id) && heldByWindow(event)))).map(alert => alert.id);
    // One that something else still holds waits for that end.
    const later = holdDue(state, at).filter(hold => idle.includes(hold.alert));
    if (later.length) await db.prepare(`UPDATE oc_on_call_due SET due_at=(SELECT julianday(json_extract(value,'$.at')) FROM json_each(?1) WHERE json_extract(value,'$.alert')=oc_on_call_due.alert)
      WHERE alert IN (SELECT json_extract(value,'$.alert') FROM json_each(?1)) AND due_at<=julianday(?2)`).bind(JSON.stringify(later), new Date(at).toISOString()).run();
    if (idle.length) await db.prepare(`DELETE FROM oc_on_call_due WHERE alert IN (SELECT value FROM json_each(?)) AND due_at<=julianday(?)
      AND NOT EXISTS(SELECT 1 FROM oc_alerts a WHERE a.id=oc_on_call_due.alert AND json_extract(a.data,'$.onCall.state')='running')`)
      .bind(JSON.stringify(idle), new Date(at).toISOString()).run();
  }
  await retryTextPages(db, env, relay, state, retries, at, isolated);
  if (mail && relay) await isolated(() => tellOwnerMailIsSilent(db, env, relay, state, at));
  if (failures.length) throw new AggregateError(failures, 'On-call page settlement failed');
}
