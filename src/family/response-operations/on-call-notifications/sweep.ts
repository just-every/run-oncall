import type {Bindings} from '../../../auth.server';
import {pagingMail} from '../../../mail.server.mjs';
import {pagingSnapshot} from '../../../paging-store';
import {workspaceWrite} from '../../../workspace-store';
import {claimEmailPages, closeInterruptedEmailPages, sendClaimedEmailPages} from './email';
import {advanceOnCall} from './model';

/** The minute Cron advances notification runs and delivers each due email rule once. */
export async function sweepOnCall(db: D1Database, env: Bindings) {
  const at = Date.now(), mail = pagingMail(env);
  if (mail) await closeInterruptedEmailPages(db, at);
  const due = await db.prepare('SELECT 1 FROM oc_on_call_due WHERE due_at<=julianday(?) LIMIT 1').bind(new Date(at).toISOString()).first();
  if (!due) return;
  const snapshot = await pagingSnapshot(db), state = snapshot.workspace, revision = state.revision;
  const before = JSON.stringify(state.alerts);
  const email = advanceOnCall(state, snapshot.archive.schedules, at);
  if (before === JSON.stringify(state.alerts)) return;
  const token = crypto.randomUUID();
  const writes = workspaceWrite(db, state, revision, {sql: 'EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)', values: [snapshot.revision]}, token);
  const claims = mail ? await claimEmailPages(db, env, mail, state, email, token, at) : [];
  const results = await db.batch([...writes, ...claims.map(claim => claim.statement)]);
  if (mail && results[0].meta.changes === 1) await sendClaimedEmailPages(db, mail.sender, claims, results.slice(writes.length));
}
