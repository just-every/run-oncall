import {markReadinessReport} from './read-audit';
import {deploymentHealth} from '../base/deployment-health';
import {readinessMember} from './authority';
import {readinessMatrix} from './observations';
import {installationChecklist} from './matrix';
import {readinessSignals} from './signals';
import {observeSignInMail} from './sign-in-mail';
import {hostingChecks} from './hosting';
import type {MatrixRow, Readiness} from './types';
import {readPagingChannels} from '../paging/channels';
import {pagingStanding} from '../paging/standing';
import {coverageReason, pagingChannels, pagingEnabled, pagingLine, pagingSender, standingUnknown, type PagingChannels} from '../paging/words';
import {pagingSnapshot} from '../paging-store';
import type {Bindings} from '../auth.server';

declare const __ONCALL_RELEASE__: Pick<Readiness['release'],'package'|'version'>;

// Channel configuration can show paging is on. Live delivery still needs field proof.
function pagingRow(row:MatrixRow,channels:PagingChannels,line:string):MatrixRow {
 const active=pagingEnabled(channels);
 const evidence=channels.text==='on'
  ? {kind:'maintained-journey' as const,reference:'tests/paging-sender.mjs'}
  : channels.email ? {kind:'none' as const,reference:null} : row.evidence;
 return {...row,state:active?'unproven-live':'off',evidence,limitation:`${pagingChannels(channels)} ${line}`};
}
// An unreadable record is said to be unreadable; it never turns into a claim that Oncall pages.
const standingLine=(env:Bindings,now:number)=>pagingSnapshot(env.DB).then(({workspace})=>pagingStanding(env.DB,env,workspace,now)).then(standing=>pagingLine(standing),()=>standingUnknown);

/** Native readiness projection; each door retains its own current authority and read audit. */
export async function assembleReadiness(env:Bindings,now=Date.now(),ownerSignedIn=false):Promise<Readiness> {
  const channels=await readPagingChannels(env.DB,env);
  const [release,signals,mail,line]=await Promise.all([readinessMatrix(env.DB),readinessSignals(env.DB,now,channels),observeSignInMail(env),standingLine(env,now)]);
  const matrix=release.map(row=>row.id==='paging'?pagingRow(row,channels,line):row);
  const complete=mail.state!=='unavailable'&&!signals.some(row=>row.state==='unavailable')&&!matrix.some(row=>row.observation?.state==='unavailable');
  return {observedAt:new Date(now).toISOString(),complete,
   release:{...__ONCALL_RELEASE__,deployment:deploymentHealth(env).deployment},matrix,signals,
   installation:installationChecklist(matrix,mail,hostingChecks(env,signals,ownerSignedIn)),
   pagerCoverage:{state:'unproven',paging:pagingEnabled(channels)?'on':'off',sender:pagingSender(channels),reason:coverageReason(channels,line)}};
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
