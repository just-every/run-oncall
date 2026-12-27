import {autosaveRequest,useAutosave} from './app/autosave/useAutosave'
import {SavedState,SaveFeedback} from './app/autosave/SavedState'
import {useViewAnchor} from './app/useViewAnchor'
import {FailureLine,failureMessage,useActionFailure} from './app/FailureLine'
import { useEffect,useState } from 'react'
import {type Coverage, type Schedule} from './family/response-operations/schedules'
import {servicePolicy} from './family/response-operations/escalation'
import type { State } from './family/response-operations/domain'
import {NextTurn} from './on-call/NextTurn'
import type {scheduleNowNext} from './schedule-coverage/now-next'
import {RotaStartTime} from './on-call/time'
import {available} from './schedule-coordination/direct'

type ReadProps = {schedule:Schedule;state:State;coverageUntil?:string|null;request:(path:string,data?:unknown)=>Promise<any>}
type NowNext = ReturnType<typeof scheduleNowNext>

export function ScheduleNowNext({schedule,state,coverageUntil,request}:ReadProps) {
 const [value,setValue]=useState<NowNext|null>(null)
 const failures=useActionFailure()
 const preserveView=useViewAnchor()
 useEffect(()=>{
  let current=true
  request(`/api/schedules/${encodeURIComponent(schedule.id)}/now-next`).then(data=>{if(current){preserveView();setValue(data);if(failures.current.current?.read)failures.clear()}}).catch(e=>{if(current)failures.show(e,{read:true,target:null})})
  return ()=>{current=false}
 },[schedule,coverageUntil,request])
 const startsLater=value!==null&&value.now.at<Date.parse(schedule.validFrom)
 const name=(id:string|null|undefined)=>state.members.find(m=>m.id===id)?.name??'Nobody on call'
 function why(coverage: Coverage, role: 'primary' | 'backup') {
  const window = coverage.windows.find(w => w.role === role);
  const winner = window?.decisions?.find(d => d.state === 'winner');
  // The final backup can be unavailable even when its layer won.
  if (winner && role === 'backup' && !coverage.backup) return `${name(coverage.primary)} is already covering primary. Backup is unavailable.`;
  if (winner) return `${winner.name} covers this time.`;
  if (window?.decisions?.length) return 'No layer covers this time.';
  return window?.explanation ?? coverage.warnings.filter(w => w.startsWith(role + ':')).join('; ');
 }
 return <section className="scheduling-panel scheduling-now-next"><h2>On call now and next</h2><FailureLine failure={failures.failure}/>{value&&startsLater&&<p>This rota starts <RotaStartTime at={schedule.validFrom} zone={schedule.timezone} asOf={value.now.at}/>.</p>}{value&&<div className="scheduling-form-grid two">{(['primary','backup'] as const).map(role=>{
  const holder=value.now[role];
  const turn=value.turns[role];
  return <div key={role} className="scheduling-now-role">
   <h3>{role}</h3>
   <p className={holder?"now":"oc-now-gap"}>Now: {name(holder)}</p>
   {!startsLater&&<p className="scheduling-rule">{why(value.now,role)}</p>}
   <NextTurn turn={turn} holder={holder} name={name(turn.next?.member)} zone={schedule.timezone}/>
  </div>})}</div>}</section>
}

