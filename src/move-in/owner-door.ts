import { adoptPagerDutyAccount, reviewedAccountSnapshot } from './account-adoption'
import {nativeId} from './pagerduty-coverage'
import {roles} from './pagerduty-account'
import {sourceStanding} from './pagerduty-people'
import {vendorName,vendorNames} from './vendor-formats'
import { preview as previewResponse } from '../modules/import-kit/src/door/planning'
import { auditIdentity } from '../audit-store'
import { createImportOperatorHandler } from '../modules/import-kit/src/door/operator'
import { loadSnapshot, planRow } from '../modules/import-kit/src/door/store'
import type { DoorRequest } from '../modules/import-kit/src/door/types'
import type { D1Sql } from '../modules/import-kit/src/d1/types'
import type { ImportPlan } from '../modules/import-kit/src/types'
import { runtimeBindings, type Bindings } from '../auth.server'
import { Fault, type Member } from '../family/response-operations/domain'
import { DOOR_LIMITS, importSource } from './door'
import { IMPORT_DOOR_KEY } from './door-key'
import { bringsRecords, importsRefused } from './import-switch'
import { targets } from './target'
import type { Vendor } from './source'
import { sourceRefusal, withdrawUpload } from './saved-file-refusals'
import { alreadyImported, changedSinceImport, Refusal, supersededBy } from './refusals'
import { expireInterruptedImports, importAttempt } from './import-lifecycle'
import { pagerdutyAccount } from './pagerduty-saved-account'
import { DoorError } from '../modules/import-kit/src/door/protocol'
import { allowAccountUndo, clearCheckedLineage, latestPagerDutyJob, snapshotHeld } from './check-state'
import { reviewCoverageWarnings, savedReviewItems as review } from './review-copy'
import { explainNativeEdit } from './native-check'

// The owner's move-in screen imports through Base's owner-session door, the
// same pipeline and allow-list as Business: upload → plan → reviewed
// fingerprint → apply → reconcile → undo. Oncall adds its review list and its
// named refusals around the door's answers; the door does every write.
const PREFIX = '/api/operator/import/'
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const aVendor = (vendor: string) => (vendor==='opsgenie'?'an ':'a ')+vendorName(vendor)
const answer = (value: unknown, status = 200) => Response.json(value, { status, headers })
// Every Oncall refusal carries its sentence and a code, so the screen shows the sentence exactly as written.
const refusal = (fault: Fault) => answer({ error: fault.message, code: fault instanceof Refusal ? fault.code : 'SOURCE_REFUSED', ...(fault instanceof Refusal && fault.details ? {details:fault.details} : {}) }, fault.status)
const code = async (response: Response) => (await response.clone().json().catch(() => ({})) as { error?: string }).error

/** The current administrator's own session, checked in the same database as every write: Oncall's move-in authority. */
export const adminSession = (digest: string, member: string): D1Sql => ({
 sql: `EXISTS(SELECT 1 FROM oc_current_sessions s JOIN oc_members m ON m.id=s.member WHERE s.token=? AND s.member=? AND s.expires>? AND json_extract(m.data,'$.active')=1 AND json_extract(m.data,'$.role')='admin')`,
 params: [digest, member, Date.now()],
})

/** Who approves an owner import in history: the signed-in owner's email, or a password administrator's workspace name. */
async function approver(db: D1Database, member: Member) {
 const row = await db.prepare('SELECT o.email FROM operator_members l JOIN oa_operators o ON o.id=l.operator_id WHERE l.member_id=?').bind(member.id).first<{ email: string }>()
 return row?.email ?? member.name
}

/** Read-only access to this source's retained door rows, for the review list and refusals. */
export function importReader(db: D1Database, vendor: Vendor, principal: string): DoorRequest {
 return { options: { database: db, targets, destination: 'oncall', format: 'json', limits: DOOR_LIMITS, ownerPrincipalId: principal, ...importSource(vendor)! },
  access: { action: 'status', installationId: IMPORT_DOOR_KEY, email: '', namespace: vendor, maxBytes: DOOR_LIMITS.maxBytes, maxChunks: 1024, maxRecords: DOOR_LIMITS.maxRecords },
  via: 'operator', authority: { sql: '0' }, epoch: 0 }
}

