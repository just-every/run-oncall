import { auditIdentity, auditKind } from '../audit-store';
import type { Bindings } from '../auth.server';
import { memberDisplayName, type Member } from '../family/response-operations/domain';
import { restoreAdministrator } from '../first-services.mjs';
import { bindRestoredAdministrator } from '../identity-link';
import { enableDoorAtFirstClaim } from '../modules/import-kit/src/door/index';
import { IMPORT_DOOR_KEY } from '../move-in/door-key';
import { applyCompanyRota, companyAnswers } from './company';

const claim = `FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
  WHERE b.singleton=1 AND o.email=? AND o.role='owner' AND o.status='active'`;
const held = `EXISTS(SELECT 1 FROM workspace_control) OR EXISTS(SELECT 1 FROM oc_members)
  OR EXISTS(SELECT 1 FROM credentials) OR EXISTS(SELECT 1 FROM operator_members)`;
const completed = 'SELECT 1 FROM oa_first_run WHERE singleton=1';

export async function finishClaimedWorkspace(env: Bindings, fromClaim = false) {
  if (env.RER_DEMO === '1') return;
  const db = env.DB, email = env.OWNER_EMAIL.trim().toLowerCase();
  const restoreId = restoreAdministrator(companyAnswers);
  const restored = fromClaim && restoreId;
  if (companyAnswers && !restoreId) await applyCompanyRota(env, companyAnswers);

  const owner = await db.prepare(`SELECT o.id,o.display_name AS name, (${held}) AS held,
    EXISTS(${completed}) AS completed ${claim}`).bind(email)
    .first<{id: string; name: string; held: number; completed: number}>();
  if (!owner) throw Error('Configured owner claim unavailable');
  if (restored) {
    const link = await db.prepare('SELECT member_id FROM operator_members WHERE operator_id=?')
      .bind(owner.id).first<{member_id: string}>();
    if (link?.member_id !== restored) {
      auditIdentity(db, {actor: {kind: 'service', id: 'installation'}, subject: {kind: 'member', id: restored}});
      auditKind(db, 'setup.restore-owner');
      await bindRestoredAdministrator(db, owner.id, restored, owner.name,
        `EXISTS(SELECT 1 ${claim} AND o.id=?)`, () => [email, owner.id]);
    } else if (!owner.completed) {
      await completeWorkspace(db, email, owner);
    }
  } else if ((!owner.completed || !owner.held) && (owner.held || !restoreId)) {
    await completeWorkspace(db, email, owner);
  }

  if (env.RER_IMPORT_DOOR === 'on' && env.RER_OWNER_CLAIM_PUBLIC_KEYS && !await db.prepare(
    'SELECT 1 FROM ik_door_settings WHERE installation_id=?').bind(IMPORT_DOOR_KEY).first()) {
    await enableDoorAtFirstClaim(db, IMPORT_DOOR_KEY, {
      sql: `EXISTS(SELECT 1 ${claim} AND o.id=?)`, params: [email, owner.id],
    });
  }
}

async function completeWorkspace(db: D1Database, email: string, owner: {id: string; name: string; held: number}) {
  auditIdentity(db, {actor: {kind: 'service', id: 'installation'}, subject: {kind: 'member', id: owner.id}});
  auditKind(db, 'setup.workspace');
  const sameOwner = `EXISTS(SELECT 1 ${claim} AND o.id=? AND o.display_name=?)`;
  const proof = [email, owner.id, owner.name];
  const now = Date.now();
  const finish = `INSERT INTO oa_first_run(singleton,completed_by,completed_at) SELECT 1,?,?
    WHERE ${sameOwner} AND NOT EXISTS(${completed})`;
  if (owner.held) {
    await db.prepare(`${finish} AND (${held})`).bind(owner.id, now, ...proof).run();
  } else {
    const member: Member = {id: owner.id, name: memberDisplayName(owner.name), role: 'admin', active: true};
    const token = crypto.randomUUID();
    const gate = 'EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)';
    await db.batch([
      db.prepare(`INSERT INTO workspace_control(id,revision,write_token) SELECT 1,0,?
        WHERE ${sameOwner} AND NOT (${held})`).bind(token, ...proof),
      db.prepare(`INSERT INTO oc_members(id,ordinal,data) SELECT ?,0,? WHERE ${gate}`)
        .bind(member.id, JSON.stringify(member), token),
      db.prepare(`INSERT INTO operator_members(operator_id,member_id) SELECT ?,? WHERE ${gate}`)
        .bind(owner.id, member.id, token),
      db.prepare(`${finish} AND ${gate}`).bind(owner.id, now, ...proof, token),
    ]);
  }
  if (!await db.prepare(completed).first()) throw Error('Workspace setup did not commit');
}
