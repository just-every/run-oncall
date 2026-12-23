import { Buffer } from 'node:buffer'
import type { Bindings } from '../auth.server'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { canonicalJson, sha256 } from '../modules/import-kit/src/provenance/identity'
import { bundleBytes, uploadRow } from '../modules/import-kit/src/door/uploads'
import { loadSnapshot, planRow } from '../modules/import-kit/src/door/store'
import { readFileSource } from '../modules/import-kit/src/readers/file'
import { DOOR_LIMITS } from '../move-in/door'
import { importReader } from '../move-in/owner-door'
import { savedExportRecords } from '../move-in/source'
import { IMPORT_DOOR_KEY } from '../move-in/door-key'
import { changedSinceImport, supersededBy } from '../move-in/refusals'
import { DoorError } from '../modules/import-kit/src/door/protocol'
import { doorReason, doorRefusal } from './import-input'
import { requireFence, sponsorFence, type EffectFence } from './effect-authority'

const prefix='oncall.imports.pagerduty.'
const modes=['uploads','plan','account-preview','apply','reconcile','undo']
type Args=Record<string,unknown>
type Policy=NonNullable<ToolDefinition['effectPolicy']>
const held=():never=>{throw new ToolRefusal('effect_evidence_unavailable')}
export const importEnabled="EXISTS(SELECT 1 FROM ik_door_settings WHERE installation_id='oncall' AND enabled=1)"
export function importPrincipal(ctx:ToolContext) {
  return sha256(canonicalJson([ctx.grant!.business,ctx.grant!.installation,ctx.agent.id,ctx.person.id]))
}

/** Only the saved-file journal can write these inert targets. Account adoption
 * uses live workspace tables and has no complete post-adoption restore. */
