import type { Bindings } from '../auth.server'
import { adoptionPeople, runImport } from '../move-in/owner-door'
import { ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { nativeAccess, nativeAudit, nativeCall } from './native'

import { receiverSponsor } from './receiver-sponsor'
import { importEffects, importPrincipal } from './import-effects'
import { bringsRecords, importsAllowed, importsOpen } from '../move-in/import-switch'
import { doorReason, importInputSchema, inputReason } from './import-input'
import type { EffectFence } from './effect-authority'

const scope = 'imports:write'

/** Reuse the bounded PagerDuty import workflow under the agent's live native authority. */
export function importTools(env: Bindings): ToolDefinition[] {
  async function current(args: Record<string,unknown>,ctx:ToolContext) {
    if (args.action==='undo' && ctx.grant?.catalogue!=='rer-agent-classes/2') throw new ToolRefusal('insufficient_scope')
    const access=await nativeAccess(env,ctx,scope,undefined,true)
    // /1 calls never meet the /2 effect policy's own check (import-effects prepare/execute), so the switch is held here and in the write predicate.
    if(ctx.grant?.catalogue!=='rer-agent-classes/2'){
      if(!await importsOpen(env,args.action)) throw new ToolRefusal('import_disabled')
      access.guard.sql+=' AND '+await importsAllowed(env,args.action)
    }
    if(args.action==='account-adopt' && !ctx.scopes.includes('access:write')) throw new ToolRefusal('insufficient_scope')
    const reason=inputReason(String(args.action),args.input as Record<string,unknown>)
    if(reason){
      if(!await importsOpen(env,args.action)) throw new ToolRefusal('import_disabled')
      throw new ToolRefusal('invalid_arguments',reason,{reason})
    }
    return access
  }
  async function affected(args:Record<string,unknown>,ctx:ToolContext) {
    const {member}=await current(args,ctx)
    const {planId,reviewedFingerprint}=args.input as {planId:string;reviewedFingerprint:string}
    return nativeCall(()=>adoptionPeople(env.DB,member.id,planId,reviewedFingerprint))
  }
  async function run(args:Record<string,unknown>,ctx:ToolContext,fence?:EffectFence) {
      const access=await current(args,ctx)
      const {member,guard}=access
      if (fence) {
        guard.sql+=' AND ('+fence.sql+')'
        guard.values.push(...fence.values)
      } else {
        // The queued /1 operator workflow uses native admin authority. Bind its
        // decision to the transaction so adoption cannot race an earlier call.
        const policy=ctx.decidedPolicy
        if (!policy || ctx.grant?.catalogue==='rer-agent-classes/2') throw new ToolRefusal('policy_changed')
        guard.sql+=' AND NOT EXISTS(SELECT 1 FROM agent_door_effect_head WHERE id=1)'
        if (policy.source==='business') {
          guard.sql+=` AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0
            AND json_extract(envelope,'$.catalogue')='rer-agent-classes/1' AND json_extract(envelope,'$.document.catalogue')='rer-agent-classes/1'
            AND json_extract(envelope,'$.revision')=? AND json_extract(envelope,'$.paused')=0 AND json_extract(envelope,'$.exp')>unixepoch()
            AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?)
            AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?))`
          guard.values.push(policy.revision,ctx.agent.id,ctx.consent??null)
        } else {
          guard.sql+=` AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0 AND local_revision=?
            AND (local_document IS NULL OR json_extract(local_document,'$.catalogue')='rer-agent-classes/1'))`
          guard.values.push(policy.revision)
        }
      }
      const input=args.input as Record<string,unknown>, origin=env.AUTH_ORIGIN
      nativeAudit(env,ctx,'import.pagerduty',typeof input.planId==='string'?input.planId:'pagerduty')
      const request=new Request(new URL('/api/operator/import/'+args.action,origin), {
        method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Import-Source':'pagerduty'},body:JSON.stringify(args.action==='undo'?{planId:input.planId}:input),
      })
      const authority=()=>({
        sql:`(${guard.sql}) AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0 AND owner_id IS NOT NULL)`,
        params:guard.values,
      })
      const sponsor=async()=>JSON.stringify([await receiverSponsor(env,access),ctx.agent.id,ctx.clientId,ctx.consent])
      const response=await nativeCall(()=>runImport(request,env,member,authority,true,fence?importPrincipal(ctx):undefined,sponsor))
      const result=await response.json() as {code?:string;error?:string;details?:{reason?:unknown}}
      // A switch closed inside the write aborts the batch as the kit's generic conflict; say why.
      if(fence && !response.ok && result.error==='import_door_conflict'
        && !await importsOpen(env,args.action))throw new ToolRefusal('import_disabled')
      // Oncall's own refusals carry a sentence beside their code. The import door's carry a code alone.
      if(!response.ok)throw new ToolRefusal(result.code ?? result.error ?? 'import_refused',result.error,
        {reason:result.code || !result.error ? result.error : doorReason(String(args.action),result.error,result.details)})
      return {result}
  }
  return [{
    name:'oncall.imports.pagerduty', title:'Move a saved PagerDuty account',
    description:'Upload checksummed chunks, plan the file, apply the paused import, reconcile it, preview workspace adoption with reviewed peopleLinks, and adopt using both preview fingerprints. Adoption requires access:write and a company policy permitting wider access for the reviewed people. The guide “Move a PagerDuty account into Oncall” shows each call.',
    scope, readOnly:false, imports:args=>bringsRecords(args.action), classes:['standard','access'], clauses:['OC-038','OC-040'], untrusted:true,
    inputSchema:importInputSchema,
    outputSchema:{type:'object'},
    async classify(args,ctx) {
      if(args.action==='account-adopt') {
        const people=await affected(args,ctx)
        return [{class:'access',facts:{measure:people.length,direction:'widens'}}]
      }
      await current(args,ctx)
      return [{class:'standard',facts:{measure:1}}]
    },
    async authority(args,ctx) {
      if(args.action!=='account-adopt') return null
      const people=await affected(args,ctx)
      const subject=people.find(({id})=>id===ctx.agent.id || id===ctx.person.id)?.id
      return {subject:subject??'pagerduty-import:'+String((args.input as Record<string,unknown>).planId),widens:people.length>0}
    },
    summary:async(args,ctx)=>{
      if(args.action!=='account-adopt') return {target:{name:'PagerDuty saved import'},items:[String(args.action)]}
      const people=await affected(args,ctx),input=args.input as Record<string,unknown>
      const links=(input.peopleLinks??{}) as Record<string,string>,names=(rows:typeof people)=>rows.map(row=>row.name).join(', ')
      const linked=people.filter(row=>Object.hasOwn(links,row.source)),added=people.filter(row=>!linked.includes(row))
      const lines=[['Already here, unchanged',linked],['New administrators',added.filter(row=>row.role==='admin')],['New responders',added.filter(row=>row.role==='responder')],
        ['New viewers',added.filter(row=>row.role==='viewer')],['Added without access',added.filter(row=>!row.role)]] as const
      return {target:{id:String(input.planId),name:'PagerDuty workspace adoption'},items:[
        'Publish native membership, team access and active status subscriptions',
        `Reviewed people: ${people.length}`,...lines.filter(([,rows])=>rows.length).map(([title,rows])=>`${title}: ${names(rows)}`),
        ...added.some(row=>row.role==='admin')?['The link in a page signs in responders only. A new administrator needs their own sign-in to open an alert']:[],`Plan: ${input.reviewedFingerprint}`,`Workspace: ${input.workspaceFingerprint}`,
      ]}
    },
    run, effectPolicy:importEffects(env,run),
  }]
}
