import type { Bindings } from '../auth.server'
import { runImport } from '../move-in/owner-door'
import { ToolRefusal, type ToolDefinition } from '../modules/agent-door/index'
import { nativeAccess, nativeAudit, nativeCall } from './native'

const actions = ['uploads', 'plan', 'account-preview', 'apply', 'reconcile', 'account-adopt']
const scope = 'imports:write'

/** Reuse the bounded PagerDuty import workflow under the agent's live native authority. */
export function importTools(env: Bindings): ToolDefinition[] {
  return [{
    name:'oncall.imports.pagerduty', title:'Move a saved PagerDuty account',
    description:'Upload checksummed chunks, plan the file, preview workspace adoption with reviewed peopleLinks, apply the paused import, reconcile it, and adopt using both preview fingerprints.',
    scope, readOnly:false, classes:['standard'], clauses:['OC-038','OC-040'], untrusted:true,
    inputSchema:{type:'object', properties:{
      action:{type:'string',enum:actions}, input:{type:'object'},
    }, required:['action','input'], additionalProperties:false},
    outputSchema:{type:'object'},
    async classify(_args,ctx) {
      await nativeAccess(env,ctx,scope,undefined,true)
      return [{class:'standard',facts:{measure:1}}]
    },
    summary:args=>({target:{name:'PagerDuty saved import'},items:[String(args.action)]}),
    async run(args,ctx) {
      const {member,guard}=await nativeAccess(env,ctx,scope,undefined,true)
      const input=args.input as Record<string,unknown>, origin=env.AUTH_ORIGIN
      nativeAudit(env,ctx,'import.pagerduty',typeof input.planId==='string'?input.planId:'pagerduty')
      const request=new Request(new URL('/api/operator/import/'+args.action,origin), {
        method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Import-Source':'pagerduty'},body:JSON.stringify(input),
      })
      const authority=()=>({
        sql:`(${guard.sql}) AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0 AND owner_id IS NOT NULL)`,
        params:guard.values,
      })
      const response=await nativeCall(()=>runImport(request,env,member,authority,true))
      const result=await response.json() as {code?:string;error?:string}
      if(!response.ok)throw new ToolRefusal(result.code ?? result.error ?? 'import_refused',result.error,{reason:result.error})
      return {result}
    },
  }]
}