export function importEffects(env:Bindings, run:(args:Args,ctx:ToolContext,fence?:EffectFence)=>ReturnType<ToolDefinition['run']>):Policy {
  async function prepare(args:Args,ctx:ToolContext) {
    const action=String(args.action), input=args.input as Args
    if (!modes.includes(action)) throw new ToolRefusal('effect_surface_unsupported')
    if (!ctx.grant || !ctx.consent || args.native_operation!==undefined) return held()
    if (!await env.DB.prepare('SELECT 1 WHERE '+importEnabled).first()) throw new ToolRefusal('import_disabled')
    const reader=importReader(env.DB,'pagerduty',ctx.person.id)
    const common={surfaceId:prefix+action+'.paused',surface:'business-tool' as const,complete:true as const}
    const effects: Array<{kind:string;[key:string]:unknown}>=[{kind:'internal'},{kind:'delivery',customerRecipients:0}]
    const evidence:Args={namespace:'pagerduty',action,recipients:[],queues:[]}
    if (action==='plan') {
      if (input.catchup===true || typeof input.uploadId!=='string') return held()
      const upload=await uploadRow(reader,input.uploadId)
      const source=await readFileSource({name:upload.name,namespace:'pagerduty',format:'json',bytes:await bundleBytes(reader,upload),
        parse:value=>savedExportRecords('pagerduty',value)},DOOR_LIMITS)
      if (source.artifacts[0]?.original?.status!=='available') return held()
      evidence.upload=input.uploadId
      evidence.bundle=upload.bundle_sha256
    }
    if (action==='uploads'||action==='plan') return {...common,operation:'ordinary' as const,effects,evidence}
    if (action==='undo' && Object.keys(input).some(key=>!['planId','reviewedFingerprint'].includes(key))) return held()
    if (typeof input.planId!=='string') return held()
    const row=await planRow(reader,input.planId)
    const snapshot=await loadSnapshot(reader,row)
    const [original]=snapshot.plan.source.artifacts
    if (snapshot.previous!==null || snapshot.plan.source.artifacts.length!==1 || original?.original?.status!=='available'
      || sha256(Buffer.from(original.original.base64,'base64'))!==snapshot.bundleSha256) return held()
    if (['apply','account-preview','undo'].includes(action) && input.reviewedFingerprint!==row.fingerprint)
      throw new ToolRefusal('effect_evidence_unavailable',undefined,{reason:doorReason(action,'review_fingerprint_mismatch')})
    const mapped=snapshot.plan.entries.flatMap(entry=>entry.effects)
    if (mapped.some(effect=>effect.expectedRevision!==undefined || effect.attachment)) return held()
    Object.assign(evidence,{plan:row.id,fingerprint:row.fingerprint,snapshot:row.snapshot_hash,bundle:row.bundle_sha256})
    const imported={plan:row.id,namespace:'pagerduty',reviewedFingerprint:row.fingerprint,originals:'verified'}
    if (action==='apply') return {...common,operation:'import-apply' as const,effects,evidence,import:imported}
    if (action!=='undo') return {...common,operation:'ordinary' as const,effects,evidence}
    const job=row.job_id
    const subject=importPrincipal(ctx)
    if (!job || !await env.DB.prepare(`SELECT 1 FROM oc_effect_import_origins o JOIN ik_jobs j ON j.id=o.job
      JOIN ik_door_namespaces n ON n.installation_id=? AND n.namespace='pagerduty'
      WHERE o.job=? AND o.principal=? AND j.fingerprint=? AND j.state IN ('completed','undoing') AND n.head_id=? AND n.pending_id IS NULL`)
      .bind(IMPORT_DOOR_KEY,job,subject,row.fingerprint,row.id).first()
      || await changedSinceImport(env.DB,job) || await supersededBy(env.DB,job)) return held()
    const live=await env.DB.prepare(`SELECT p.target_kind AS kind,p.target_id AS id,o.data FROM ik_provenance p JOIN move_in_objects o
      ON p.target_kind=o.kind AND p.target_id=o.id WHERE p.job_id=? AND p.reversed=0 ORDER BY p.target_kind,p.target_id`).bind(job).all<{kind:string;id:string;data:string}>()
    const copies=new Map(mapped.map(item=>[canonicalJson([item.targetKind,item.targetId]),sha256(canonicalJson(item.value))]))
    for (const item of live.results) {
      const key=canonicalJson([item.kind,item.id]), retained=copies.get(key)
      const current=sha256(canonicalJson(JSON.parse(item.data)))
      if (current!==retained) return held()
      effects.push({kind:'remove',retention:'replicated',removingResource:'oncall:paused:'+key,removingDigest:current,
        survivingResource:'oncall:snapshot:'+row.id+':'+key,survivingDigest:retained})
    }
    Object.assign(evidence,{job,principal:subject})
    return {...common,operation:'import-undo' as const,effects,evidence,import:{...imported,job,actor:ctx.agent.id,
      business:ctx.grant.business,installation:ctx.grant.installation,head:'current',writes:'unchanged',dependencies:'clear'}}
  }
  const named=(args:Args,ctx:ToolContext)=>prepare(args,ctx).catch(error=>{throw error instanceof DoorError ? doorRefusal(String(args.action),error.code,error.details) : error})
  return {surfaces:modes.map(action=>prefix+action+'.paused'), prepare:named, async execute(args,ctx,fence) {
    const current=await named(args,ctx)
    if (canonicalJson(current.evidence)!==canonicalJson(fence.plan.evidence) || canonicalJson(current.effects)!==canonicalJson(fence.plan.effects)) return held()
    const guarded=sponsorFence(ctx,fence), e=current.evidence
    guarded.sql+=' AND '+importEnabled
    if (e.plan) {
      guarded.sql+=" AND EXISTS(SELECT 1 FROM ik_door_plans p WHERE p.id=? AND p.fingerprint=? AND p.snapshot_hash=? AND p.previous_id IS NULL AND EXISTS(SELECT 1 FROM ik_door_plan_chunks WHERE plan_id=p.id))"
      guarded.values.push(String(e.plan),String(e.fingerprint),String(e.snapshot))
    }
    if (args.action==='plan') {
      guarded.sql+=" AND NOT EXISTS(SELECT 1 FROM ik_door_namespaces WHERE installation_id=? AND namespace='pagerduty' AND head_id IS NOT NULL)"
      guarded.values.push(IMPORT_DOOR_KEY)
    }
    if (args.action==='undo') {
      guarded.sql+=` AND EXISTS(SELECT 1 FROM oc_effect_import_origins o JOIN ik_jobs j ON j.id=o.job
        JOIN ik_door_namespaces n ON n.installation_id=? AND n.namespace='pagerduty' WHERE o.job=? AND o.principal=? AND n.pending_id IS NULL
        AND (n.head_id=? OR (n.head_id IS NULL AND j.state='undone')))`
      guarded.values.push(IMPORT_DOOR_KEY,String(e.job),String(e.principal),String(e.plan))
    }
    await requireFence(env.DB,guarded)
    return run(args,ctx,guarded)
  }}
}
