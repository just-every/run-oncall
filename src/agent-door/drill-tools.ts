import type { Bindings } from '../auth.server'
import { ToolRefusal, type ToolContext, type ToolDefinition, type ClassAndFacts } from '../modules/agent-door/index.ts'
import { nativeAccess, nativeAudit, type NativeAccess } from './native'
import { input, string } from './read-tools'
import { changeHash } from '../changes/credentials'
import { canonical } from '../paging-store'
import { drillPolicy, drillView, managerBinding, readDrill } from '../drills/model'
import { drillEffects, unusedDrill } from '../drills/effects'
import { type EffectFence, requireFence } from './effect-authority'
import { intakePolicy } from '../drills/policy'

const fields = {source:string, service:string}
const target = {...fields, id:{type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'} as const}
const proof = {type:'string',pattern:'^[a-f0-9]{64}$'} as const
const clauses = ['OC-001','OC-065','OC-070']
type Args = Record<string,unknown>

export function drillTools(env: Bindings): ToolDefinition[] {
  async function authority(args: Args, ctx: ToolContext, scope: string) {
    const access=await nativeAccess(env,ctx,scope,args.service)
    if (!ctx.consent || access.client) throw new ToolRefusal('business_required')
    if (access.member.role!=='admin') throw new ToolRefusal('native_authority_required')
    const tenant=await env.DB.prepare("SELECT json_extract(envelope,'$.business') AS business FROM agent_door_state WHERE id=1").first<string>('business')
    if (!tenant) throw new ToolRefusal('business_required')
    const {guard}=access
    guard.sql+=' AND '+managerBinding('?')
    guard.values.push(ctx.person.id,ctx.person.id)
    if (!await env.DB.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.values).first()) throw new ToolRefusal('native_authority_required')
    guard.sql += " AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND json_extract(envelope,'$.business')=?) AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)"
    guard.values.push(tenant,access.state.revision)
    const row=typeof args.id==='string' ? await readDrill(env.DB,args.id) : null
    if (row && (row.tenant!==tenant || row.agent!==ctx.agent.id || row.sponsor!==ctx.person.id ||
      row.source!==args.source || row.service!==args.service)) throw new ToolRefusal('not_found')
    return {access,tenant,row}
  }
  async function inspect(args: Args, ctx: ToolContext, scope: string) {
    const {access,row}=await authority(args,ctx,scope)
    if (args.id && !row) throw new ToolRefusal('not_found')
    return policyView(args,access,row)
  }
  async function policyView(args: Args, access: NativeAccess, row: Awaited<ReturnType<typeof readDrill>>) {
    const ordinary=await intakePolicy(env,access,String(args.source),String(args.service))
    const route=row && await drillView(env,row,ordinary.endpoint)
    const policyRevision=await env.DB.prepare(`SELECT json_extract(envelope,'$.revision') AS revision
      FROM agent_door_state WHERE id=1 AND (${access.guard.sql})`).bind(...access.guard.values).first<number>('revision')
    if (policyRevision===null || !Number.isSafeInteger(policyRevision)) throw new ToolRefusal('revision_conflict')
    const digest=await changeHash(canonical({source:args.source,service:args.service,id:row?.id??null,ordinary,policy:drillPolicy,policyRevision}))
    return {ordinary,route,policy:drillPolicy,policyRevision,digest}
  }
  const inspectEffect=(scope:string)=>async(args:Args,ctx:ToolContext)=>{
    const {access,row}=await authority(args,ctx,scope)
    if (args.id && !row) throw new ToolRefusal('not_found')
    return {access,row,view:await policyView(args,access,row)}
  }
  const readDrillView=async(args:Args,ctx:ToolContext,fence?:EffectFence)=>{
    const result=await inspect(args,ctx,'drills:read')
    if (fence) {
      if (fence.plan.evidence.digest!==result.digest) throw new ToolRefusal('revision_conflict')
      await requireFence(env.DB,fence)
    }
    return {result}
  }
  const read: ToolDefinition = {
    name:'oncall.drills.inspect',title:'Inspect ordinary intake and isolated drill policy',
    description:'Read the current source grant, routing fallback, selected service response and notification rules, and your isolated route and alert. Contact addresses and credentials are excluded.',
    readOnly:true,scope:'drills:read',clauses,classes:['sensitive'],untrusted:true,
    inputSchema:input(target,['source','service']), outputSchema:{type:'object'},
    classify:async(args,ctx)=>{await inspect(args,ctx,'drills:read');return [{class:'sensitive',facts:{measure:1,kind:'intake_and_responder_policy'}}]},
    target:async(args,ctx)=>{await authority(args,ctx,'drills:read');return {kind:'service',id:String(args.service)}},
    run:readDrillView, effectPolicy:drillEffects('inspect',inspectEffect('drills:read'),readDrillView),
  }
  const effects = {
    prepare:'Create a disabled, single-service drill route for this sender',
    enable:'Enable the inspected no-delivery route using its current digest',
    retire:'Remove your drill route and its suppressed alert',
    acknowledge:'Record your acknowledgment of your enabled drill; nobody is paged or notified',
  }
  const writes = Object.entries(effects).map(([action,title]): ToolDefinition=>{
    const risks=(service:string):ClassAndFacts[]=>{
      if(action==='prepare') return [{class:'security',facts:{measure:1,setting:'isolated-intake-credential'}}]
      if(action==='enable') return [{class:'access',facts:{measure:1,direction:'widens'}},{class:'live',facts:{measure:1,service}}]
      if(action==='acknowledge') return [{class:'standard',facts:{measure:1}}]
      return [{class:'access',facts:{measure:1,direction:'narrows'}},{class:'destructive',facts:{measure:1}}]
    }
    const run=async(args:Args,ctx:ToolContext,fence?:EffectFence)=>{
        const {access,tenant,row}=await authority(args,ctx,'drills:write')
        const {guard}=access
        if (fence) {
          guard.sql+=' AND ('+fence.sql+') AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)'
          guard.values.push(...fence.values,Number(fence.plan.evidence.workspaceRevision))
          if (action==='retire') guard.sql+=' AND '+unusedDrill
          if (row) {
            const prepared=fence.plan.evidence.drill as {enabled:boolean;alert:string|null;opened:string|null;recovered:string|null;acknowledged:string|null}
            guard.sql+=' AND EXISTS(SELECT 1 FROM oc_intake_drills existing WHERE existing.id=? AND existing.enabled=? AND existing.alert IS ? AND existing.opened IS ? AND existing.recovered IS ? AND existing.acknowledged IS ?)'
            guard.values.push(row.id,Number(prepared.enabled),prepared.alert,prepared.opened,prepared.recovered,prepared.acknowledged)
          }
        }
        const id=action==='prepare'?crypto.randomUUID():String(args.id)
        const source=String(args.source), service=String(args.service)
        let sql: string, params: (string|number|null)[]
        if (action==='prepare') {
          await intakePolicy(env,access,source,service)
          sql='INSERT INTO oc_intake_drills(id,source,service,tenant,sponsor,agent,consent) SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM oc_intake_drills)<256'
          guard.sql+=' AND NOT EXISTS(SELECT 1 FROM sources WHERE digest=? OR id=?) AND NOT EXISTS(SELECT 1 FROM oc_intake_credentials WHERE key_digest=?) AND NOT EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE key_digest=?)'
          const digest=String(args.credential_sha256)
          guard.values.push(digest,'intake:drill:'+id,digest,digest)
          params=[id,source,service,tenant,ctx.person.id,ctx.agent.id,ctx.consent??null]
        } else {
          if (!row) throw new ToolRefusal('not_found')
          if (action==='enable') {
            const view=await policyView(args,access,row)
            if (view.digest!==args.digest) throw new ToolRefusal('revision_conflict')
          }
          if (action==='acknowledge' && !row.enabled) throw new ToolRefusal('drill_not_enabled','Enable the drill route before acknowledging it')
          const grant=fence ? ctx.grant : undefined
          if (action==='enable' && fence && (!grant || grant.catalogue==='rer-agent-classes/2' && !grant.receiver))
            throw new ToolRefusal('receiver_unqualified')
          const continuation=grant && (grant.catalogue==='rer-agent-classes/1'
            ? {catalogue:grant.catalogue,email:grant.email,seq:grant.seq,revision:grant.revision,digest:grant.policyDigest}
            : {catalogue:grant.catalogue,email:grant.email,claim:grant.receiver,scopes:ctx.scopes})
          sql=(action==='acknowledge'?'UPDATE oc_intake_drills SET acknowledged=coalesce(acknowledged,?)':action==='enable'?"UPDATE oc_intake_drills SET enabled=1,consent=?,receiver_grant=?,grant_subject=?,grant_expires=?,effect_seq=CASE WHEN ? THEN (SELECT json_extract(envelope,'$.seq') FROM agent_door_state WHERE id=1) END,settings_token=CASE WHEN ? THEN (SELECT token FROM bs_settings WHERE singleton=1) END,policy_revision=(SELECT json_extract(envelope,'$.revision') FROM agent_door_state WHERE id=1)":'DELETE FROM oc_intake_drills')+
            ' WHERE id=? AND source=? AND service=? AND tenant=? AND sponsor=? AND agent=?'+(action==='acknowledge'?' AND enabled=1':'')
          params=[...(action==='enable'?[ctx.consent??null,continuation?JSON.stringify(continuation):null,fence?ctx.grant!.subject:null,fence?ctx.grant!.expires:null,Number(!!fence),Number(!!fence)]:action==='acknowledge'?[new Date().toISOString()]:[]),id,source,service,tenant,ctx.person.id,ctx.agent.id]
        }
        nativeAudit(env,ctx,'drill.'+action,id)
        const write=env.DB.prepare(sql+' AND ('+guard.sql+') RETURNING id').bind(...params,...guard.values)
        const statements=[write]
        if (action==='prepare') statements.push(env.DB.prepare(`INSERT INTO oc_intake_credentials(source,key_digest)
          SELECT 'drill:'||id,? FROM oc_intake_drills WHERE id=?`).bind(String(args.credential_sha256),id))
        const [changed]=await env.DB.batch<{id:string}>(statements)
        if (changed.results[0]?.id!==id) throw new ToolRefusal('revision_conflict','Authority, capacity or configuration changed, or the credential is already in use')
        return {result:{id,source,service,state:action==='prepare'?'disabled':action==='enable'?'enabled':action==='acknowledge'?'acknowledged':'retired'}}
      }
    return {
      name:'oncall.drills.'+action,title,description:title+'. Requires current native administrator authority and explicit drill permission.',
      readOnly:false,scope:'drills:write',clauses,classes:risks('').map(r=>r.class),
      inputSchema:action==='prepare'?input({...fields,credential_sha256:proof},['source','service','credential_sha256']):
        action==='enable'?input({...target,digest:proof},['source','service','id','digest']):input(target,['source','service','id']),
      outputSchema:{type:'object'},
      classify:async(args,ctx,completed)=>{
        const {access,row}=await authority(args,ctx,'drills:write')
        if (action!=='prepare' && !row && !completed) throw new ToolRefusal('not_found')
        if (action==='prepare' || action==='enable') await intakePolicy(env,access,String(args.source),String(args.service))
        return risks(String(args.service))
      },
      authority:async(args,ctx)=>{
        await authority(args,ctx,'drills:write')
        return {subject:'intake-drill:'+String(args.id??'prepared'),widens:action==='enable'}
      },
      summary:async(args,ctx)=>{
        const {row}=await authority(args,ctx,'drills:write')
        return {target:{id:String(args.service)},items:[title,String(args.source),...(row?[row.id]:[]),
          ...(action==='enable'?[String(args.digest)]:[])]}
      },
      target:async(args,ctx)=>{await authority(args,ctx,'drills:write');return {kind:'service',id:String(args.service)}},
      run,effectPolicy:drillEffects(action,inspectEffect('drills:write'),run),
    }
  })
  return [read,...writes]
}
