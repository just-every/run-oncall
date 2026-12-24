import {auditIdentity, auditKind} from '../audit-store';
import {runtimeBindings, type Bindings} from '../auth.server';
import {openCredential, sourceCustody} from '../changes/credentials';
import {fail} from '../family/response-operations/domain';
import {intakeHash} from '../intake/credentials.ts';
import {newKey, routedKeyCustody} from '../routing/routed-key';
import type {WriteGuard} from '../workspace-write';
import {pageHealth} from './page-health';

/** The address a monitor outside Oncall asks. Its key is kept like the key of an address for incoming alerts, under an ID that
 * no source can have. A restore closes it with the others. */
export const monitorSource = 'monitor:health';
const path = '/api/monitor/';
const administrator = "EXISTS(SELECT 1 FROM oc_members WHERE id=? AND json_extract(data,'$.active')=1 AND json_extract(data,'$.role')='admin')";

export const monitorKey = (db: D1Database) => db.prepare('SELECT key_digest AS digest,key_custody AS custody FROM oc_intake_credentials WHERE source=?')
  .bind(monitorSource).first<{digest: string; custody: string}>();

/** The address, for somebody who may see it: null when there is none or `guard` no longer holds. The audit entry commits first. */
export async function openMonitorAddress(env: Bindings, origin: string, guard: WriteGuard, expectedDigest?: string): Promise<string | null> {
  const row = await monitorKey(env.DB);
  if (!row || expectedDigest !== undefined && row.digest !== expectedDigest) return null;
  const key = await openCredential(row.custody, runtimeBindings(env).SESSION_SECRET, sourceCustody);
  auditKind(env.DB, 'source.key-reveal');
  auditIdentity(env.DB, {subject: {kind: 'source', id: monitorSource}});
  const shown = await env.DB.prepare(`UPDATE oc_intake_credentials SET source=source WHERE source=? AND key_digest=? AND ${guard.sql}`)
    .bind(monitorSource, row.digest, ...guard.values).run();
  return shown.meta.changes === 1 ? new URL(origin).origin + path + key : null;
}

/** Makes the key, or replaces it. Two administrators who show the address for the first time together get the same one. */
async function saveMonitorKey(env: Bindings, guard: WriteGuard, replace: boolean) {
  const key = await routedKeyCustody(env, newKey());
  auditKind(env.DB, 'source.key-rotate');
  auditIdentity(env.DB, {subject: {kind: 'source', id: monitorSource}});
  const saved = await env.DB.prepare(`INSERT INTO oc_intake_credentials(source,key_digest,key_custody) SELECT ?,?,? WHERE ${guard.sql}
    ON CONFLICT(source) DO ${replace ? 'UPDATE SET key_digest=excluded.key_digest,key_custody=excluded.key_custody' : 'NOTHING'}`)
    .bind(monitorSource, key.digest, key.sealed, ...guard.values).run();
  if (replace && saved.meta.changes !== 1) fail('Administrator authority changed; reload', 409);
}

/** What the monitor asks. It has no session: the key in the address is all it shows. */
export function installMonitorAnswer(api: any) {
  api.get(path + ':key', async (c: any) => {
    c.header('Cache-Control', 'private, no-store');
    const held = await monitorKey(c.env.DB);
    // An address that is wrong, or was replaced, is no address.
    if (!held || await intakeHash(c.req.param('key')) !== held.digest) return c.json({error: 'Not found'}, 404);
    const pages = await pageHealth(c.env.DB, Date.now());
    return c.json({status: pages.pagesLate ? 'pages-late' : pages.pagesUnanswered ? 'pages-unanswered' : 'pages-ok', ...pages});
  });
}

export function installMonitorAddress(api: any, deps: any) {
  for (const action of ['show', 'renew'] as const) api.post('/api/readiness/monitor/' + action, async (c: any) => {
    await deps.state(c, true);
    await deps.body(c);
    const session = deps.guard(c), guard: WriteGuard = {sql: `${session.sql} AND ${administrator}`, values: [...session.values, c.get('actor').id]};
    if (action === 'renew' || !await monitorKey(c.env.DB)) await saveMonitorKey(c.env, guard, action === 'renew');
    const address = await openMonitorAddress(c.env, c.req.url, guard);
    if (!address) fail('The address or administrator authority changed; reload', 409);
    c.header('Cache-Control', 'private, no-store');
    return c.json({address});
  });
}
