import { requireNewSubjectIdentity } from './subject-erasure-identity.ts'
import { auditIdentity, setAuditSubject } from './audit-store'
import type { createApi } from './api-boundary';
import { fail, text, type State } from './family/response-operations/domain';
import { changeHash, equalSignature, freshTimestamp, sealCredential, sourceCustody } from './changes/credentials';
import { runtimeBindings } from './auth.server';

// OC-042: authentication uses a bearer digest or encrypted HMAC signing custody.
// New keys also retain installation-local encrypted admin readback custody.
// Ordinary reads, archives and audit exclude both the credential and its ciphertext.
export type NativeSource = { digest: string; signing_secret: string | null; signing_custody: string | null; scopes: string };
type Guard = { sql: string; values: (string | number | null)[] };
type Dependencies = { body: (c: any) => Promise<any>; load: (db: D1Database) => Promise<State>; guard: (c: any) => Guard };

// Installations upgraded across migration 0127 may still hold plaintext signing keys. Each is sealed and
// cleared in one statement that matches the exact held row, so a concurrent rotation or revocation wins.
// The migration's triggers refuse any new plaintext, so once none remains this isolate stops looking.
let heldKeysSealed = false;
export async function sealHeldSourceKeys(db: D1Database, secret: string | undefined) {
  if (heldKeysSealed || !secret) return;
  const held = (await db.prepare('SELECT id,digest,signing_secret FROM sources WHERE signing_secret IS NOT NULL').all<{ id: string; digest: string; signing_secret: string }>()).results;
  if (held.length) await db.batch(await Promise.all(held.map(async row =>
    db.prepare('UPDATE sources SET signing_custody=?,signing_secret=NULL WHERE id=? AND digest=? AND signing_secret=?')
      .bind(await sealCredential(row.signing_secret, secret, sourceCustody), row.id, row.digest, row.signing_secret))));
  heldKeysSealed = true;
}

// Returns the verified key so admission can refuse to retain it.
export async function presentedSourceKey(c: any, source: NativeSource, signature: string, signingKey: string | undefined, attributedBearer: boolean) {
  if (source.signing_secret !== null) fail('Source key custody is incomplete; finish setup so this installation can hold the key', 503);
  if (source.signing_custody === null) {
    const bearer = c.req.header('authorization')?.replace(/^Bearer /, '') ?? '';
    if (!bearer || !attributedBearer && !equalSignature(await changeHash(bearer), source.digest)) fail('Invalid source credential', 401);
    auditIdentity(c.env.DB,{actor:{kind:"source",id:c.req.param("source")},source:{kind:"source",id:c.req.param("source")}});
    return bearer;
  }
  const timestamp = c.req.header('x-oncall-timestamp') ?? '';
  freshTimestamp(timestamp);
  if (!signingKey || !equalSignature(c.req.header('x-oncall-signature') ?? '', signature)) fail('Invalid source signature', 401);
  auditIdentity(c.env.DB,{actor:{kind:"source",id:c.req.param("source")},source:{kind:"source",id:c.req.param("source")}});
  return signingKey;
}

// Native admission keeps the caller's text, so a key copied into an event would reach the workspace,
// exports and every reader. Refuse it before anything is stored.
export function refuseKeyEcho(values: unknown[], key: string) {
  const forms = [key, encodeURIComponent(key)].map(form => form.toLowerCase());
  if (values.some(value => typeof value === 'string' && forms.some(form => value.toLowerCase().includes(form))))
    fail('Keep the source key out of event content');
}

async function currentAdminState(c: any, deps: Dependencies) {
  if (c.get('actor').role !== 'admin') fail('Admin required', 403);
  const state = await deps.load(c.env.DB);
  if (!state.members.some(m => m.id === c.get('actor').id && m.active && m.role === 'admin')) fail('Current admin required', 403);
  return state;
}

async function namedSourceId(db: D1Database, state: State, name: string) {
  const slug = name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  if (!slug) fail('Enter a source name with letters or numbers');
  const existing = await db.prepare('SELECT id FROM sources').all<{id: string}>();
  const taken = new Set([...existing.results.map(row => row.id), ...state.events.map(event => event.source)]);
  let id = slug;
  for (let suffix = 2; taken.has(id); suffix++) id = `${slug}-${suffix}`;
  return id;
}

