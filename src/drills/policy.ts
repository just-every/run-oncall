import type { Bindings } from '../auth.server'
import { type NativeAccess } from '../agent-door/native'
import { ToolRefusal } from '../modules/agent-door/index.ts'
import { servicePolicy } from '../family/response-operations/escalation'
import { importedWindow, insideWindow } from '../family/response-operations/imported-window'
import { coverage, scheduleServices } from '../family/response-operations/schedules'
import { memberNotificationRules } from '../family/response-operations/on-call-notifications/rules'
import { pagingSnapshot } from '../paging-store'
import { pagingMailMode } from '../mail.server.mjs'
import { unmatchedRotaPrimary } from '../family/response-operations/on-call-notifications/model'
import { serviceUrgency } from '../urgency/model'
import { pagingInputs } from '../paging/channels'

/** A key spanning another grant cannot disclose its ordered rules or catch-all. */
export async function intakePolicy(env: Bindings, access: NativeAccess, source: string, service: string) {
  const {state} = access
  const key = source.startsWith('intake:') && state.intakeSources?.find(s => 'intake:'+s.id === source)
  const native = source.startsWith('native:') ? await env.DB.prepare('SELECT scopes,(signing_custody IS NOT NULL OR signing_secret IS NOT NULL) AS signed FROM sources WHERE id=?')
    .bind(source.slice(7)).first<{scopes:string;signed:number}>() : null
  if ((!key || !key.active || !['native','pagerduty'].includes(key.provider)) && !native) throw new ToolRefusal('not_found')
  const scope: string[] = key ? key.routing?.scope ?? [key.service] : JSON.parse(native!.scopes)
  if (!scope.includes(service) || !scope.every(id=>access.services.includes(id))) throw new ToolRefusal('not_found')
  if (native) {
    access.guard.sql += ' AND EXISTS(SELECT 1 FROM sources WHERE id=? AND scopes=? AND (signing_custody IS NOT NULL OR signing_secret IS NOT NULL)=?)'
    access.guard.values.push(source.slice(7),native.scopes,native.signed)
  } else if (key) {
    const custody = '(EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=?) OR EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=?))'
    if (!await env.DB.prepare('SELECT 1 WHERE '+custody).bind(key.id,key.id).first()) throw new ToolRefusal('not_found')
    access.guard.sql += ' AND '+custody
    access.guard.values.push(key.id,key.id)
  }
  const routing = key && key.routing?.versions.at(-1)
  const endpoint = key && key.provider === 'pagerduty' ? '/v2/enqueue' : '/api/ingress/'+encodeURIComponent(key ? source : source.slice(7))
  const ordinary = state.services.find(s=>s.id===service)!
  const {archive, revision,workspace} = await pagingSnapshot(env.DB)
  if (workspace.revision !== state.revision) throw new ToolRefusal('revision_conflict')
  access.guard.sql += ' AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)'
  access.guard.values.push(revision)
  const now=Date.now()
  const escalation = servicePolicy(archive.policies,service)
  const rotas = archive.schedules.filter(s=>scheduleServices(s).includes(service)).map(s=>{
    const {primary,backup} = coverage(s,state.members,now)
    return {id:s.id,revision:s.revision,primary,backup}
  })
  const policies = state.policies.filter(p=>p.service===service)
  const windows = new Set(policies.filter(importedWindow).map(p=>p.id))
  const responders = new Set([...rotas.flatMap(s=>[s.primary,s.backup]),escalation?.thirdStep,...policies.filter(p=>!windows.has(p.id)).map(p=>p.owner)].filter((id): id is string=>Boolean(id)))
  const response = ordinary.responsePolicies?.at(-1)
  const fallbackRecipient=escalation ? rotas.find(r=>r.id===escalation.scheduleId)?.primary : unmatchedRotaPrimary(state,service,archive.schedules,now)?.primary
  const urgency=Object.fromEntries(['info','warning','critical'].map(severity=>
    [severity,serviceUrgency(state,service,severity,new Date(now).toISOString()).urgency]))
  const authentication=native ? native.signed?'signed':'bearer' : key && key.provider==='pagerduty'?'routing_key':key && key.authentication || 'bearer'
  const nativeFallback = scope.length === 1 ? scope[0] : 'explicit authorized service required'
  const ordinaryRouting = routing ? {
    version: routing.version,
    rules: routing.rules,
    fallback: routing.catchAll,
    unroutedOwner: routing.catchAll === null && key ? key.routing?.owner : null,
  } : {rules: [], fallback: key ? key.service : nativeFallback}

  return {endpoint,scope,authentication,unmatchedRecipient:fallbackRecipient??null,urgency,routing:ordinaryRouting,
    service, coordination:policies.map(({id,version,severity,action,owner,suppressionWindow,correlation})=>{
      const effective=suppressionWindow ? insideWindow(suppressionWindow,now) ? 'suppress':windows.has(id) ? 'unmatched':'route' : action
      const available=state.members.some(m=>m.id===owner && m.active && ['admin','responder'].includes(m.role))
      return {id,version,severity,action,owner,suppressionWindow:suppressionWindow??null,correlation:correlation??null,
        currentAction:effective==='route' && !available ? 'unmatched' : effective}
    }),
    rotas, escalation: escalation ? {schedule:escalation.scheduleId,secondStep:escalation.secondStep??'backup',
      primaryWaitSeconds:escalation.primaryWaitSeconds,backupWaitSeconds:escalation.backupWaitSeconds,
      retrySeconds:escalation.retrySeconds,maxAttempts:escalation.maxAttempts,
      ...(escalation.thirdStep?{thirdStep:escalation.thirdStep}:{})} : null,
    channels:pagingInputs(env),emailRecipients:pagingMailMode(env),textRecipients:pagingInputs(env).text?'owner':null, notifications:[...responders].sort().map(member=>{
      const {rules,contacts}=memberNotificationRules(state,member)
      return {member,rules:rules.map(r=>({urgency:r.urgency,delayMinutes:r.delayMinutes,channel:contacts.find(c=>c.id===r.contact)?.type}))}
    }), defaultResponse:response?.defaultMode??'alert-only', responseRules:response?.rules??[],
    acknowledgmentTimeoutMinutes:ordinary.ackTimeouts?.at(-1)?.minutes??0, recovery:response?.recoveredNotice??'silent'}
}