const escalationFields = ['primaryWaitSeconds','backupWaitSeconds','retrySeconds','maxAttempts'] as const;
const escalationLabels = {primaryWaitSeconds:'Primary wait (seconds)',backupWaitSeconds:'Backup wait (seconds)',retrySeconds:'Retry (seconds)',maxAttempts:'Maximum attempts'};
function EscalationSummary({schedule,policies,members,admin,request,onSaveStart,onSaved,showCalendar=true}:{showCalendar?:boolean;schedule:Schedule;members:State['members'];policies:import("./family/response-operations/escalation").EscalationPolicy[];admin:boolean;request:(path:string,data?:unknown)=>Promise<any>;onSaveStart?:()=>void;onSaved?:()=>void}) {
 const [saved,setSaved]=useState(false),stored=saved||!!servicePolicy(policies,schedule.service);
 const snapshot=(policies:import("./family/response-operations/escalation").EscalationPolicy[])=>{
  const policy:import("./family/response-operations/escalation").EscalationPolicy=policies.find(p=>p.service===schedule.service)??{service:schedule.service,scheduleId:schedule.id,revision:0,secondStep:'backup',primaryWaitSeconds:180,backupWaitSeconds:300,retrySeconds:10,maxAttempts:3};
  return {values:{scheduleId:policy.scheduleId,secondStep:policy.secondStep??'backup',thirdStep:policy.thirdStep??'',primaryWaitSeconds:String(policy.primaryWaitSeconds),backupWaitSeconds:String(policy.backupWaitSeconds),retrySeconds:String(policy.retrySeconds),maxAttempts:String(policy.maxAttempts)},revision:policy.revision};
 };
 const save=useAutosave({storageKey:'escalation:'+schedule.service,snapshot:snapshot(policies),read:async()=>snapshot((await request('/api/paging/state')).policies),write:async({values,revision},{keepalive})=>{
  onSaveStart?.();
  const result=await autosaveRequest('/api/paging/policies',{service:schedule.service,scheduleId:values.scheduleId,secondStep:values.secondStep,thirdStep:values.thirdStep||null,revision,...Object.fromEntries(escalationFields.map(field=>[field,Number(values[field])]))});
  setSaved(true);
  return snapshot([result]);
 }});
 // The fields show suggested waits before anything is saved; agreeing with them must be a save too.
 const [starting,setStarting]=useState(false),[refused,setRefused]=useState('');
 const start=async()=>{
  setStarting(true);setRefused('');
  try{await autosaveRequest('/api/paging/policies',{service:schedule.service,scheduleId:schedule.id,secondStep:'backup',revision:0,...Object.fromEntries(escalationFields.map(field=>[field,Number(save.values[field])]))});onSaved?.();}
  catch(error){setRefused(failureMessage(error));}
  finally{setStarting(false);}
 };
 const named=save.values.thirdStep,label=(id:string)=>members.find(m=>m.id===id)?.name??id;
 const choices=members.filter(m=>available({members},m.id));
 return <section className="scheduling-panel scheduling-summary">
 {showCalendar&&<><p className="scheduling-feed"><a href={`/api/schedules/${encodeURIComponent(schedule.id)}/calendar.ics`}>Open private ICS feed (next 7 days)</a></p><p>The feed uses your session. Download it into a calendar; no bearer URL or public feed is created.</p></>}
 <h2>Who to contact, in order</h2>
 <p>{!stored?'These waits are not in use yet. Until you save them, the backup is not paged.':save.values.secondStep==='none'?'One primary step.':(save.values.secondStep==='primary'?'Two primary steps':'Primary, then backup')+(named?', then '+label(named):'')+'.'} Oncall follows the notification rules for each step. A page mail that did not go out is sent again until somebody answers, at Oncall’s own times: the retry wait and maximum attempts do not change that.</p>
 <div className="scheduling-escalation autosave-form"><fieldset disabled={!admin}>{escalationFields.map(field=><div key={field}><label className="scheduling-field"><span>{escalationLabels[field]} <SavedState state={save.states[field]}/></span><input aria-label={escalationLabels[field]} type="number" required min="1" value={save.values[field]} onChange={e=>save.change(field,e.target.value,'text')} onBlur={()=>save.blur(field)}/></label><SaveFeedback state={save.states[field]} retry={()=>save.retry(field)} useMine={()=>save.useMine(field)}/></div>)}
  {save.values.secondStep!=='none'&&<div className="scheduling-third-step"><label className="scheduling-field"><span>If nobody has answered, page <SavedState state={save.states.thirdStep}/></span><select aria-label="If nobody has answered, page" value={named} onChange={e=>save.change('thirdStep',e.target.value,'choice')}>
    <option value="">Nobody else</option>{choices.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}{named&&!choices.some(m=>m.id===named)&&<option value={named}>{label(named)} (cannot be paged)</option>}
   </select><small>One named person, paged when the backup wait ends. Their own notification rules apply, for as long again.</small></label><SaveFeedback state={save.states.thirdStep} retry={()=>save.retry('thirdStep')} useMine={()=>save.useMine('thirdStep')}/></div>}</fieldset></div>
 {!stored&&admin&&<p><button type="button" className="primary" disabled={starting||Object.values(save.states).some(state=>state?.status==='pending')} onClick={()=>void start()}>Page the backup after these waits</button></p>}
 {refused&&<p role="alert">{refused}</p>}
 </section>;
}

export function ScheduleSummary(props:Parameters<typeof EscalationSummary>[0]) {
 return <EscalationSummary key={props.schedule.service} {...props}/>;
}
