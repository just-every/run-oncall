import {signalFence} from './receiver-authority'
import {admitDrill,drillAdmission,readDrill} from './model'
import {fail} from '../family/response-operations/domain'
import {parseNativeRequest} from '../native-incomplete'
import {readNativeRequest} from '../native-request'
import {refuseKeyEcho, type NativeSource} from '../native-sources'
import type {WriteGuard} from '../workspace-write'
import {beginRate} from '../intake-rate/admission'
import {providerInput} from '../intake/providers'
import type {IntakeDependencies} from '../monitoring/credentials'
import {auditIdentity} from '../audit-store'
import {intakeHash} from '../intake/credentials'

/** A child has its own verifier and allowance. Recheck the live parent's service
 * scope and credential custody at the same boundary as the child's admission. */
async function receiver(c:any, deps:IntakeDependencies, id:string, digest:string, provider:'native'|'pagerduty') {
  const db:D1Database=c.env.DB
  const row=await readDrill(db,id)
  const child='drill:'+id
  const guard:WriteGuard={sql:'EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=? AND key_digest=?)',values:[child,digest]}
  if(!row?.enabled || !await db.prepare('SELECT 1 WHERE '+guard.sql).bind(...guard.values).first())fail('Invalid drill credential',401)
  const state=await deps.load(db)
  let scope: string[], signing:NativeSource|null=null
  if(row.source.startsWith('native:')) {
    const parent=row.source.slice(7)
    const held=await db.prepare('SELECT digest,scopes,signing_custody,signing_secret FROM sources WHERE id=?').bind(parent).first<NativeSource>()
    if(provider!=='native' || !held)fail('Drill parent unavailable',401)
    scope=JSON.parse(held.scopes)
    signing=held
    guard.sql+=' AND EXISTS(SELECT 1 FROM sources WHERE id=? AND digest=? AND scopes=? AND signing_custody IS ? AND signing_secret IS ?)'
    guard.values.push(parent,held.digest,held.scopes,held.signing_custody,held.signing_secret)
  } else {
    const parent=state.intakeSources?.find(s=>'intake:'+s.id===row.source && s.active && s.provider===provider)
    if(!parent)fail('Drill parent unavailable',401)
    scope=parent.routing?.scope??[parent.service]
    const custody='(EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=?) OR EXISTS(SELECT 1 FROM oc_incumbent_credentials WHERE source=?))'
    if(!await db.prepare('SELECT 1 WHERE '+custody).bind(parent.id,parent.id).first())fail('Drill parent unavailable',401)
    guard.sql+=' AND '+custody
    guard.values.push(parent.id,parent.id)
    if(provider==='native' && parent.authentication==='signed') {
      const held=await db.prepare('SELECT key_digest AS digest, signing_custody FROM oc_intake_credentials WHERE source=?').bind(parent.id).first<{digest:string;signing_custody:string|null}>()
      if(!held?.signing_custody)fail('Missing signed parent custody',401)
      signing={...held,scopes:JSON.stringify(scope),signing_secret:null}
      guard.sql+=' AND EXISTS(SELECT 1 FROM oc_intake_credentials WHERE source=? AND key_digest=? AND signing_custody IS ?)'
      guard.values.push(parent.id,held.digest,held.signing_custody)
    }
  }
  if(!scope.includes(row.service))fail('Drill service outside current intake scope',403)
  auditIdentity(db,{actor:{kind:'intake-source',id:child},source:{kind:'intake-source',id:child}})
  guard.sql+=' AND '+drillAdmission+' AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)'
  guard.values.push(id,Date.now(),state.revision)
  const effect=await signalFence(c.env,row)
  guard.sql+=' AND ('+effect.sql+')'
  guard.values.push(...effect.values)
  const budget=()=>beginRate(c,deps,state,{id:child,name:'Isolated intake drill',owner:row.sponsor},guard)
  return {state,budget,row,signing}
}

export async function nativeDrill(c:any,deps:IntakeDependencies,id:string) {
  const bearer=c.req.header('Authorization')?.match(/^Bearer ([^\s]{32,200})$/)?.[1]
  if(!bearer)fail('Invalid drill credential',401)
  const {state,budget,row,signing}=await receiver(c,deps,id,await intakeHash(bearer),'native')
  const body=await readNativeRequest(c,signing?.signing_custody||signing?.signing_secret?signing:undefined)
  const rate=await budget()
  const parsed=parseNativeRequest(body)
  if(!parsed || parsed.evidenceOmitted || parsed.signal.source!==c.req.param('source') || parsed.signal.generation!==id)fail('Expected a complete signal for this drill')
  const {signal}=parsed
  refuseKeyEcho(Object.values(signal),bearer)
  if(body.key)refuseKeyEcho(Object.values(signal),body.key)
  if(!state.services.some(s=>s.id===signal.service && s.environment===signal.environment))fail('Unknown drill service or environment')
  return c.json(await admitDrill(c.env.DB,row,signal,rate),200)
}

export async function pagerDutyDrill(c:any,deps:IntakeDependencies,id:string,digest:string,key:string,payload:Record<string,unknown>,incomplete:boolean) {
  const {budget,row}=await receiver(c,deps,id,digest,'pagerduty')
  const rate=await budget()
  if(incomplete)fail('Expected complete drill input')
  const input=providerInput('pagerduty-v2',payload,{secret:key})
  const result=await admitDrill(c.env.DB,row,{key:input.key,intent:input.action,severity:input.severity},rate)
  return c.json({status:'success',dedup_key:input.key,alert:result},202)
}
