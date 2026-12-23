import {fail,type State} from '../family/response-operations/domain.ts'
import type {ScheduleRecord} from './model.ts'

export type Strategy='assign_to_everyone'|'round_robin'
export type DirectLevel={
  sourceId:string|null
  targets:{sourceId:string;member:string}[]
  delayMinutes:number
  sourceStrategy:Strategy|null
  strategy:Strategy|null
  cursor:number
}
export type DirectPolicy=ScheduleRecord & {kind:'direct-escalation';data:{
  sourceId:string;services:string[];levels:DirectLevel[];repeatCount:number;texting?:boolean
}}
export const directPolicies=(state:State)=>(state.scheduleRecords??[]).filter((r):r is DirectPolicy=>r.kind==='direct-escalation')
export const strategy=(value:unknown):value is Strategy=>value==='assign_to_everyone'||value==='round_robin'
export const available=(state:Pick<State,'members'>,id:string)=>state.members.some(m=>m.id===id&&m.active&&!m.erased&&!m.machine&&['responder','admin'].includes(m.role))
const exact=(v:any,keys:string)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys
export const sourceId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,89}$/.test(v)
export function validateDirect(state:State,row:ScheduleRecord,services:Set<string>){
  const d=row.data
  if(!exact(d,'levels,repeatCount,services,sourceId'+(typeof d.texting==='boolean'?',texting':''))||!sourceId(d.sourceId)||row.id!=='pagerduty:'+d.sourceId||
    !Array.isArray(d.services)||!d.services.length||!Array.isArray(d.levels)||!d.levels.length||d.levels.length>20||
    !Number.isSafeInteger(d.repeatCount)||d.repeatCount<0||d.repeatCount>9)fail('Invalid direct escalation policy')
  for(const id of d.services){
    if(typeof id!=='string'||!id.startsWith('pagerduty:')||!sourceId(id.slice(10))||services.has(id)||
      !state.services.some(s=>s.id===id))fail('Missing or ambiguous direct escalation service')
    services.add(id)
  }
  const source=new Map<string,string>(),members=new Map<string,string>(),rules=new Set<string>()
  for(const l of d.levels){
    if(!exact(l,'cursor,delayMinutes,sourceId,sourceStrategy,strategy,targets')||
      l.sourceId!==null&&(!sourceId(l.sourceId)||rules.has(l.sourceId))||
      !Array.isArray(l.targets)||!l.targets.length||l.targets.length>20||
      !Number.isSafeInteger(l.delayMinutes)||l.delayMinutes<1||l.delayMinutes>1440||
      !Number.isSafeInteger(l.cursor)||l.cursor<0||l.cursor>=l.targets.length||
      l.sourceStrategy!==null&&(!strategy(l.sourceStrategy)||l.sourceStrategy!==l.strategy)||
      !strategy(l.strategy)&&(l.strategy!==null||row.active&&l.targets.length>1))fail('Invalid direct escalation level')
    if(l.sourceId!==null)rules.add(l.sourceId)
    const seen=new Set<string>()
    for(const t of l.targets){
      if(!exact(t,'member,sourceId')||!sourceId(t.sourceId)||seen.has(t.member)||
        !state.members.some(m=>m.id===t.member)||source.has(t.sourceId)&&source.get(t.sourceId)!==t.member||
        members.has(t.member)&&members.get(t.member)!==t.sourceId)fail('Missing or ambiguous direct escalation target')
      source.set(t.sourceId,t.member);members.set(t.member,t.sourceId);seen.add(t.member)
    }
  }
}
export function changeDirect(state:State,input:any,occupied:string[]){
  const row=directPolicies(state).find(r=>r.id===input.id)
  if(!row||row.revision!==input.revision||row.active===input.active)fail('Direct policy changed. Review the current policy.',409)
  if(!exact(input,'action,active,id,revision,strategies')||typeof input.active!=='boolean'||!Array.isArray(input.strategies)||
    input.strategies.length!==(input.active?row.data.levels.length:0))fail('Review the assignment for every level')
  if(input.active){
    if(row.data.services.some(id=>occupied.includes(id)))fail('A selected service already has a rota policy',409)
    row.data.levels.forEach((level,index)=>{
      const choice=input.strategies[index]
      if(!strategy(choice)||level.sourceStrategy&&choice!==level.sourceStrategy)fail('Choose a supported assignment without changing an explicit source strategy')
      if(level.targets.some(t=>!available(state,t.member)))fail('All direct targets must be active responders or administrators',409)
      level.strategy=choice
    })
  }
  row.active=input.active
  row.revision++
  return row
}
