import type {Bindings} from '../auth.server'
import {command} from '../family/response-operations/domain'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {nativeAccess,nativeActor,nativeAudit,nativeCall,persistNative} from './native'
import {input,standard} from './read-tools'

const id={type:'string',minLength:1,maxLength:100,pattern:'^[A-Za-z0-9][A-Za-z0-9_.:-]*$'} as const
const load=async(env:Bindings,ctx:ToolContext,args:Record<string,unknown>)=>{
  const access=await nativeAccess(env,ctx,'services:write',undefined,true)
  if(access.state.services.some(s=>s.id===args.id))throw new ToolRefusal('revision_conflict','A service with this ID exists')
  return access
}
/** A new coordination record. Links and runbooks are inert; it pages nothing until a rota policy is saved for it. */
export function serviceCreateTool(env:Bindings):ToolDefinition {
  return {
    name:'oncall.services.create',title:'Create a service',scope:'services:write',readOnly:false,classes:['standard'],clauses:['OC-023','OC-061'],untrusted:true,
    description:'Create a native service with an unused ID. The environment cannot change afterwards. Owner is an active responder ID or null. Links and runbooks are inert text; this never pages or executes anything.',
    inputSchema:input({id,name:{type:'string',minLength:1,maxLength:200},environment:{type:'string',minLength:1,maxLength:100},owner:{type:['string','null'],maxLength:100},
      runbook:{type:'array',items:{type:'string',minLength:1,maxLength:500},maxItems:30},pager:{type:'string',maxLength:2000},revision:{const:0}},['id','name','environment','owner','runbook','pager','revision']),
    outputSchema:{type:'object'},revisionType:'integer',revision:async()=>0,
    classify:(args,ctx,completed)=>nativeCall(async()=>{if(completed)return [...completed];await load(env,ctx,args);return standard}),
    target:args=>({kind:'service',id:String(args.id)}),
    summary:args=>({target:{id:String(args.id),name:String(args.name)},items:['Create service in '+args.environment,JSON.stringify({owner:args.owner,pager:args.pager,runbook:args.runbook})]}),
    run:(args,ctx)=>nativeCall(async()=>{
      const access=await load(env,ctx,args),{revision:_r,...fields}=args as any
      const result=command(access.state,nativeActor(access,ctx),{...fields,type:'service'}) as {id:string}
      nativeAudit(env,ctx,'service.create',result.id);await persistNative(env,access)
      const uri='oncall://services/'+encodeURIComponent(result.id);ctx.emit('service.changed',uri)
      return {result,resources:[{uri,name:String(args.name)}]}
    }),
  }
}