// Use the same immutable, installation- and principal-bound plan as native adoption.
export async function adoptionPeople(db:D1Database, principal:string, planId:string, fingerprint:string) {
 const saved=await reviewedAccountSnapshot(importReader(db,'pagerduty',principal),planId)
 if(saved.plan.fingerprint!==fingerprint) throw new Fault(409,'Reviewed import changed')
 const {records}=saved.plan.source,standing=sourceStanding(records)
 return records.filter(record=>record.kind==='users').map(record=>{
  const user=record.payload as {name:string;role:string}
  return {id:nativeId(record.sourceId),source:record.sourceId,name:user.name,role:standing.get(record.sourceId)?.current?roles.get(user.role)??null:null}
 })
}

async function body(request: Request): Promise<Record<string, unknown> | undefined> {
 try { const text = await request.clone().text(); return text.length <= 100_000 ? JSON.parse(text) : undefined } catch { return undefined }
}

function reconciliationDetails(plan: ImportPlan) {
 return {coverageWarnings:reviewCoverageWarnings(review(plan))}
}

/** The saved file names of an earlier import, so a sentence can name it by provider and file. Null when its plan is gone or unreadable. */
const importFiles = (db: D1Database, principal: string) => async (job: string, namespace: string) => {
 try {
  const plan = await db.prepare(`SELECT d.id FROM ik_door_plans d WHERE d.job_id=? LIMIT 1`).bind(job).first<{ id: string }>()
  if (!plan) return null
  const names = (await loadSnapshot(importReader(db, namespace as Vendor, principal), await planRow(importReader(db, namespace as Vendor, principal), plan.id))).plan.source.artifacts.map(artifact => artifact.name)
  return names.length ? names.join(', ') : null
 } catch { return null }
}

/** Why Undo cannot run on this import yet, named before the door records reversal intent: a later import replaced
 * its records (undo that one first), or something changed in Oncall since. Null when Undo can proceed. */
const undoRefusal = async (db: D1Database, job: string) => await supersededBy(db, job) ?? await changedSinceImport(db, job)

/** The source's pending door plan, if any: whether it is this screen's own unconfirmed preview, whether an apply started and whether an erasure withdrew it. */
async function pendingPlan(db: D1Database, vendor: string) {
 return db.prepare(`SELECT n.pending_id AS id,EXISTS(SELECT 1 FROM move_in_previews v WHERE v.plan_id=n.pending_id) AS preview,
  EXISTS(SELECT 1 FROM ik_jobs j WHERE j.operation_key='door:'||n.pending_id) AS started,
  NOT EXISTS(SELECT 1 FROM ik_door_plan_chunks c WHERE c.plan_id=n.pending_id) AS withdrawn
  FROM ik_door_namespaces n WHERE n.installation_id=? AND n.namespace=? AND n.pending_id IS NOT NULL`).bind(IMPORT_DOOR_KEY, vendor).first<{ id: string; preview: number; started: number; withdrawn: number }>()
}
const forget = (db: D1Database, planId: unknown) => typeof planId === 'string' ? db.prepare('DELETE FROM move_in_previews WHERE plan_id=?').bind(planId).run() : null
const jobOf = async (db: D1Database, planId: string) => (await db.prepare("SELECT id FROM ik_jobs WHERE destination='oncall' AND operation_key=?").bind('door:' + planId).first<{ id: string }>())?.id
/** The job of this owner's own door plan in this source, if it started one. */
const ownJob = async (db: D1Database, planId: string, vendor: string, principal: string) => (await db.prepare(`SELECT j.id FROM ik_door_plans d JOIN ik_jobs j ON j.operation_key='door:'||d.id
 WHERE d.id=? AND d.installation_id=? AND d.namespace=? AND j.destination='oncall' AND j.principal_id=?`).bind(planId, IMPORT_DOOR_KEY, vendor, principal).first<{ id: string }>())?.id

