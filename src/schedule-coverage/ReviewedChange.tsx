import {useState,useEffect,useRef,useId} from 'react';
import type {ScheduleReview} from './review';

export function ReviewedChange({review,busy,onApply,focusOnOpen=true}:{review:ScheduleReview;busy:boolean;onApply:()=>void;focusOnOpen?:boolean}) {
 const [confirmed,setConfirmed]=useState(false),[shown,setShown]=useState(80);
 const panel=useRef<HTMLElement>(null), hintId=useId();
 const hint=busy?'Applying reviewed change…':!confirmed?'Select “I reviewed these assignments and gaps” to enable applying this change.':null;
 useEffect(()=>{if(!focusOnOpen)return;const heading=panel.current?.querySelector<HTMLElement>('h2');heading?.focus();heading?.scrollIntoView({block:'nearest'});},[]);
 const rows=[...review.intervals].sort((a,b)=>Number(b.after===null)-Number(a.after===null)||a.start-b.start||a.role.localeCompare(b.role));
 const duplicateBackup=review.coverage.some(span=>span.warnings.some(warning=>warning.startsWith('backup: same member ')));
 const name=(id:string|null)=>id===null?'Coverage gap':review.members.find(m=>m.id===id)?.name??'Unavailable member';
 // Clock-change rows already show both offsets. Ranges need the offset at each endpoint.
 const date=(at:number,clockZone?:string)=>{
  const instant=new Date(at);
  return <time dateTime={instant.toISOString()}>{instant.toLocaleString('en-GB',{
   timeZone:clockZone??review.schedule.timezone,timeZoneName:clockZone?undefined:'shortOffset',
   day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
   second:at%60000?'2-digit':undefined,fractionalSecondDigits:at%1000?3:undefined,
  })}</time>;
 };
 const rule=(value:string)=>value.replace(/^rotation/,'Regular rotation').replace(/^override/,'Cover').replace(/^gap/,'Coverage gap');
 return <section ref={panel} tabIndex={-1} className="scheduling-panel oc-review" aria-label="Review schedule changes">
  <h2 tabIndex={-1}>Review change</h2>
  <p>{date(review.from)} – {date(review.to)} · {review.schedule.timezone}</p>
  {review.clocks.length>0&&<><h3>Clock changes</h3><ul>{review.clocks.map(c=><li key={c.zone+c.at}>DST / clock change: {c.zone}, {date(c.at,c.zone)}, {c.before} → {c.after}</li>)}</ul></>}
  <p>{review.intervals.length} resolved role spans; {review.intervals.filter(row=>row.after===null).length} uncovered spans. Gaps first.</p>
  {duplicateBackup&&<p><strong>Backup stays uncovered when the same person is on primary.</strong> Choose another person to cover those times.</p>}
  <div className="scheduling-window-list" tabIndex={0} role="region" aria-label="Coverage change intervals">{rows.slice(0,shown).map(row=><div className="scheduling-window" key={row.role+row.start}>
   <p>{date(row.start)} → {date(row.end)}</p>
   <p><strong>{row.role}: {name(row.before)} → {name(row.after)}</strong></p>
   <p>{row.before===row.after?'Holder unchanged':`Loses: ${name(row.before)}. Gains: ${name(row.after)}.`}</p>
   <details><summary>Why this assignment</summary><p>{rule(row.rule)}.</p></details>
   {row.newGap&&<strong>New coverage gap</strong>}{row.closedGap&&<strong>Previously uncovered interval becomes covered</strong>}
  </div>)}</div>
  {shown<rows.length&&<button type="button" onClick={()=>setShown(n=>n+80)}>Show more spans</button>}
  <label style={{display:"flex",alignItems:"center",gap:"0.5rem",margin:"1rem 0"}}><input type="checkbox" style={{width:"auto",minHeight:"auto",flexShrink:0}} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/><span>I reviewed these assignments and gaps</span></label>
  <button type="button" aria-describedby={hint?hintId:undefined} disabled={busy||!confirmed} onClick={onApply}>Apply reviewed change</button>
  {hint&&<p id={hintId} role="status">{hint}</p>}
  <details><summary>About this review</summary><p>Applying changes the whole rota; only the coverage in this range is shown. Existing slots stay in the proposal, and unavailable people show as gaps. A changed rota or workspace needs a fresh review. Applying it changes no paging policy or notification rule.</p></details>
 </section>;
}
