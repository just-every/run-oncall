import type {Bindings} from '../auth.server'
import {changeHash} from '../changes/credentials'
import {canonical} from '../paging-store'
import {notificationRulesView,writeNotificationRules,type NotificationRules} from '../family/response-operations/on-call-notifications/rules'
import {ToolRefusal,type ToolContext} from '../modules/agent-door/index'
import {nativeActor,nativeAudit,persistNative,type NativeAccess} from './native'

type Addition={id:string;member:string;revision:number;rules:string;contacts:string}
const principal=(ctx:ToolContext)=>changeHash(JSON.stringify([ctx.agent.id,ctx.person.id,ctx.clientId,ctx.consent]))
const unpack=(a:Addition)=>({...a,rules:JSON.parse(a.rules) as string[],contacts:JSON.parse(a.contacts) as string[]})
export async function additions(env:Bindings,ctx:ToolContext,member:string) {
  const rows=await env.DB.prepare('SELECT id,member,revision,rules,contacts FROM oc_notification_additions WHERE member=? AND principal=? ORDER BY revision')
    .bind(member,await principal(ctx)).all<Addition>()
  return rows.results.map(unpack)
}
/** The committed outcome of one agent operation, joined to its rule change by the write token. */
export async function receipt(env:Bindings,ctx:ToolContext,tool:string,args:Record<string,unknown>,result:unknown) {
  const digest=await changeHash(canonical(args))
  return (token:string)=>env.DB.prepare(`INSERT INTO oc_notification_receipts(operation,agent,tool,digest,result)
    SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)`)
    .bind(ctx.operationId,ctx.agent.id,tool,digest,JSON.stringify(result),token)
}
/** Read-only recovery: the original result when this exact operation committed, else null. */
export async function committed(env:Bindings,ctx:ToolContext,tool:string,args:Record<string,unknown>) {
  const row=await env.DB.prepare('SELECT agent,tool,digest,result FROM oc_notification_receipts WHERE operation=?')
    .bind(ctx.operationId).first<{agent:string;tool:string;digest:string;result:string}>()
  if(!row||row.agent!==ctx.agent.id||row.tool!==tool||row.digest!==await changeHash(canonical(args)))return null
  return JSON.parse(row.result) as unknown
}
export async function outstanding(env:Bindings,member:string) {
  // Include orphaned and uncertain deliveries, even after a settings undo.
  return (await env.DB.prepare(`WITH records AS (
    SELECT a.id alert,json_extract(r.value,'$.id') record,json_extract(r.value,'$.rule.id') rule,
      json_extract(r.value,'$.contact.type') channel,json_extract(r.value,'$.state') state
    FROM oc_alerts a,json_each(a.data,'$.onCall.records') r WHERE json_extract(r.value,'$.member')=?
  ) SELECT alert,rule,channel,'pending' status,record id FROM records WHERE state='pending'
  UNION ALL SELECT d.alert,r.rule,r.channel,CASE d.status WHEN 'failed' THEN 'unknown' ELSE d.status END,d.id
    FROM oc_page_deliveries d LEFT JOIN records r ON d.id=r.channel||':'||r.record
    WHERE d.member=? AND (d.status IN ('sending','retry') OR (d.status='failed' AND d.detail LIKE '%unknown%'))
    ORDER BY 1,5`).bind(member,member).all<{rule:string|null;status:string}>()).results
}
export async function append(env:Bindings,access:NativeAccess,ctx:ToolContext,member:string,delta:NotificationRules,all:NotificationRules,
  finish:(result:{stored:ReturnType<typeof notificationRulesView>;addition:{id:string;member:string;revision:number;rules:string[];contacts:string[]}})=>Promise<(token:string)=>D1PreparedStatement>) {
  const before=notificationRulesView(access.state,member)
  const actor=nativeActor(access,ctx)
  const stored=writeNotificationRules(access.state,access.member,member,
    {revision:before.revision,...all},new Date(ctx.now()).toISOString())
  const audit=access.state.audit.at(-1)!
  audit.actor=actor.id
  audit.metadata={agent:actor.agent}
  nativeAudit(env,ctx,'notification-rules',member)
  const who=await principal(ctx),id=crypto.randomUUID()
  const contacts=delta.contacts.map(c=>c.id),rules=delta.rules.map(r=>r.id)
  const dependencies=[...new Set([...contacts,...delta.rules.map(r=>r.contact)])]
  audit.text+=' · addition '+id+' · '+delta.rules.filter(rule=>rule.enabled===false).length+' held of '+rules.length+' added'
  const addition={id,member,revision:stored.revision,rules,contacts}
  const done=await finish({stored,addition})
  await persistNative(env,access,token=>[done(token),env.DB.prepare(`INSERT INTO oc_notification_additions
    (id,member,sponsor,principal,revision,rules,contacts,dependencies)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)`)
    .bind(id,member,access.member.id,who,stored.revision,JSON.stringify(rules),JSON.stringify(contacts),JSON.stringify(dependencies),token)])
  return {stored,addition}
}

/** What removing one intact addition takes out and keeps, or null when it is no longer intact. */
export function removal(row:ReturnType<typeof notificationRulesView>,a:{rules:string[];contacts:string[]}) {
  if(!row.active || a.rules.some(id=>!row.rules.some(r=>r.id===id)) || a.contacts.some(id=>!row.contacts.some(c=>c.id===id)))return null
  const rules=row.rules.filter(r=>!a.rules.includes(r.id))
  const contacts=row.contacts.filter(c=>!a.contacts.includes(c.id)||rules.some(r=>r.contact===c.id))
  return {rules,contacts,removed:{rules:row.rules.filter(r=>a.rules.includes(r.id)),contacts:row.contacts.filter(c=>!contacts.includes(c))},
    kept:contacts.filter(c=>a.contacts.includes(c.id))}
}
export function subtract(access:Pick<NativeAccess,'state'|'member'|'guard'>,a:ReturnType<typeof unpack>,at:number) {
  const row=notificationRulesView(access.state,a.member),next=removal(row,a)
  if(!next)throw new ToolRefusal('revision_conflict')
  access.guard.sql+=' AND EXISTS(SELECT 1 FROM oc_notification_additions WHERE id=? AND member=? AND sponsor=?)'
  access.guard.values.push(a.id,a.member,access.member.id)
  const saved=writeNotificationRules(access.state,access.member,a.member,{revision:row.revision,rules:next.rules,contacts:next.contacts},new Date(at).toISOString())
  access.state.audit.at(-1)!.text+=' · removed addition '+a.id+' · existing work unchanged'
  return saved
}