/** What the review screen shows for a plan: its items and classification, and anything an earlier import would refuse at apply. */
async function reviewAnswer(db: D1Database, vendor: string, principal: string, snapshot: Awaited<ReturnType<typeof loadSnapshot>>, plan: unknown) {
 const items = review(snapshot.plan)
 const classification = { mapped: 0, mappedWithDifferences: 0, rejected: 0 }
 for (const item of items) classification[item.disposition === 'mapped-with-differences' ? 'mappedWithDifferences' : item.disposition === 'rejected' ? 'rejected' : 'mapped']++
 // Say now what apply would refuse later: people or schedules an earlier import already put in Oncall.
 const held = await alreadyImported(db, snapshot.plan, vendor, await jobOf(db, snapshot.id), importFiles(db, principal)).catch(() => null)
 return { ...(plan as object), items, classification, ...(held ? { conflict: held.message } : {}) }
}

/** The owner's own unconfirmed preview, if any source holds one: a reload keeps the review it was showing. */
async function pendingReview(c: any): Promise<Response> {
 const actor: Member = c.get('actor'), db: D1Database = c.env.DB
 if (actor.role !== 'admin') return answer({ error: 'Current admin required' }, 403)
 for (const vendor of Object.keys(vendorNames)) {
  const pending = await pendingPlan(db, vendor)
  if (!pending?.preview || pending.started || pending.withdrawn) continue
  try {
   const read = importReader(db, vendor as Vendor, actor.id), snapshot = await loadSnapshot(read, await planRow(read, pending.id))
   return answer({ vendor, review: await reviewAnswer(db, vendor, actor.id, snapshot, previewResponse(snapshot, false)) })
  } catch { continue }
 }
 return answer({})
}

/** The latest completed PagerDuty import and whether its source is still retained, read beside the caller's authority. */
export const currentPagerDutyImport = (db: D1Database, authority: D1Sql) => db.prepare(`SELECT (${authority.sql}) AS authorized, p.id AS plan_id, j.principal_id, ${snapshotHeld('p.id')} AS held
   FROM (SELECT 1) singleton
   LEFT JOIN ik_door_namespaces n ON n.installation_id=? AND n.namespace='pagerduty'
   LEFT JOIN ik_door_plans p ON p.id=n.head_id AND p.installation_id=n.installation_id AND p.namespace=n.namespace
   LEFT JOIN ik_jobs j ON j.id=p.job_id AND j.destination='oncall' AND j.state='completed'`)
 .bind(...authority.params ?? [], IMPORT_DOOR_KEY).first<{ authorized: number; plan_id: string | null; principal_id: string | null; held: number }>()

