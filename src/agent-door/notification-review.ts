import type {Bindings} from '../auth.server'
import {loadWorkspace,workspaceWrite} from '../workspace-store'
import {ToolRefusal,type ToolDefinition} from '../modules/agent-door/index'
import {nativeCall} from './native'
import {subtract} from './notification-additions'

type Saved={addition:string}
const done=(id:string)=>'review-undo:'+id
// A review is a person's action. Only the original, still active administrator
// may remove the unchanged additions. The receipt is retired in this batch and
// the completed removal is recorded with it, so a retry after a lost reply or
// restart reports the removal instead of failing.
export function reviewUndo(env:Bindings):NonNullable<ToolDefinition['undo']> {
  return (saved,ctx)=>nativeCall(async()=>{
    const id=(saved as Saved).addition
    if(await env.DB.prepare('SELECT 1 FROM oc_notification_receipts WHERE operation=? AND agent=?').bind(done(id),ctx.person.id).first())return
    const state=await loadWorkspace(env.DB)
    const member=state.members.find(m=>m.id===ctx.person.id && m.active && !m.erased && !m.machine && m.role==='admin')
    if(!member)throw new ToolRefusal('native_authority_required')
    const row=await env.DB.prepare('SELECT member,revision,rules,contacts FROM oc_notification_additions WHERE id=? AND sponsor=?')
      .bind(id,member.id).first<{member:string;revision:number;rules:string;contacts:string}>()
    if(!row)throw new ToolRefusal('revision_conflict')
    const guard={sql:`EXISTS(SELECT 1 FROM oc_members WHERE id=? AND json_extract(data,'$.role')='admin'
      AND json_extract(data,'$.active')=1) AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)`,
      values:[member.id] as (string|number|null)[]}
    subtract({state,member,guard},{...row,id,rules:JSON.parse(row.rules),contacts:JSON.parse(row.contacts)},ctx.now())
    const token=crypto.randomUUID()
    const [change]=await env.DB.batch([...workspaceWrite(env.DB,state,state.revision,guard,token),
      env.DB.prepare(`INSERT INTO oc_notification_receipts(operation,agent,tool,digest,result)
        SELECT ?,?,'review-undo','','{}' WHERE EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)`).bind(done(id),member.id,token)])
    if(change.meta.changes!==1)throw new ToolRefusal('revision_conflict')
  })
}
/** Offer Undo only to the person whose review undo can still succeed. */
export function reviewUndoAvailable(env:Bindings):NonNullable<ToolDefinition['undoAvailable']> {
  return async(saved,person)=>!!await env.DB.prepare(`SELECT 1 FROM oc_notification_additions WHERE id=? AND sponsor=?
    AND EXISTS(SELECT 1 FROM oc_members WHERE id=? AND json_extract(data,'$.role')='admin' AND json_extract(data,'$.active')=1)
    AND EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0)`).bind((saved as Saved).addition,person.id,person.id).first()
}
