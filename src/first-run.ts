import declaration from './first-run.json'
import { bindRestoredAdministrator } from './identity-link'
import { firstServices, restoreAdministrator } from './first-services.mjs'
import type { Bindings } from './auth.server'
import { auditIdentity, auditKind } from './audit-store'
import { command, type Member } from './family/response-operations/domain'
import { validateSchedule } from './family/response-operations/schedules'
import { localDate } from './on-call/rota-steps/draft'
import { putSchedule } from './paging-store'
import { enableDoorAtFirstClaim } from './modules/import-kit/src/door/index'
import { IMPORT_DOOR_KEY } from './move-in/door-key'
import { scheduleChanges } from './schedule-coordination/model'
import { checkWorkspaceSize, loadWorkspace, workspaceRows } from './workspace-store'

const content = (declaration as {content?:{services?:unknown; timeZone?:string; restoreAdministratorId?:unknown}}).content
const claim = `FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
  WHERE b.singleton=1 AND o.email=? AND o.role='owner' AND o.status='active'`
const held = 'EXISTS(SELECT 1 FROM workspace_control) OR EXISTS(SELECT 1 FROM oc_members) OR EXISTS(SELECT 1 FROM credentials) OR EXISTS(SELECT 1 FROM operator_members)'
const completed = 'SELECT 1 FROM oa_first_run WHERE singleton=1'

// The durable native claim selects the owner. An explicit archived ID can bind
// that owner to an existing member only during authenticated provisioning.
export async function finishClaimedWorkspace(env: Bindings, fromClaim = false) {
  if (env.RER_DEMO === '1') return
  const db = env.DB, email = env.OWNER_EMAIL.trim().toLowerCase()
  const owner = await db.prepare(`SELECT o.id,o.display_name AS name, (${held}) AS held,
    EXISTS(${completed}) AS completed ${claim}`).bind(email)
    .first<{id:string; name:string; held:number; completed:number}>()
  if (!owner) throw Error('Configured owner claim unavailable')
  const restored = fromClaim && restoreAdministrator(content)
  if (restored) {
    const link = await db.prepare('SELECT member_id FROM operator_members WHERE operator_id=?').bind(owner.id).first<{member_id:string}>()
    if (link?.member_id === restored) {
      if (!owner.completed) await initializeWorkspace(env, email, owner)
    } else {
      auditIdentity(db, {actor:{kind:'service',id:'installation'},subject:{kind:'member',id:restored}})
      auditKind(db, 'setup.restore-owner')
      await bindRestoredAdministrator(db, owner.id, restored, owner.name, `EXISTS(SELECT 1 ${claim} AND o.id=?)`, () => [email, owner.id])
    }
  }
  if (!(owner.completed && owner.held) && !restored) await initializeWorkspace(env, email, owner)
  if (env.RER_IMPORT_DOOR === 'on' && env.RER_OWNER_CLAIM_PUBLIC_KEYS && !await db.prepare(
    'SELECT 1 FROM ik_door_settings WHERE installation_id=?').bind(IMPORT_DOOR_KEY).first()) {
    await enableDoorAtFirstClaim(db, IMPORT_DOOR_KEY, {
      sql: `EXISTS(SELECT 1 ${claim} AND o.id=?)`, params: [email, owner.id],
    })
  }
}

async function initializeWorkspace(env: Bindings, email: string, owner: {id:string; name:string; held:number}) {
  const db = env.DB
  auditIdentity(db, {actor:{kind:'service',id:'installation'},subject:{kind:'member',id:owner.id}})
  auditKind(db, 'setup.workspace')
  const now = Date.now()
  const sameOwner = `EXISTS(SELECT 1 ${claim} AND o.id=? AND o.display_name=?)`
  const proof = [email, owner.id, owner.name]
  const finish = `INSERT INTO oa_first_run(singleton,completed_by,completed_at) SELECT 1,?,?
    WHERE ${sameOwner} AND NOT EXISTS(${completed})`
  const gate = 'EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)'
  if (owner.held) {
    // Password workspaces and archives keep their existing mapping procedure.
    // A re-run cannot adopt their members, replace content or recreate deleted rows.
    await db.prepare(finish+` AND (${held})`).bind(owner.id, now, ...proof).run()
  } else {
    const state = await loadWorkspace(db)
    const member: Member = {id:owner.id, name:owner.name, role:'admin', active:true}
    state.members = [member]
    const timezone = content?.timeZone ?? 'UTC'
    const rotation = {anchorLocal:localDate(now,timezone), periodDays:7, ambiguity:'earlier'}
    const at = new Date(now).toISOString()
    const schedules = firstServices(content).map(service => {
      const id = crypto.randomUUID()
      command(state, member, {type:'service', ...service, id, owner:member.id, pager:''}, at)
      return validateSchedule({id:crypto.randomUUID(), name:service.name, service:id, revision:1, timezone,
        validFrom:at, validUntil:null, primary:{...rotation,members:[member.id]}, backup:{...rotation,members:[]}, overrides:[]}, state)
    })
    scheduleChanges(state, [], schedules, member.id)
    checkWorkspaceSize(state)
    const token = crypto.randomUUID()
    // A missing scheduling singleton must roll back the whole first run.
    const pagingReady = schedules.length ? ' AND EXISTS(SELECT 1 FROM paging_control WHERE id=1)' : ''

    await db.batch([
      db.prepare(`INSERT INTO workspace_control(id,revision,write_token) SELECT 1,0,?
        WHERE ${sameOwner} AND NOT (${held})${pagingReady}`).bind(token, ...proof),
      ...workspaceRows(db, state, token),
      db.prepare(`INSERT INTO operator_members(operator_id,member_id) SELECT ?,? WHERE ${gate}`).bind(owner.id,member.id,token),
      ...(schedules.length ? [db.prepare(`UPDATE paging_control SET revision=revision+1,write_token=? WHERE id=1 AND ${gate}`).bind(token,token),
        ...schedules.map(schedule => putSchedule(db,schedule,token))] : []),
      db.prepare(finish+` AND ${gate}`).bind(owner.id,now,...proof,token),
    ])
  }
  if (!await db.prepare(completed).first()) throw Error('Workspace setup did not commit')
}