/** POST /api/operator/import/{uploads,plan,apply,status,reconcile,undo} with X-Import-Source naming a listed vendor. */
async function readPagerDutyAccount(c: any, input: Record<string, unknown> | undefined) {
 const db = c.env.DB as D1Database, member = c.get('actor') as Member
 if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['planId', 'kind', 'id'].includes(key)) ||
  (input.planId !== undefined && typeof input.planId !== 'string') ||
  ((input.kind !== undefined || input.id !== undefined) &&
   (typeof input.planId !== 'string' || typeof input.kind !== 'string' || typeof input.id !== 'string')))
  return answer({ error: 'invalid_account_input' }, 400)
 const current = () => currentPagerDutyImport(db, adminSession(c.get('sessionDigest'), member.id))
 const head = await current()
 if (!head?.authorized) return answer({ error: 'Current admin required' }, 403)
 if (head.principal_id && head.principal_id!==member.id) return answer({ error: 'Importing administrator required' },403)
 if (input.planId !== undefined && head.plan_id !== input.planId) return answer({ error: 'import_account_changed' }, 409)
 if (!head.plan_id || !head.principal_id) return answer({ planId: null })
 if (!head.held) return answer({ error: 'snapshot_withdrawn' }, 410)
 const read = importReader(db, 'pagerduty', member.id)
 try {
  const { plan } = await loadSnapshot(read, await planRow(read, head.plan_id))
  const account = pagerdutyAccount(plan)
  const detail = typeof input.kind === 'string' && typeof input.id === 'string' ? account.detail(input.kind, input.id) : undefined
  // Recheck after loading the snapshot so a concurrent undo, catch-up,
  // erasure, or session revocation cannot return the previous account.
  const checked = await current()
  if (!checked?.authorized) return answer({ error: 'Current admin required' }, 403)
  if (checked.plan_id !== head.plan_id || checked.principal_id!==member.id) return answer({ error: 'import_account_changed' }, 409)
  if (!checked.held) return answer({ error: 'snapshot_withdrawn' }, 410)
  if (detail === null) return answer({ error: 'account_record_not_found' }, 404)
  return answer(detail ? { planId: head.plan_id, detail } : { planId: head.plan_id, counts: account.counts, records: account.records })
 } catch (error) {
  if (error instanceof DoorError) return answer({ error: error.code }, error.status)
  throw error
 }
}

/** POST /api/operator/import/{uploads,plan,apply,status,reconcile,undo} with X-Import-Source naming a listed vendor. */
export async function ownerImport(c: any): Promise<Response> {
 const request: Request = c.req.raw, actor: Member = c.get('actor')
 const action = new URL(request.url).pathname.slice(PREFIX.length)
 if (action === 'pending') return pendingReview(c)
 if (action === 'account') {
  const origin=runtimeBindings(c.env).AUTH_ORIGIN
  if(new URL(request.url).origin!==origin || request.headers.get('Origin')!==origin) return answer({error:'origin_required'},403)
  if(request.method!=='POST') return answer({error:'Use POST'},405)
  return request.headers.get('X-Import-Source')==='pagerduty'
   ?readPagerDutyAccount(c,await body(request)):answer({error:'unknown_import_source'},400)
 }
 const closed = bringsRecords(action) && await importsRefused(runtimeBindings(c.env))
 if (closed) return answer({ error: closed.message + ' ' + closed.next, code: closed.code }, 403)
 return runImport(request,c.env,actor,()=>adminSession(c.get('sessionDigest'),actor.id))
}

