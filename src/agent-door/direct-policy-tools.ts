import type { Bindings } from '../auth.server'
import { policyServices } from '../family/response-operations/escalation'
import { stopOnCall } from '../family/response-operations/on-call-notifications/model'
import { ToolRefusal, type ClassAndFacts, type JsonSchema, type JsonSchemaObject, type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { pagingSnapshot } from '../paging-store'
import { changeDirect, directPolicies, type DirectPolicy, type Strategy } from '../schedule-coordination/direct'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative } from './native'
import { policyExecutionAccess } from './policy-access'

type Args = Record<string, unknown>
type Assignment = {members: string[]; strategy: Strategy}
type Activation = {services: string[]; levels: Assignment[]; texting: boolean}
const object = (properties: Record<string, JsonSchema>): JsonSchemaObject =>
  ({type:'object', properties, required:Object.keys(properties), additionalProperties:false})
const id: JsonSchema = {type:'string', minLength:1, maxLength:100}
const ids: JsonSchema = {type:'array', items:id, minItems:1, uniqueItems:true}
const assignment = object({members:ids, strategy:{enum:['assign_to_everyone','round_robin']}})
const activation = object({services:ids, levels:{type:'array', items:assignment, minItems:1, maxItems:20}, texting:{type:'boolean'}})
const read = 'policies:read', write = 'policies:write'

function view(policy: DirectPolicy) {
  const {id,revision,active,data} = policy
  return {id, revision, active, services:data.services, repeatCount:data.repeatCount, texting:data.texting ?? null,
    levels:data.levels.map(l=>({members:l.targets.map(t=>t.member), delayMinutes:l.delayMinutes,
      sourceStrategy:l.sourceStrategy, strategy:l.strategy, next:l.strategy==='round_robin'?l.targets[l.cursor].member:null}))}
}

function checked(policy: DirectPolicy, args: Args) {
  if (args.revision!==policy.revision || policy.active===(args.activation!==null)) throw new ToolRefusal('revision_conflict')
  const decision = args.activation as Activation|null
  if (decision===null) return null
  const shape = view(policy)
  const equal = (a:string[],b:string[]) => a.length===b.length && a.every((v,i)=>v===b[i])
  if (!equal(decision.services,shape.services) || decision.levels.length!==shape.levels.length ||
    decision.levels.some(({members,strategy},i)=>!equal(members,shape.levels[i].members) ||
      shape.levels[i].sourceStrategy!==null && strategy!==shape.levels[i].sourceStrategy))
    throw new ToolRefusal('invalid_arguments')
  return decision
}

/** Use the same Business policy fence and current native admin sponsor as the
 * paused tools, plus both workspace and paging revisions for a live change. */
export function directPolicyTools(env: Bindings): ToolDefinition[] {
  const base = {clauses:['OC-027','OC-038'],untrusted:true,outputSchema:{type:'object' as const}}
  const find = (rows: DirectPolicy[], args: Args) => {
    const row = rows.find(p=>p.id===args.id)
    if (!row) throw new ToolRefusal('not_found')
    return row
  }
  const current = async (args: Args, ctx: ToolContext, scope=write) =>
    find(directPolicies((await nativeAccess(env,ctx,scope,undefined,true)).state),args)
  const facts = (row: DirectPolicy): ClassAndFacts[] => [
    {class:'standard',facts:{measure:1}},
    {class:'sensitive',facts:{kind:'on-call participants',measure:new Set(row.data.levels.flatMap(l=>l.targets.map(t=>t.member))).size}},
  ]
  return [{
    ...base, name:'oncall.policies.read_direct', scope:read, title:'Read a service-bound direct escalation',
    description:'Read the adopted policy by native ID, ordered service and member IDs, waits, repeat count, assignments, texting decision and current revision. Null means no explicit choice.',
    readOnly:true, classes:['standard','sensitive'], inputSchema:object({id}),
    classify:async (args,ctx)=>facts(await current(args,ctx,read)),
    run:async (args,ctx)=>{
      const {state,guard}=await policyExecutionAccess(env,ctx,read)
      if (!await env.DB.prepare('SELECT 1 WHERE '+guard.sql+' AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)').bind(...guard.values,state.revision).first())
        throw new ToolRefusal('revision_conflict')
      return {result:view(find(directPolicies(state),args))}
    },
  },{
    ...base, name:'oncall.policies.set_direct', scope:write, title:'Enable or pause a direct escalation',
    description:'Use the current native revision. To enable for new alerts, supply the company’s ordered service and member IDs, strategy for every level and explicit texting decision. Existing channel limits still apply. Never infer missing decisions. Use activation:null to pause and stop further steps.',
    readOnly:false, classes:['standard','sensitive','live'], revisionType:'integer',
    inputSchema:object({id,revision:{type:'integer',minimum:1},activation:{anyOf:[activation,{type:'null'}]}}),
    target:async (args,ctx)=>({kind:'direct-policy',id:(await current(args,ctx)).id}),
    revision:async (args,ctx)=>(await current(args,ctx)).revision,
    classify:async (args,ctx)=>{
      const row=await current(args,ctx)
      return [...facts(row),{class:'live',facts:{measure:1,service:row.id}}]
    },
    summary:async (args,ctx)=>{
      const row=await current(args,ctx), choice=checked(row,args)
      return {target:{id:row.id},items:[
        (choice?'Enable for new alerts':'Pause and stop further steps')+' on '+row.data.services.join(', '),
        'Revision '+row.revision, ...(choice?['Texting '+(choice.texting?'allowed by policy':'off'),...choice.levels.map((l,i)=>'Level '+(i+1)+' '+l.strategy+' '+l.members.join(', '))]:[]),
      ]}
    },
    run:(args,ctx)=>nativeCall(async ()=>{
      const access=await policyExecutionAccess(env,ctx,write), snapshot=await pagingSnapshot(env.DB)
      if (snapshot.workspace.revision!==access.state.revision) throw new ToolRefusal('revision_conflict')
      const state=access.state=snapshot.workspace
      const decision=checked(find(directPolicies(state),args),args)
      const row=changeDirect(state,{action:'direct-escalation',id:args.id,revision:args.revision,active:!!decision,
        strategies:decision?.levels.map(l=>l.strategy)??[]},snapshot.archive.policies.flatMap(policyServices))
      if (decision) row.data.texting=decision.texting
      stopOnCall(state,ctx.now())
      const actor=nativeActor(access,ctx)
      state.audit.push({id:crypto.randomUUID(),actor:actor.id,at:new Date(ctx.now()).toISOString(),kind:'direct-escalation',
        text:'Direct escalation '+row.id+' revision '+row.revision+(decision?' enabled with texting '+(decision.texting?'allowed':'off'):' paused'),metadata:{agent:actor.agent}})
      access.guard.sql+=' AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)'
      access.guard.values.push(snapshot.revision)
      nativeAudit(env,ctx,'schedule.direct-escalation',row.id)
      await persistNative(env,access,token=>[env.DB.prepare('UPDATE paging_control SET revision=revision+1,write_token=? WHERE id=1 AND revision=? AND EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)').bind(token,snapshot.revision,token)])
      return {result:view(row)}
    }),
  }]
}
