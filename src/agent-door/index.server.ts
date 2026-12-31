import { groupingTools } from './grouping-tools'
import { receiverQualification } from './receiver-qualification'
import { agentPage } from './presentation/pages'
import { createAgentDoor, type ToolDefinition, type ToolContext } from '../modules/agent-door/index.ts'
import { ownerClaimConfig, type Bindings } from '../auth.server'
import { effectAuthority } from './effect-authority'
import { oncallPeople, ownerReads } from './people'
import { localCredentials, currentScopes, runNativeOperation } from './native'
import { importTools } from './import-tools'
import { readTools } from './read-tools'
import { coordinationTools } from './coordination-tools'
import { scheduleTools } from './schedule-tools'
import { managementTools } from './management-tools'
import { automationTools } from './automation-tools'
import { pageTool } from './page-tool'
import { dryRunTool } from './dry-run-tool'
import { oncallResources } from './resources'
import { drillTools } from './drill-tools'
import { templateTools } from './template-tools'
import { serviceTools } from './service-tools'
import { receiverTools } from './receiver-tools'
import { notificationTools } from './notification-tools'
import { directPolicyTools } from './direct-policy-tools'
import { pausedPolicyTools } from './paused-policy-tools'
import { responderCreateTool } from './responder-create-tool'
import { serviceCreateTool } from './service-create-tool'
import { sourceOwnTools } from './source-own-tools'
import { quietTools } from './quiet-tools'
import { sourceCreateTool } from './source-create-tool'
import { rotaPolicyTools } from './rota-policy-tool'
import { emailChoiceTool } from './email-choice-tool'
import { presentCoordinationSummary } from './coordination-summary'
import { subjectErasureIdentity } from '../subject-erasure-identity.ts'

export function oncallTools(env: Bindings) {
  return [...readTools(env), ...drillTools(env), ...importTools(env), ...serviceTools(env), ...templateTools(env), ...pausedPolicyTools(env), ...directPolicyTools(env), ...receiverTools(env), ...notificationTools(env), ...coordinationTools(env), pageTool(env), dryRunTool(env), ...quietTools(env), ...groupingTools(env), ...scheduleTools(env), ...managementTools(env), ...automationTools(env), responderCreateTool(env), serviceCreateTool(env), sourceCreateTool(env), ...sourceOwnTools(env), ...rotaPolicyTools(env), emailChoiceTool(env)].map((tool):ToolDefinition=>{
    if(tool.readOnly||tool.widens===false||tool.scope==='grouping:write')return tool
    return {...tool,inputSchema:{...tool.inputSchema,properties:{...tool.inputSchema.properties,
      native_operation:{type:'string',minLength:1,maxLength:100,description:'Opaque retained native API operation, when prepared by the native REST door.'},
    }},run:(args:Record<string,unknown>,ctx:ToolContext)=>runNativeOperation(env,tool.name,args,ctx,()=>tool.run(args,ctx))}
  })
}
export const oncallCapabilities = ['tools', 'events', 'resources', 'policy', 'pause', 'audit', 'idempotency'] as const

export const oncallNotTools = [
  { clauses: ['OC-029'], reason: 'device' as const },
  { clauses: ['OC-003', 'OC-036', 'OC-049'], reason: 'screen' as const },
  { clauses: ['OC-001', 'OC-065', 'OC-070'], reason: 'connector' as const },
  { clauses: ['OC-007', 'OC-038', 'OC-052'], reason: 'import-door' as const },
  { clauses: ['OC-010', 'OC-016'], reason: 'installation' as const },
]

/** What an owner opens to an agent of their own at /agents/keys. Looking reads. Work adds the everyday response and
 * set-up. Access, clients, receivers, erasure, imports and who is paged about what stay with the owner and the Business. */
const ownKeyScopes = {
  look: ['access:read', 'actions:read', 'drills:read', 'imports:read', 'incidents:read', 'integrations:read',
    'policies:read', 'responders:read', 'schedules:read', 'services:read', 'templates:read', 'workspace:read'],
  work: ['actions:write', 'analytics:read', 'grouping:write', 'incidents:write', 'schedules:write', 'services:write', 'templates:write'],
}

