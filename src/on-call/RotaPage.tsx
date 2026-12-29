import {PagerNotice} from './PagerNotice';
import {ValidationForm} from '../form-validation';
import {useId} from 'react';
import {RotaField} from './Field';
import {useRotaTooltips} from './useRotaTooltips';
import {Link} from '@tanstack/react-router';
import {useCallback, useEffect, useRef, useState} from 'react';
import {FailureLine, useActionFailure} from '../app/FailureLine';
import {useViewAnchor} from '../app/useViewAnchor';
import {request, HttpFailure, InterruptedTransport} from '../useWorkspace';
import {ScheduleNowNext, ScheduleSummary} from '../ScheduleSummary';
import {usePagingChannels} from '../paging/usePagingChannels';
import {pagingEnabled} from '../paging/words';
import {ScheduleCoordination} from '../schedule-coordination/Controls';
import {ReviewedChange} from '../schedule-coverage/ReviewedChange';
import type {ScheduleReview} from '../schedule-coverage/review';
import type {Member, State} from '../family/response-operations/domain';
import {policyServices, servicePolicy} from '../family/response-operations/escalation';
import {coverage, resolveLocal, scheduleServices, type Coverage, type Schedule} from '../family/response-operations/schedules';
import type {PagingArchive} from '../family/response-operations/paging-archive';
import {teamCoverage,memberPTO} from '../teams/model';
import {Tooltip} from '../app/Tooltip';
import {readLocalDraft, writeLocalDraft, removeLocalDraft, policyDrafts} from '../app/autosave/localDraft';
import type {OnCall, OnCallBand} from './read';
import {RotaSheet} from './RotaSheet';
import {WeekBands} from './WeekBands';
import {localDate, sameRota} from './rota-steps/draft';
import {shortTime} from './time';
import './on-call.css';
import '../scheduling.css';

type ModuleState = PagingArchive & {revision: number};
type CoverDraft = {member: string; role: 'primary' | 'backup'; start: string; end: string; startAt?: number; endAt?: number};

// Cover is a one-off interval. Its two ends can be different occurrences of
// the same wall minute, independent of the recurring hand-over rule.
function coverMinute(local: string, zone: string, selected?: number) {
  const first = resolveLocal(local, zone, 'earlier'), second = resolveLocal(local, zone, 'later');
  if (first === null || second === null) return {at: null};
  if (first === second) return {at: first};
  return {at: selected === first || selected === second ? selected : null, choices: [first, second]};
}

