import {useEffect,useRef,useState} from 'react';
import {useNavigate} from '@tanstack/react-router';
import type {Incident,State} from '../family/response-operations/domain';
import {request} from '../useWorkspace';
import {useAutosave,autosaveRequest} from '../app/autosave/useAutosave';
import {SavedState,SaveFeedback} from '../app/autosave/SavedState';
import {InlineConfirm} from '../app/autosave/InlineConfirm';
import {leaveAfterSaving} from '../app/autosave/leaveGuard';
import {Tooltip} from '../app/Tooltip';
import {FailureLine,useActionFailure} from '../app/FailureLine';
import {ReviewMaterial,type Material} from './ReviewMaterial';
import type {ReviewProps} from './ReviewsHome';
import {shortTime} from './time';
export function ReviewSheet({incident,state,canEdit,command,onOpenIncident,onSaved,draftScope}:ReviewProps&{incident:Incident}) {
  const navigate=useNavigate(), sheet=useRef<HTMLDivElement>(null), failures=useActionFailure();
  const [material,setMaterial]=useState<Material|null>(null),[confirm,setConfirm]=useState(false),[accepting,setAccepting]=useState(false),[menu,setMenu]=useState(false);
  const canAccept=canEdit&&incident.state==='resolved'&&!incident.reviewAcceptance;
  const acceptance=incident.reviewAcceptance;
  const reviewer=acceptance && (incident.timeline.findLast(entry=>entry.review&&entry.actor===acceptance.by&&entry.at===acceptance.at)?.metadata?.agent?.label
    ??state.members.find(member=>member.id===acceptance.by)?.name??'Former member');
  const snapshot=(i:Incident)=>({values:{text:i.review,rootCause:i.rootCause??i.reviewAcceptance?.rootCause??'',impact:i.impact??i.reviewAcceptance?.impact??''},revision:i.revision});
  const save=useAutosave({keepSaved:true,storageKey:'review:'+draftScope+':'+incident.id,snapshot:snapshot(incident),read:async()=>{const state:State=await request('/api/state');return snapshot(state.incidents.find(i=>i.id===incident.id)!);},write:async change=>{
    const result:Incident=await autosaveRequest('/api/command',{type:'review',incident:incident.id,revision:change.revision,field:change.field==='text'?'review':change.field,to:change.to});onSaved(result);return snapshot(result);
  }});
  const layers=useRef({menu,confirm});layers.current={menu,confirm};
  const close=()=>{void leaveAfterSaving(()=>{void navigate({to:'/reviews',resetScroll:false} as any);});};
  async function refresh(){try{const value:Material=await request('/api/reviews/'+encodeURIComponent(incident.id)+'/material');setMaterial(value);failures.clear();}catch(error){failures.show(error,{read:true,target:null,retry:refresh});}}
  useEffect(()=>{void refresh();},[incident.id,incident.revision,state.revision]);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
    const frame=requestAnimationFrame(()=>(sheet.current?.querySelector<HTMLElement>('textarea')??sheet.current?.querySelector<HTMLElement>('button'))?.focus({preventScroll:true}));
    return()=>{document.body.style.overflow=overflow;cancelAnimationFrame(frame);requestAnimationFrame(()=>previous?.isConnected&&previous.focus({preventScroll:true}));};
  },[]);
  const closeRef=useRef(close);closeRef.current=close;
  useEffect(()=>{
    // Escape closes the review wherever focus is: acceptance removes the focused button and leaves focus on the page.
    const onKey=(e:KeyboardEvent)=>{
      if(e.key!=='Escape'||e.defaultPrevented)return;
      e.preventDefault();
      if(layers.current.menu)setMenu(false);else if(layers.current.confirm)setConfirm(false);else closeRef.current();
    };
    document.addEventListener('keydown',onKey);
    return()=>document.removeEventListener('keydown',onKey);
  },[]);
  return <div className="review-sheet-layer"><div className="review-sheet-shade"/>
    <div className="review-sheet panel padded" role="dialog" aria-modal="true" aria-labelledby="review-sheet-title" ref={sheet} onKeyDown={e=>{
      if(e.key==='Tab'){const nodes=[...sheet.current!.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],textarea:not(:disabled),input:not(:disabled),summary')].filter(n=>n.getClientRects().length);const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}}
    }}>
      <header className="review-sheet-head"><div><h2 id="review-sheet-title">{incident.title}</h2><a href={'/incidents/'+encodeURIComponent(incident.id)} onClick={e=>{e.preventDefault();void leaveAfterSaving(()=>onOpenIncident(incident.id));}}>Open incident</a></div>
        <Tooltip label="Review actions"><button aria-label="Review actions" aria-expanded={menu} onClick={()=>setMenu(!menu)}>⋯</button></Tooltip>
        <Tooltip label="Close review"><button aria-label="Close review" onClick={close}>×</button></Tooltip>
      </header>
      {menu&&<div className="review-sheet-menu"><button disabled={accepting} onClick={()=>{setMenu(false);void refresh();}}>Refresh material</button></div>}
      <FailureLine failure={failures.failure}/>
      {(['text','rootCause','impact'] as const).map(field=><div key={field} className="review-edit"><label className="field"><span>{field==='text'?'Review':field==='rootCause'?'Root cause':'Impact'} <SavedState state={save.states[field]}/></span><textarea aria-label={field==='text'?'Review':field==='rootCause'?'Root cause':'Impact'} rows={field==='text'?4:3} maxLength={field==='text'?10000:3000} value={save.values[field]} readOnly={!canEdit||incident.state!=='resolved'} disabled={accepting} onChange={e=>{setConfirm(false);save.change(field,e.target.value,'text');}} onBlur={()=>save.blur(field)}/></label><SaveFeedback state={save.states[field]} retry={()=>save.retry(field)} useMine={()=>save.useMine(field)}/></div>)}
      {incident.state!=='resolved'&&<p>Resolve the incident before writing its review.</p>}
      {acceptance&&<p className="review-meta">Accepted by {reviewer} · {shortTime(acceptance.at)}</p>}
      {accepting&&<p role="status">Wait for review acceptance to finish.</p>}
      {!canEdit&&<p>A responder or administrator can write and accept this review.</p>}
      {canAccept&&!accepting&&!Object.values(save.values).every(v=>v.trim())&&<p>Complete Review, Root cause and Impact to accept this review.</p>}
      {canAccept&&<button disabled={accepting||!Object.values(save.values).every(v=>v.trim())} onClick={async()=>{if(await save.flush())setConfirm(true);}}>Accept review · confirm next</button>}
      {canAccept&&confirm&&<InlineConfirm action="Accept this review" keep="Keep writing" busy={accepting} onCancel={()=>setConfirm(false)} onConfirm={async()=>{
        if(!await save.flush())return;setAccepting(true);failures.clear();
        try{const retained:Material=await request('/api/reviews/'+encodeURIComponent(incident.id)+'/material');const result:Incident=await autosaveRequest('/api/command',{type:'review',incident:incident.id,revision:retained.incidentRevision,...save.values,accept:true,materialRevision:retained.incidentRevision,materialWorkspaceRevision:retained.workspaceRevision});onSaved(result);setConfirm(false);await refresh();}catch(error){failures.show(error);}finally{setAccepting(false);}
      }}>Accept the Review, Root cause and Impact on screen now as your human assessment?</InlineConfirm>}
      {material&&<ReviewMaterial material={material} state={state}/>}
      {canEdit&&<p><a href={'/incidents/'+encodeURIComponent(incident.id)+'#add-follow-up'} onClick={e=>{
        if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
        e.preventDefault();
        void leaveAfterSaving(()=>{void navigate({to:'/incidents/$id',params:{id:incident.id},hash:'add-follow-up'});});
      }}>Add a follow-up on this incident</a></p>}
    </div>
  </div>;
}