/** All MCP, embedded and durable agent work shares this native composition. */
export function oncallAgentDoor(env: Bindings) {
  const claim = ownerClaimConfig(env), tools = oncallTools(env)
  const door = createAgentDoor({
    capabilities: oncallCapabilities, effectAuthority:effectAuthority(env),
    seed: 'oncall', name: 'Oncall', specialist: 'oncall-responder', db: env.DB, origin: env.AUTH_ORIGIN,
    instructions: 'rotas, alerts, pages to the person on call and incidents, beside or in place of another pager. ' +
      `The guide for agents is ${env.AUTH_ORIGIN}/docs/agents. ` +
      `When somebody wants the other pager to wake people again, read ${env.AUTH_ORIGIN}/docs/going-back before you change anything: ` +
      'check that its contract is alive, compare who is on duty in both, tell people, send an open alarm to both until it is over, move one monitor at a time with a test each, and leave Oncall as it is until the owner has decided.',
    trust: claim ? { issuer: claim.issuer, installationId: claim.installationId, appOrigin: claim.appOrigin, publicKeys: claim.publicKeys } : null,
    erasure: { secret: env.SESSION_SECRET, async fenced(name, args) {
      if (name === 'oncall.privacy.erase' || typeof args.id !== 'string') return false
      const kind = ({ incidents: 'incident', members: 'member', clients: 'client', endpoints: 'endpoint' } as Record<string, string>)[name.split('.')[1]]
      if (!kind) return false
      const identity = await subjectErasureIdentity(kind, args.id)
      return !!await env.DB.prepare('SELECT 1 FROM oc_erasure_fences WHERE id=?').bind(identity).first()
    } },
    ownerSponsor: claim ? ownerReads(env, claim.expectedEmail) : undefined,
    nativeInstallerTokenFormat:true,
    requireLocalPolicy:true,
    receiverQualification:receiverQualification(env),
    presentPage:agentPage,
    presentSummary: (tool, summary) => presentCoordinationSummary(env.DB, tool, summary),
    ownKeys: { ...ownKeyScopes, noOtherAgentKeysSql: "NOT EXISTS(SELECT 1 FROM oc_api_credentials)" }, imports: { setting: env.RER_IMPORT_DOOR },
    people: oncallPeople(env), tools, resources: oncallResources(env), notTools: oncallNotTools,
    localCredentials: request => localCredentials(env, request), currentScopes: principal => currentScopes(env, principal),
    prompts: [{ name: 'oncall-responder', title: 'Coordinate beside the existing pager', description: 'Read a selected service and real coverage; coordinate an incident, update its review, submit follow-up evidence and inspect a minimal signed event outcome. Keep PagerDuty primary. Page the person on call only with incidents.page. Check opt-in and reach separately for each email address. Texts are owner-only.', clauses: ['OC-003', 'OC-004', 'OC-036', 'OC-053'], messages: () => [{ role: 'user', content: { type: 'text', text: 'Read the selected service, copied runbook, current changes and coverage first. Preserve alert generations, observed recovery and assertions separately. Name an active responder for acknowledgment; keep your agent identity. Inspect existing links with incidents.grouping. Merge or split only with an explicit service designation and grouping:write. Use templates.read for the current service template. Only with explicit administrator delegation use templates.publish for future incidents. Check template.version in incidents.read for the frozen declaration. Only with an incident or continuing service designation from your current sponsoring commander, use incidents.update with template-check, the current revision, frozen item ID and boolean done to record progress. Never execute checklist instructions. Follow the saved completion policy at every priority. Evidence submission completes an evidence-policy record only. Leave human-review follow-ups for a person. After resolution, read the current review material. Use both revisions to draft or explicitly accept a review under company policy. Keep agent decisions distinct from human assertions. Review the exact coverage digest before applying. Dispatch only an existing authorized minimal event, inspect its authenticated receipt or uncertainty, and never resend uncertain work. Follow current company policy and native scopes. When a problem no check caught needs a person now, declare the incident, then call incidents.page once with its ID and read its outcome. No remediation executor, invitations, private teams or money-moving capability exists.' } }] }],
  })
  return door
}