function CoverTime({label, local, zone, selected, change}: {
  label: 'From' | 'To'; local: string; zone: string; selected?: number; change: (local: string, at?: number) => void;
}) {
  let minute;
  try {if (local) minute = coverMinute(local, zone, selected);}
  catch { /* Incomplete or out-of-range dates are reported on submit. */ }
  return <>
    <RotaField label={label}><input type="datetime-local" required value={local} onChange={event => change(event.target.value)}/></RotaField>
    {minute?.choices && <RotaField label={<>{label === 'From' ? 'Start time' : 'End time'} ({local.slice(11)} occurs twice)</>}>
      <select required value={minute.at ?? ''} onChange={event => change(local, event.target.value ? Number(event.target.value) : undefined)}>
        <option value="">Choose a time</option>
        {minute.choices.map((at, index) => <option key={at} value={at}>
          {index === 0 ? 'First' : 'Second'} · {new Date(at).toLocaleTimeString('en-GB', {timeZone: zone, hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset'})}
        </option>)}
      </select>
    </RotaField>}
  </>;
}

/** The services of a shared rota, grouped by the policy that covers them. A service without one stands alone. */
const policyGroups=(schedule:Schedule,policies:PagingArchive['policies'])=>[...new Map(scheduleServices(schedule).map(service=>{
  const policy=policies.find(row=>policyServices(row).includes(service)),services=policy?policyServices(policy):[service];
  return [services[0],services];
})).values()];
export function RotaPage({id, state, actor, value, pagingRevision, refresh, edit = false, renderEdit}: {id: string; state: State; actor: Member; value: OnCall | null; pagingRevision?: number; refresh: () => Promise<void>; edit?: boolean; renderEdit?: (schedule: Schedule) => React.ReactNode}) {
  const tooltips = useRotaTooltips(), swapHintId=useId();
  const [savedNotice,setSavedNotice]=useState('');
  const savedLine=useRef<HTMLParagraphElement>(null);
  useEffect(()=>{if(!edit){const key='rota-saved:'+id,value=sessionStorage.getItem(key);if(value){sessionStorage.removeItem(key);setSavedNotice(value);}}},[edit,id]);
  useEffect(()=>{if(savedNotice&&!edit){savedLine.current?.focus();savedLine.current?.scrollIntoView({block:'nearest'});}},[savedNotice,edit]);
  const [data, setData] = useState<ModuleState | null>(null), [windows, setWindows] = useState<Coverage[]>([]), [from,setFrom] = useState(() => Date.now());
  const [sheet, setSheet] = useState<'cover' | 'swap' | null>(null), [selected, setSelected] = useState<OnCallBand | null>(null);
  const [review, setReview] = useState<ScheduleReview | null>(null), [proposal, setProposal] = useState<Schedule | null>(null), [busy, setBusy] = useState(false);
  const [cover, setCover] = useState<CoverDraft>({member: actor.id, role: 'primary', start: '', end: ''}), [substitute, setSubstitute] = useState('');
  const failures = useActionFailure(), preserve = useViewAnchor(), generation = useRef(0), paging = usePagingChannels();
  const schedule = data?.schedules.find(schedule => schedule.id === id), rota = value?.rotas.find(rota => rota.id === id);
  const load = useCallback(async () => {
    const version = ++generation.current;
    const next: ModuleState = await request('/api/paging/state');
    const found = next.schedules.find(schedule => schedule.id === id);
    const preview: Coverage[] = found ? await request('/api/paging/preview', {scheduleId: found.id, from, to: from + 14 * 86_400_000}) : [];
    if (version !== generation.current) return;
    preserve();setData(next);setWindows(preview);if (failures.current.current?.read) failures.clear();
  }, [id, from]);
  useEffect(() => {void load().catch(error => failures.show(error, {read: true, target: null, retry: load}));return () => {++generation.current;};}, [load, state, pagingRevision]);
  const changed = async () => {await refresh();await load();};
  // Without a saved policy a page stops at the first person, while the form below already shows waits.
  const backupUnpaged = !data || !schedule || !paging.channels || !pagingEnabled(paging.channels) ? [] : scheduleServices(schedule).filter(service => !servicePolicy(data.policies, service)
    && !(state.scheduleRecords ?? []).some(record => record.kind === 'direct-escalation' && record.active && record.data.services.includes(service)));
  const canEdit = !!schedule && (schedule.services?.length?actor.role==='admin':teamCoverage(state, actor, schedule.service)), responsive = ['admin','responder'].includes(actor.role);
  const person = (id: string | null) => state.members.find(person => person.id === id);
  const shifts: OnCallBand[] = windows.flatMap((window, index) => (['primary','backup'] as const).map(role => ({role, member: window[role] && person(window[role]) ? {id: window[role]!, name: person(window[role])!.name} : null, from: new Date(window.at).toISOString(), to: new Date(windows[index + 1]?.at ?? from + 14 * 86_400_000).toISOString()})));
  // Layers cut the timeline at every boundary; the chart shows one holder across several cuts as one bar. Swaps keep the cuts: cover is judged per cut.
  const bands: OnCallBand[] = [], lastBand: Partial<Record<'primary'|'backup', OnCallBand>> = {};
  for (const shift of shifts) {const previous = lastBand[shift.role]; if (previous && previous.member?.id === shift.member?.id && previous.to === shift.from) previous.to = shift.to; else {bands.push({...shift}); lastBand[shift.role] = bands.at(-1);}}
  const upcomingShifts = shifts.filter(band => band.member?.id === actor.id && Date.parse(band.from) > Date.now());
  const hasCover = (band: OnCallBand) => schedule?.overrides.some(override => override.role === band.role && Date.parse(override.start) < Date.parse(band.to) && Date.parse(override.end) > Date.parse(band.from));
  const ownShifts = upcomingShifts.filter(band => !hasCover(band));
  const coveredShifts = upcomingShifts.some(hasCover);
  const shiftKey = (band: OnCallBand | null) => band ? band.role + ':' + band.from : '';
  const swapShift = ownShifts.find(band => shiftKey(band) === shiftKey(selected)) ?? ownShifts[0] ?? null;
  const close = () => {if (!busy) {setSheet(null);setReview(null);setProposal(null);failures.clear();}};
  const openCover = () => {
    if (!schedule) return;
    const next = Math.max(Date.now() + 3_600_000, Date.parse(schedule.validFrom));
    const kept=(readLocalDraft<typeof cover>('cover', id, schedule.revision) ?? policyDrafts<typeof cover>('cover', id)[0])?.value;
    setCover(kept ?? {member: actor.id, role:'primary', start: localDate(next, schedule.timezone), end: localDate(next + 3_600_000, schedule.timezone)});
    setReview(null);setProposal(null);failures.clear();setSheet('cover');
  };
  const openSwap = (band?: OnCallBand | null) => {const kept=(readLocalDraft<{selected:OnCallBand|null;substitute:string}>('swap',id,schedule?.revision??0) ?? policyDrafts<{selected:OnCallBand|null;substitute:string}>('swap',id)[0])?.value;setSelected((band && !hasCover(band) ? band : null) ?? ownShifts.find(row=>shiftKey(row)===shiftKey(kept?.selected??null)) ?? ownShifts[0] ?? null);setSubstitute(kept?.substitute??'');setReview(null);failures.clear();setSheet('swap');};
  const updateCover = (value: Partial<CoverDraft>) => {
    if (('start' in value || 'end' in value) && !failures.current.current?.read) failures.clear();
    setCover(current => {
      const next = {...current, ...value};
      writeLocalDraft({kind: 'cover', id, baseVersion: schedule?.revision ?? 0, value: next});
      return next;
    });
  };
  const reviewChange = async (next: Schedule, reviewFrom = from) => {
    setBusy(true);failures.clear();
    try {setProposal(next);setReview(await request(`/api/schedules/${encodeURIComponent(id)}/review`, {schedule: next, from:reviewFrom, to:reviewFrom + 14 * 86_400_000}));}
    catch (error) {failures.show(error, {target: null});} finally {setBusy(false);}
  };
  const apply = async () => {
    if (!review || !proposal) return;
    setBusy(true);failures.clear();
    try {await request(`/api/schedules/${encodeURIComponent(id)}/apply`, {schedule: proposal, from:review.from, to:review.to, digest:review.digest, confirmed:true});await changed();for(const kept of policyDrafts('cover',id))removeLocalDraft('cover',id,kept.baseVersion);setSheet(null);setReview(null);setProposal(null);}
    catch (error) {
      if(error instanceof HttpFailure&&error.status===409||error instanceof InterruptedTransport){
        const latest=(await request('/api/paging/state').catch(()=>null))?.schedules.find((row:Schedule)=>row.id===id);
        if(latest&&sameRota(latest,proposal)){await changed();for(const kept of policyDrafts('cover',id))removeLocalDraft('cover',id,kept.baseVersion);setSheet(null);setReview(null);setProposal(null);return;}
        await load().catch(()=>{});setReview(null);setProposal(null);
      }
      failures.show(error,{target:null});
    } finally {setBusy(false);}
  };
  const coverShift = async () => {
    if (!schedule) return;
    try {
      const start = coverMinute(cover.start, schedule.timezone, cover.startAt).at;
      const end = coverMinute(cover.end, schedule.timezone, cover.endAt).at;
      if (start === null || end === null || end <= start) throw Error('Choose a real time range with an end after its start.');
      await reviewChange({...schedule, overrides:[...schedule.overrides, {id:'cover-' + crypto.randomUUID(), role:cover.role, member:cover.member || null, start:new Date(start).toISOString(), end:new Date(end).toISOString()}]}, Math.max(Date.now(), start));
    } catch (error) {failures.show(error, {target:null});}
  };
  const updateSwap = (value:{selected?:OnCallBand|null;substitute?:string}) => {const next={selected,substitute,...value};setSelected(next.selected);setSubstitute(next.substitute);writeLocalDraft({kind:'swap',id,baseVersion:schedule?.revision??0,value:next});};
  const requestSwap = async () => {
    if (!schedule || !swapShift || !substitute) return;
    setBusy(true);failures.clear();
    try {await request('/api/schedule-coordination', {action:'request',schedule:id,scheduleRevision:schedule.revision,substitute,role:swapShift.role,start:swapShift.from,end:swapShift.to});await changed();for(const kept of policyDrafts('swap',id))removeLocalDraft('swap',id,kept.baseVersion);setSheet(null);setSavedNotice(`Swap requested. It waits under Shift coordination for ${person(substitute)?.name??'your substitute'} to accept.`);}
    catch (error) {failures.show(error, {target:null});} finally {setBusy(false);}
  };
  if (edit && schedule && renderEdit) return <>{renderEdit(schedule)}</>;
  return <div ref={tooltips} className="oc-oncall oc-rota-page"><aside className="oc-rota-neighbours oc-card" aria-label="Rotas"><h2>Rotas</h2>{value?.rotas.map(row=><Link key={row.id} to={'/on-call/'+encodeURIComponent(row.id) as any} aria-current={row.id===id?'page':undefined}><strong>{row.service.name}</strong><span>{row.name}</span><span>{row.now.primary?.name??'Nobody on call'}</span></Link>)}</aside><section className="oc-rota-record"><Link className="oc-back" to={'/on-call' as any}>‹ On call</Link><header className="oc-page-head"><div><h1>{schedule?.name ?? rota?.name ?? 'Rota'}</h1><p className="oc-quiet">{rota?.service.name ?? state.services.find(service => service.id === schedule?.service)?.name}</p></div>{(canEdit||!!schedule&&memberPTO(state,actor,schedule.service,actor.id)) && <Link className="oc-button" to={'/on-call/' + encodeURIComponent(id) + '/edit' as any}>{canEdit?'Edit rota':'Your PTO'}</Link>}</header>
    <PagerNotice {...paging}/>
    {savedNotice&&<p ref={savedLine} role="status" tabIndex={-1}>{savedNotice}</p>}
    <FailureLine failure={sheet ? null : failures.failure}/>
    {data && !schedule && <p>Rota not found. <Link to={'/on-call' as any}>Return to On call</Link></p>}
    {schedule && <><ScheduleNowNext schedule={schedule} state={state} coverageUntil={rota?.now.until} request={request}/>
      <nav className="oc-rota-actions" aria-label="Shift history">
       <button type="button" disabled={from-14*86_400_000<Date.UTC(2000,0,1)} onClick={()=>{setWindows([]);setFrom(value=>value-14*86_400_000);}}>Previous two weeks</button>
       <button type="button" onClick={()=>{setWindows([]);setFrom(Date.now());}}>Current two weeks</button>
       <button type="button" disabled={from+28*86_400_000>Date.UTC(2101,0,1)} onClick={()=>{setWindows([]);setFrom(value=>value+14*86_400_000);}}>Next two weeks</button>
      </nav>
      <p className="oc-quiet">{shortTime(from,schedule.timezone)} – {shortTime(from+14*86_400_000,schedule.timezone)} · {schedule.timezone}. Past coverage uses the saved rota and retained overrides.</p>
      <WeekBands rotas={[{id, name:schedule.name, week:bands}]} from={from} to={from + 14 * 86_400_000} title={from+14*86_400_000<=Date.now()?"Previous shifts":"Next two weeks"} zone={schedule.timezone} selectable={band=>band.member?.id===actor.id&&Date.parse(band.from)>Date.now()} onShift={band => {if (band.member?.id === actor.id && Date.parse(band.from) > Date.now()) openSwap(band);}}/>
      <div className="oc-rota-actions">{canEdit && <button type="button" onClick={openCover}>Cover a shift</button>}{responsive && <button type="button" onClick={() => openSwap()}>Request a swap</button>}</div>
      {schedule.overrides.length > 0 && <section className="oc-card"><h2>Cover</h2><ul className="oc-cover-list">{schedule.overrides.filter(override=>Date.parse(override.start)<from+14*86_400_000&&Date.parse(override.end)>from).map(override => <li key={override.id}><div><strong>{person(override.member)?.name ?? 'Nobody on call'}</strong><p>{override.role} · {shortTime(override.start, schedule.timezone)} – {shortTime(override.end, schedule.timezone)}</p></div>{canEdit && <Tooltip label="Remove cover"><button type="button" aria-label="Remove cover" onClick={() => {setSheet('cover');void reviewChange({...schedule, overrides:schedule.overrides.filter(row => row.id !== override.id)});}}>×</button></Tooltip>}</li>)}</ul></section>}
      <div className="oc-coordination"><ScheduleCoordination rotaPage onRequestSwap={() => openSwap()} schedule={schedule} state={state} actor={actor} onChanged={changed}/></div>
      {backupUnpaged.length > 0 && <p data-backup-unpaged>The backup is not paged yet{scheduleServices(schedule).length > 1 && ' for ' + backupUnpaged.map(id => state.services.find(service => service.id === id)?.name ?? id).join(', ')}. Open <strong>Paging policy</strong> to set how long Oncall waits before it pages them.</p>}
      <details className="oc-card oc-paging"><summary>Paging policy</summary>{policyGroups(schedule,data?.policies??[]).map((services,_,groups)=><div key={services[0]}>
        {groups.length>1&&<h3>{services.map(id=>state.services.find(service=>service.id===id)?.name??id).join(', ')}</h3>}
        <ScheduleSummary showCalendar={false} schedule={{...schedule,service:services[0]}} policies={data?.policies ?? []} members={state.members} admin={canEdit} request={request} onSaved={() => {void load();}}/></div>)}</details>
    </>}
    {sheet && schedule && <RotaSheet title={sheet === 'cover' ? 'Cover a shift' : 'Request a swap'} close={close} recoverFocus={sheet === 'cover' && !review && !!failures.failure && !failures.failure.read}><p className="oc-quiet">{schedule.timezone}</p><FailureLine failure={failures.failure}/>
      {review ? <ReviewedChange key={review.digest} review={review} busy={busy} onApply={() => void apply()}/> : sheet === 'cover' ? <ValidationForm onSubmit={event => {event.preventDefault();void coverShift();}}>
        <RotaField label={<>Who</>}><select value={cover.member} onChange={event => updateCover({member:event.target.value})}><option value="">Nobody on call</option>{state.members.filter(person => person.active && ['admin','responder'].includes(person.role)).map(person => <option value={person.id} key={person.id}>{person.name}</option>)}</select></RotaField>
        <RotaField label={<>Role</>}><select value={cover.role} onChange={event => updateCover({role:event.target.value as 'primary'|'backup'})}><option value="primary">Primary</option><option value="backup">Backup</option></select></RotaField>
        <CoverTime label="From" local={cover.start} zone={schedule.timezone} selected={cover.startAt} change={(start, startAt) => updateCover({start, startAt})}/>
        <CoverTime label="To" local={cover.end} zone={schedule.timezone} selected={cover.endAt} change={(end, endAt) => updateCover({end, endAt})}/>
        <button type="submit" disabled={busy}>Review change</button>
      </ValidationForm> : <ValidationForm onSubmit={event => {event.preventDefault();void requestSwap();}}>{coveredShifts && <p>Shifts with existing cover cannot be swapped. {canEdit ? 'Close this dialog and use Remove cover in the Cover list, then review and apply the change before requesting a swap.' : 'Ask a rota administrator to remove the existing cover, review and apply the change before requesting a swap.'}</p>}{ownShifts.length ? <>{ownShifts.length > 1 ? <RotaField label={<>Shift to swap</>}><select value={shiftKey(swapShift)} onChange={event => updateSwap({selected:ownShifts.find(band => shiftKey(band) === event.target.value) ?? null})}>{ownShifts.map(band => <option key={shiftKey(band)} value={shiftKey(band)}>{shortTime(band.from, schedule.timezone)} · {band.role}</option>)}</select></RotaField> : <p>Shift · {shortTime(ownShifts[0].from,schedule.timezone)} · {ownShifts[0].role}</p>}<RotaField label={<>Substitute</>}><select required value={substitute} onChange={event => updateSwap({substitute:event.target.value})}><option value="">Choose a person</option>{state.members.filter(person => person.active && person.id !== actor.id && ['admin','responder'].includes(person.role)).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></RotaField><button type="submit" aria-describedby={!substitute?swapHintId:undefined} disabled={busy || !substitute}>Request</button>{!substitute&&<p id={swapHintId}>Choose a substitute to enable requesting this swap.</p>}</> : <p>You have no eligible upcoming shift in these two weeks. Use Next two weeks to find a later shift.</p>}</ValidationForm>}
    </RotaSheet>}
  </section></div>;
}