export function installNativeSources(api: ReturnType<typeof createApi>, deps: Dependencies) {
  api.get('/api/sources', async c => {
    const actor = c.get('actor');
    if (actor.role !== 'admin') fail('Admin required', 403);
    const {results} = await c.env.DB.prepare(`SELECT s.id,s.signing_secret IS NOT NULL AS pending,s.signing_custody IS NOT NULL AS signed,
      s.key_custody IS NOT NULL AS readable,s.scopes FROM oc_members m LEFT JOIN sources s ON 1
      WHERE m.id=? AND json_extract(m.data,'$.active')=1 AND json_extract(m.data,'$.role')='admin'
      ORDER BY s.id`).bind(actor.id).all<{id: string | null; pending: number; signed: number; readable: number; scopes: string | null}>();
    if (!results.length) fail('Current admin required', 403);
    // The left join returns a row with null scopes when the authorized source list is empty.
    return c.json({sources: results.flatMap(row => row.scopes === null ? [] : [{
      id: row.id,
      authentication: row.pending || row.signed ? 'signed' : 'bearer',
      custody: row.pending ? 'awaiting the installation key' : row.signed || row.readable ? 'encrypted in this installation' : 'digest only',
      scopes: JSON.parse(row.scopes),
    }])});
  });
  api.post('/api/sources', async (c: any) => {
    if (c.get('actor').role !== 'admin') fail('Admin required', 403);
    const input = await deps.body(c);
    const create = input.name !== undefined;
    const key = text(input.key, 'source key', 200);
    if (key.length < 32) fail('Source key needs at least 32 characters');
    const state = await currentAdminState(c, deps);
    const id = create ? await namedSourceId(c.env.DB, state, text(input.name, 'source name', 80)) : text(input.id, 'source', 100);
    auditIdentity(c.env.DB,{source:{kind:"source",id}});
    setAuditSubject(c.env.DB,"source",id);
    if (['intake:','email:','page:'].some(prefix => id.startsWith(prefix))) fail('This source namespace is reserved for compatible integrations');
    await requireNewSubjectIdentity(state,'native',id)
    if (!Array.isArray(input.scopes) || input.scopes.length === 0 || input.scopes.some((scope: string) => !state.services.some(s => s.id === scope)))
      fail('Choose explicit service scopes');
    refuseKeyEcho([id, ...input.scopes], key);
    const signed = input.mode === 'signed', authority = deps.guard(c);
    const keyCustody = await sealCredential(key, runtimeBindings(c.env).SESSION_SECRET, sourceCustody);
    const custody = signed ? keyCustody : null;
    // A simultaneous named creation must never rotate another source's key.
    const conflict = create ? 'DO NOTHING' : 'DO UPDATE SET digest=excluded.digest,signing_custody=excluded.signing_custody,scopes=excluded.scopes,key_custody=excluded.key_custody';
    const saved = await c.env.DB.prepare(`INSERT INTO sources(id,digest,signing_custody,scopes,key_custody) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE revision=?) AND ${authority.sql} ON CONFLICT(id) ${conflict}`)
      .bind(id, await changeHash(key), custody, JSON.stringify(input.scopes), keyCustody, state.revision, ...authority.values).run();
    if (saved.meta.changes !== 1) fail(create ? 'The workspace or source name changed. Try creating the source again.' : 'Authority changed; reload', 409);
    return c.json({ id, authentication: signed ? 'signed' : 'bearer',
      credential: signed ? 'encrypted in this installation; never returned' : 'stored as digest; never returned', effect: 'intake only; no read access' });
  });
  api.post('/api/sources/:source/revoke', async (c: any) => {
    const state = await currentAdminState(c, deps), id = c.req.param('source');
    auditIdentity(c.env.DB,{source:{kind:'source',id}});
    setAuditSubject(c.env.DB,'source',id);
    await deps.body(c);
    if (!await c.env.DB.prepare('SELECT 1 FROM sources WHERE id=?').bind(id).first()) fail('Unknown source', 404);
    const authority = deps.guard(c);
    const removed = await c.env.DB.prepare(`DELETE FROM sources WHERE id=? AND EXISTS(SELECT 1 FROM workspace_control WHERE revision=?) AND ${authority.sql}`)
      .bind(id, state.revision, ...authority.values).run();
    if (removed.meta.changes !== 1) fail('Authority changed; reload', 409);
    return c.json({ id, revoked: true, effect: 'its key no longer admits events; accepted events stay in history' });
  });
}