/** Shared import workflow. The browser and agent mounts supply independent live authority. */
export async function runImport(request:Request, env:Bindings, actor:Member, authority:()=>D1Sql, agent = false, effectPrincipal?:string, sponsor?:()=>Promise<string>):Promise<Response> {
 const base=env.DB
 const vendor = request.headers.get('X-Import-Source') ?? '', source = importSource(vendor)
 if (!source) return answer({ error: 'unknown_import_source' }, 400)
 if (actor.role !== 'admin') return answer({ error: 'Current admin required' }, 403)
 auditIdentity(base,{source:{kind:'import-source',id:vendor}})
 await expireInterruptedImports(base)
 const action = new URL(request.url).pathname.slice(PREFIX.length), input = await body(request)
 if(typeof input?.planId==='string')auditIdentity(base,{subject:{kind:'import-plan',id:input.planId}})
 if(action==='uploads'&&typeof input?.totalBytes==='number'&&input.totalBytes>DOOR_LIMITS.maxBytes)
  return refusal(new Refusal(413,`The saved export is ${input.totalBytes} bytes, above the ${DOOR_LIMITS.maxBytes}-byte (512 KiB) limit; narrow the export and preview again. Nothing was imported or truncated.`,'SOURCE_BYTE_LIMIT'))
 const attempt = action === 'apply' && typeof input?.planId === 'string' ? importAttempt(base, { planId: input.planId },effectPrincipal) : undefined
 const db = (attempt?.database ?? base) as D1Database
 const session = authority()
 // Reconcile uses the saved job's custody identity with the current admin's live session.
 const checkOwner = !agent && action === 'reconcile' && typeof input?.planId === 'string'
  ? await db.prepare(`SELECT j.principal_id FROM ik_door_plans p JOIN ik_jobs j ON j.id=p.job_id
    WHERE p.id=? AND p.installation_id=? AND p.namespace=? AND j.destination='oncall'`)
    .bind(input.planId, IMPORT_DOOR_KEY, vendor).first<{principal_id:string}>()
  : null
 const email = await approver(db, actor)
 const door = createImportOperatorHandler({ database: db, targets, destination: 'oncall', format: 'json', limits: DOOR_LIMITS, ownerPrincipalId: checkOwner?.principal_id ?? actor.id,
  installationId: IMPORT_DOOR_KEY, appOrigin: runtimeBindings(env).AUTH_ORIGIN, ownerEmail: email, namespace: vendor,
  authorize: async () => session, reconciliationDetails, explainNativeEdit, allowUndo:allowAccountUndo, onReconciled:clearCheckedLineage, ...source })
 const send = async (sent: Request) => {
  const response = (await door(sent)) ?? answer({ error: 'not_found' }, 404)
  await attempt?.finish(response.ok)
  return response
 }
 const read = importReader(db, vendor as Vendor, actor.id)
 if (action==='account-preview'||action==='account-adopt') {
  const origin=runtimeBindings(env).AUTH_ORIGIN
  if(new URL(request.url).origin!==origin || request.headers.get('Origin')!==origin) return answer({error:'origin_required'},403)
  if(request.method!=='POST') return answer({error:'Use POST'},405)
  read.access={...read.access,email}
  try { return answer(await adoptPagerDutyAccount(read,db,authority,actor,input,action,sponsor)) }
  catch(error) { if(error instanceof Fault)return refusal(error);throw error }
 }
 if (action === 'plan') {
  // Every refusal this preview names takes the file with it.
  const refuse = async (fault: Fault) => { await withdrawUpload(db, session, vendor, input?.uploadId); return refusal(fault) }
  const headers = new Headers(request.headers); headers.delete('content-length')
  const resend = (path: string, value: unknown) => send(new Request(new URL(PREFIX + path, request.url), { method: 'POST', headers, body: JSON.stringify(value) }) as Request)
  const before = (await pendingPlan(db, vendor))?.id
  let response = await send(request)
  if (effectPrincipal && !response.ok) return response
  // A plan that can never apply gives way to the next preview: this screen's own unconfirmed preview of another
  // file, as a preview always did, or any unapplied plan an erasure withdrew. It is cancelled through the door.
  for (let attempt = 0; attempt < 2 && [409, 410].includes(response.status); attempt++) {
   const failure = await response.clone().json().catch(() => ({})) as { error?: string; details?: { planId?: unknown } }
   let stale: string | undefined
   if (failure.error === 'namespace_has_pending_import') {
    const pending = await pendingPlan(db, vendor)
    if (!pending) break
    if (!pending.started && (pending.preview || pending.withdrawn)) stale = pending.id
    else return refuse(new Refusal(409, pending.started
     ? `An earlier ${vendorName(vendor)} import has not finished. Choose it in Saved import journal and resume or undo it, then preview this file again.`
     : `Business has proposed ${aVendor(vendor)} import that is waiting for approval. Approve or decline it in Business, then preview this file again.`, 'namespace_has_pending_import'))
   } else if (failure.error === 'snapshot_withdrawn' && typeof failure.details?.planId === 'string' && !await jobOf(db, failure.details.planId)) stale = failure.details.planId
   if (!stale) break
   const cancelled = await resend('undo', { planId: stale })
   if (!cancelled.ok) return cancelled
   await forget(db, stale)
   response = await resend('plan', input)
  }
  if (response.status === 409 && await code(response) === 'catchup_required' && input && input.catchup === undefined) {
   // A source that already holds an import plans the file as its catch-up: additions, replacements guarded by
   // the import's own revisions, and gone records only listed.
   response = await resend('plan', { ...input, catchup: true })
  }
  if (!response.ok && typeof input?.uploadId === 'string') {
   const failed = await code(response)
   // Base names reader failures as source_* (422, or 413 for a bound).
   // Keep this screen's field-specific refusal and remove its refused upload.
   if ((response.status === 409 && failed === 'import_door_conflict') || ([413, 422].includes(response.status) && failed?.startsWith('source_'))) {
    const named = await sourceRefusal(read, input.uploadId, vendor as Vendor)
    if (named) return refuse(named)
   }
  }
  if (!response.ok) return response
  const plan = await response.json() as { planId: string }
  // Only a plan this preview created is the screen's own; repeating a pending plan's file (Business's, say) adopts nothing.
  if (plan.planId !== before) await db.prepare(`INSERT OR IGNORE INTO move_in_previews(plan_id) SELECT id FROM ik_door_plans WHERE id=? AND job_id IS NULL
   AND NOT EXISTS(SELECT 1 FROM ik_jobs WHERE operation_key='door:'||?) AND (${session.sql})`).bind(plan.planId, plan.planId,...session.params??[]).run()
  const snapshot = await loadSnapshot(read, await planRow(read, plan.planId))
  return answer(await reviewAnswer(db, vendor, actor.id, snapshot, plan))
 }
 if (action === 'discard' && typeof input?.planId === 'string') {
  // Leaving the review drops this screen's own unconfirmed preview, and nothing else: never a started job or a Business proposal.
  const mine = await db.prepare(`SELECT 1 AS ok FROM move_in_previews v WHERE v.plan_id=? AND NOT EXISTS(SELECT 1 FROM ik_jobs j WHERE j.operation_key='door:'||v.plan_id)`).bind(input.planId).first()
  if (!mine) return answer({ discarded: false })
  const headers = new Headers(request.headers); headers.delete('content-length')
  const cancelled = await send(new Request(new URL(PREFIX + 'undo', request.url), { method: 'POST', headers, body: JSON.stringify({ planId: input.planId }) }) as Request)
  if (!cancelled.ok) return cancelled
  await forget(db, input.planId)
  return answer({ discarded: true })
 }
 if (action === 'apply' && typeof input?.planId === 'string') {
  // Name people or schedules another import already holds before the door starts a job that could only fail.
  const held = await (async () => {
   try { return await alreadyImported(db, (await loadSnapshot(read, await planRow(read, input.planId as string))).plan, vendor, await jobOf(db, input.planId as string), importFiles(db, actor.id)) }
   catch { return null }
  })()
  if (held) return refusal(held)
  // Keep the screen's preview marker through apply. A completed kit job with
  // this marker still needs a successful check against the saved plan.
  return send(request)
 }
 if (action === 'undo' && typeof input?.planId === 'string') {
  // Name a later import over this owner's import, or what changed in Oncall since it, before the door records
  // reversal intent: a refused Undo leaves the import completed, as it always did. One that lands meanwhile is still named below.
  const own = await ownJob(db, input.planId, vendor, actor.id), blocked = own ? await undoRefusal(db, own) : null
  if (blocked) return refusal(blocked)
  if (own && vendor==='pagerduty' && !await db.prepare('SELECT 1 WHERE '+latestPagerDutyJob).bind(own).first())
   return refusal(new Refusal(409,'A newer PagerDuty import depends on this account. Review the latest job first. Nothing was undone.','IMPORT_SUPERSEDED'))
  const response = await send(request)
  if (response.ok) await forget(db, input.planId)
  if (response.status === 409 && await code(response) === 'import_door_conflict') {
   const job = await jobOf(db, input.planId), named = job ? await undoRefusal(db, job) : null
   if (named) return refusal(named)
  }
  return response
 }
 return send(request)
}
