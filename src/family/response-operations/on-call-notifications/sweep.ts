import type {Bindings} from '../../../auth.server';
import {pagingMail} from '../../../mail.server.mjs';
import {textRelay} from '../../../paging/text-relay';
import {pagingSnapshot} from '../../../paging-store';
import {workspaceWrite} from '../../../workspace-store';
import {claimEmailPages, closeInterruptedEmailPages, dueEmailChecks, recheckEmailPages, sendClaimedEmailPage} from './email';
import {claimTextPages, closeInterruptedTextPages, dueTextRetries, retryTextPages, sendClaimedTextPage} from './text';
import {advanceOnCall, startOnCall, type DuePage} from './model';
import {lapseQuiets, problemQuiets} from '../../../quiet/model';
import {holdDue} from '../../../hold-due';
import {heldByWindow} from '../imported-window';
import {lapseWindows} from '../window-end';
import {expirePageBudgets} from './budget';
import {choose, queues, sentFor, togetherDetail} from './together';

const patience = 60_000;

/** The minute Cron advances saved rules and dispatches pages in due order for each alert, or each outage. */
export async function sweepOnCall(db: D1Database, env: Bindings) {
  const at = Date.now(), mail = pagingMail(env), relay = textRelay(env);
  if (mail) await closeInterruptedEmailPages(db, at);
  if (relay) await closeInterruptedTextPages(db, at);
  const [due, retries, checks] = await Promise.all([
    db.prepare('SELECT alert FROM oc_on_call_due WHERE due_at<=julianday(?)').bind(new Date(at).toISOString()).all<{alert: string}>().then(read => read.results.map(row => row.alert)),
    dueTextRetries(db, at),
    mail ? dueEmailChecks(db, at) : [],
  ]);
  if (!due.length && !retries.length && !checks.length) return;
  await expirePageBudgets(db, at);

  const snapshot = await pagingSnapshot(db), state = snapshot.workspace;
  // A lost settlement reply belongs to its own page. Later pages and retries still
  // run through their own checks; the failure is raised once the pass is done.
  const failures: unknown[] = [];
  const isolated = async (work: () => Promise<void>) => {
    try {await work();} catch (error) {failures.push(error);}
  };
  if (due.length) {
    let saved = true;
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
      const attempts: {id: string; page: DuePage; statement: D1PreparedStatement; send: (tell: boolean) => Promise<void>}[] = [
        ...emails.map(claim => ({id: claim.id, page: claim.page, statement: claim.statement, send: (tell: boolean) => sendClaimedEmailPage(db, env, mail!, claim, tell)})),
        ...texts.map(claim => ({id: claim.id, page: claim.page, statement: claim.statement, send: () => sendClaimedTextPage(db, env, relay!, claim)})),
      ];
      const results = await db.batch([...writes, ...attempts.map(attempt => attempt.statement)]);
      saved = results[0].meta.changes === 1;
      if (saved) {
        const claimed = attempts.filter((_, index) => results[writes.length + index].meta.changes === 1);
        await Promise.all(queues(state, claimed, at).map(async ({outage, attempts}) => {
          if (!outage) {
            for (const attempt of attempts) await isolated(() => attempt.send(false));
            return;
          }
          // Each message waits for the result of the one before it, so a page that failed never spares the next one.
          // A slow provider must not hold the rest back: after a minute they all go out.
          let sent = await sentFor(db, outage);
          const known: string[] = [];
          const next = async (attempt: typeof attempts[number]) => {
            const choice = choose(outage, attempt.page, sent, at);
            if (choice.send === 'nothing') known.push(attempt.id);
            else await isolated(() => attempt.send(choice.send === 'tell'));
            return choice.send !== 'nothing';
          };
          while (attempts.length && Date.now() - at < patience) if (await next(attempts.shift()!)) sent = await sentFor(db, outage);
          await Promise.all(attempts.map(next));
          if (known.length) await db.prepare(`UPDATE oc_page_deliveries SET status='skipped',attempts=0,detail=?,updated_at=?
            WHERE status='sending' AND id IN (SELECT value FROM json_each(?))`).bind(togetherDetail, at, JSON.stringify(known)).run();
        }));
      }
    }
    // A quiet or maintenance that ended with nothing left to page has no run to clear its index row.
    const idle = state.alerts.filter(alert => due.includes(alert.id) && alert.onCall?.state !== 'running' &&
      (problemQuiets(state, alert).length || state.events.some(event => alert.events.includes(event.id) && heldByWindow(event)))).map(alert => alert.id);
    // One that something else still holds waits for that end.
    const later = holdDue(state, at).filter(hold => idle.includes(hold.alert));
    if (saved && later.length) await db.prepare(`UPDATE oc_on_call_due SET due_at=(SELECT julianday(json_extract(value,'$.at')) FROM json_each(?1) WHERE json_extract(value,'$.alert')=oc_on_call_due.alert)
      WHERE alert IN (SELECT json_extract(value,'$.alert') FROM json_each(?1)) AND due_at<=julianday(?2)`).bind(JSON.stringify(later), new Date(at).toISOString()).run();
    if (saved && idle.length) await db.prepare(`DELETE FROM oc_on_call_due WHERE alert IN (SELECT value FROM json_each(?)) AND due_at<=julianday(?)
      AND NOT EXISTS(SELECT 1 FROM oc_alerts a WHERE a.id=oc_on_call_due.alert AND json_extract(a.data,'$.onCall.state')='running')`)
      .bind(JSON.stringify(idle), new Date(at).toISOString()).run();
  }
  if (mail) await recheckEmailPages(db, env, mail, state, checks, at, isolated);
  await retryTextPages(db, env, relay, state, retries, at, isolated);
  if (failures.length) throw new AggregateError(failures, 'On-call page settlement failed');
}
