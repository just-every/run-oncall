import {markReadinessReport} from './read-audit';
import {deploymentHealth} from '../base/deployment-health';
import {readinessMember} from './authority';
import {readinessMatrix} from './observations';
import {installationChecklist} from './matrix';
import {readinessSignals} from './signals';
import {scheduledContact} from './scheduled';
import {observeSignInMail} from './sign-in-mail';
import {hostingChecks} from './hosting';
import type {MatrixRow, Readiness} from './types';
import {pagingInputs, readPagingChannels} from '../paging/channels';
import {pagingStanding} from '../paging/standing';
import {coverageReason, pagingChannels, pagingLine, pagingSender, standingUnknown, type PagingChannels} from '../paging/words';
import {pagingSnapshot} from '../paging-store';
import type {Bindings} from '../auth.server';

declare const __ONCALL_RELEASE__: Pick<Readiness['release'],'package'|'version'>;

const unknownChannels='Channel history is unavailable. Check the configured senders and keep your other pager.';
// A configured relay can be tried before it has confirmed availability.
function coverage(channels:PagingChannels|null,line:string):Readiness['pagerCoverage'] {
 if(!channels)return {state:'unproven',paging:'unknown',sender:null,reason:unknownChannels};
 const sender=pagingSender(channels),reason=coverageReason(channels,line);
 if(sender==='none' && channels.text!=='not-configured')return {state:'unproven',paging:'unknown',sender:null,reason};
 return {state:'unproven',paging:sender==='none'?'off':'on',sender,reason};
}
function pagingRow(row:MatrixRow,channels:PagingChannels|null,line:string):MatrixRow {
 if (!channels) return {...row,state:'unproven-live',evidence:{kind:'none',reference:null},limitation:unknownChannels};
 const active=channels.email!==null || channels.text!=='not-configured';
 const evidence=channels.text!=='not-configured'
  ? {kind:'maintained-journey' as const,reference:'tests/paging-sender.mjs'}
  : channels.email ? {kind:'none' as const,reference:null} : row.evidence;
 return {...row,state:active?'unproven-live':'off',evidence,limitation:`${pagingChannels(channels)} ${line}`};
}
// An unreadable record is said to be unreadable; it never turns into a claim that Oncall pages.
const standingLine=(env:Bindings,now:number)=>pagingSnapshot(env.DB).then(({workspace})=>pagingStanding(env.DB,env,workspace,now)).then(standing=>pagingLine(standing),()=>standingUnknown);

/** Native readiness projection; each door retains its own current authority and read audit. */
export async function assembleReadiness(env:Bindings,now=Date.now(),ownerSignedIn=false):Promise<Readiness> {
  const channels=await readPagingChannels(env.DB,env).catch(()=>null);
  const contact=scheduledContact(env.DB,now,pagingInputs(env));
  const [release,signals,mail,line,scheduled]=await Promise.all([readinessMatrix(env.DB),readinessSignals(env.DB,now,channels,contact),observeSignInMail(env),standingLine(env,now),contact]);
  const matrix=release.map(row=>row.id==='paging'?pagingRow(row,channels,line):row);
  const complete=!!(channels && scheduled.alertChecks && scheduled.pages && scheduled.responseEvents)
   && scheduled.pageRechecks!==null && scheduled.sendingResponseEvents!==null
   && mail.state!=='unavailable'&&!signals.some(row=>row.state==='unavailable')&&!matrix.some(row=>row.observation?.state==='unavailable');
  return {observedAt:new Date(now).toISOString(),complete,scheduledContact:scheduled,
   release:{...__ONCALL_RELEASE__,deployment:deploymentHealth(env).deployment},matrix,signals,
   installation:installationChecklist(matrix,mail,hostingChecks(env,signals,ownerSignedIn)),
   pagerCoverage:coverage(channels,line)};
}

export function installReadiness(api:any) {
 api.get('/api/readiness',async(c:any)=>{
  const authorize=()=>readinessMember(c.env,c.req.raw);
  const access=await authorize();
  if(!access)return c.json({error:'Sign in required'},401);
  if(access.member.role==='stakeholder')return c.json({error:'Current workspace member required'},403);
  const report=await assembleReadiness(c.env,Date.now(),access.ownerSignedIn);
  const current=await authorize();
  if(!current)return c.json({error:'Sign in required'},401);
  if(current.member.role==='stakeholder')return c.json({error:'Current workspace member required'},403);
  markReadinessReport(c.env.DB);
  return c.json(report,report.complete?200:503);
 });
}
