import {pagingConfiguration} from './paging/channels'
import {available,directPolicies} from './schedule-coordination/direct'
import {requireTeamCoverage} from './teams/model';
import { demoEffect } from './modules/demo/index.mjs'
import { sendDemoPage } from './demo-paging'
import { deliver } from './delivery'
import { fail, text, type Member } from './family/response-operations/domain'
import { coverage, preview, validateSchedule } from './family/response-operations/schedules'
import { acknowledge, cancel, replay, validatePolicy, policyServices, type EscalationJob } from './family/response-operations/escalation'
import { validatePagingArchive, preparePagingImport } from './family/response-operations/paging-archive'
import { pagingSnapshot, commitPaging, putSchedule, putPolicy, putJob, replaceArchive, type PagingSnapshot } from './paging-store'

function exact(v:any,keys:string[]) {
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k))) fail('Invalid or unknown scheduling request fields')
  return v
}
function clock(at:any) {
  if(!Number.isSafeInteger(at)||at<Date.UTC(2000,0,1)||at>=Date.UTC(2101,0,1)) fail('Evaluation clock must be epoch milliseconds from 2000 through 2100')
  return at as number
}
function actor(s:PagingSnapshot,id:string,admin=false):Member {
  const m=s.workspace.members.find(m=>m.id===id&&m.active)
  if(!m) fail('Access revoked',401)
  if(admin&&m.role!=='admin') fail('Current admin required',403)
  return m
}
function editable(m:Member) { if(!['admin','responder'].includes(m.role)) fail('Responder required',403) }
function knownJob(s:PagingSnapshot,id:string) {const j=s.archive.jobs.find(j=>j.id===id);if(!j) fail('Unknown escalation',404);return j}
function revision(j:EscalationJob,input:any) {if(!Number.isSafeInteger(input.revision)||j.revision!==input.revision) fail('Escalation changed; reload and retry',409)}
function replace<T>(list:T[],value:T,key:(v:T)=>string) {return [...list.filter(v=>key(v)!==key(value)),value]}
export function installPaging(api:any,body:(c:any,max?:number)=>Promise<any>) {
  function authority(c:any) {return {digest:c.get('sessionDigest'),member:c.get('actor').id}}
  async function context(c:any,admin=false) {const s=await pagingSnapshot(c.env.DB);const m=actor(s,c.get('actor').id,admin);return {s,m}}
  api.get('/api/paging/state',async(c:any)=>{const {s}=await context(c);return c.json({revision:s.revision,workspaceRevision:s.workspace.revision,paging:pagingConfiguration(c.env).paging,...s.archive})})
  api.post('/api/paging/schedules',async(c:any)=>{
    const {s,m}=await context(c),v=await body(c)
    requireTeamCoverage(s.workspace,m,v?.service)
    const old=s.archive.schedules.find(x=>x.id===v?.id)
    if(!v||typeof v!=='object'||Array.isArray(v)||!Number.isSafeInteger(v.revision)||v.revision<0) fail('Invalid schedule revision')
    if(v.revision!==(old?.revision??0)) fail('Schedule changed; reload and retry',409)
    if(old)fail('Review the schedule change before applying it',409)
    const schedule=validateSchedule({...v,revision:v.revision+1},s.workspace)
    const next={...s.archive,schedules:replace(s.archive.schedules,schedule,x=>x.id)}
    await commitPaging(c.env.DB,s,next,token=>[putSchedule(c.env.DB,schedule,token)],authority(c),{scheduleChange:true})
    return c.json(schedule)
  })
  api.post('/api/paging/policies',async(c:any)=>{
    const {s,m}=await context(c),v=await body(c),old=s.archive.policies.find(x=>policyServices(x).includes(v?.service))
    requireTeamCoverage(s.workspace,m,v?.service)
    if(!v||typeof v!=='object'||Array.isArray(v)||!Number.isSafeInteger(v.revision)||v.revision<0) fail('Invalid escalation policy revision')
    if(v.revision!==(old?.revision??0)) fail('Escalation policy changed; reload and retry',409)
    const schedule=s.archive.schedules.find(x=>x.id===v.scheduleId)
    if(!schedule) fail('Policy schedule/service mapping invalid')
    const policy=validatePolicy({...(old?.thirdStep?{thirdStep:old.thirdStep}:{}),...v,...(old?.id?{id:old.id}:{}),...(old?.services?{service:old.service,services:old.services,secondStep:v.secondStep??old.secondStep??'backup'}:{}),revision:v.revision+1},schedule)
    if(policy.thirdStep&&policy.thirdStep!==old?.thirdStep&&!available(s.workspace,policy.thirdStep))fail('Choose an active responder or administrator for the third step')
    if(policyServices(policy).length>1&&m.role!=='admin')fail('Only an administrator can change shared coverage',403)
    for(const service of policyServices(policy)){requireTeamCoverage(s.workspace,m,service);if(!s.workspace.services.some(s=>s.id===service))fail('Unknown policy service')}
    if(directPolicies(s.workspace).some(p=>p.active&&p.data.services.some(id=>policyServices(policy).includes(id))))fail('Pause direct escalation before attaching a rota policy',409)
    if(s.archive.policies.some(p=>p!==old&&policyServices(p).some(id=>policyServices(policy).includes(id))))fail('A service already references another policy',409)
    const next={...s.archive,policies:replace(s.archive.policies,policy,x=>x.service)}
    await commitPaging(c.env.DB,s,next,token=>[putPolicy(c.env.DB,policy,token)],authority(c))
    return c.json(policy)
  })
  api.post('/api/paging/preview',async(c:any)=>{
    const {s}=await context(c),v=exact(await body(c),['scheduleId','schedule','from','to'])
    if (Object.hasOwn(v,'schedule') === Object.hasOwn(v,'scheduleId')) fail('Choose a saved rota or a draft, not both')
    const schedule=Object.hasOwn(v,'schedule') ? validateSchedule(v.schedule,s.workspace) : s.archive.schedules.find(x=>x.id===v.scheduleId);if(!schedule) fail('Unknown schedule',404)
    return c.json(preview(schedule,s.workspace.members,clock(v.from),clock(v.to)))
  })
  api.post('/api/paging/jobs',async(c:any)=>c.json(await demoEffect(deliver,()=>sendDemoPage(c,body))))
  api.post('/api/paging/tick',async(c:any)=>c.json(await demoEffect(deliver,{status:'sent'})))
  for(const action of ['ack','cancel'] as const) api.post(`/api/paging/jobs/:id/${action}`,async(c:any)=>{
    const {s,m}=await context(c),v=exact(await body(c),action==='cancel'?['revision','at','reason']:['revision','at'])
    editable(m);const old=knownJob(s,c.req.param('id'));revision(old,v);const at=clock(v.at)
    const job=action==='ack'?acknowledge(old,m,at):cancel(old,m,text(v.reason,'Cancellation reason',2000),at)
    const next={...s.archive,jobs:replace(s.archive.jobs,job,j=>j.id)}
    await commitPaging(c.env.DB,s,next,token=>[putJob(c.env.DB,job,token)],authority(c))
    return c.json(job)
  })
  api.get('/api/paging/jobs/:id/replay',async(c:any)=>{const {s}=await context(c);return c.json(replay(knownJob(s,c.req.param('id'))))})
  api.post('/api/paging/callbacks',async(c:any)=>c.json(await demoEffect(deliver,{status:'sent'})))
  api.post('/api/paging/jobs/:id/resume',async(c:any)=>c.json(await demoEffect(deliver,{status:'sent'})))
  api.get('/api/paging/archive',async(c:any)=>{const {s}=await context(c,true);return c.json(validatePagingArchive(s.archive))})
  api.post('/api/paging/restore',async(c:any)=>{
    // Compact archive capacity is 4 MiB; its fixed replacement envelope is
    // transport overhead, not stored application data.
    const {s}=await context(c,true),v=exact(await body(c,4*1024*1024+64),['mode','archive'])
    if(v.mode!=='replace') fail('Explicit module replacement required')
    const archive=validatePagingArchive(v.archive,s.workspace)
    const imported=preparePagingImport(archive,Date.now())
    await commitPaging(c.env.DB,s,imported,token=>replaceArchive(c.env.DB,imported,token),authority(c))
    return c.json(imported)
  })
}
