import {useEffect,useState} from 'react';
import {PagerNotice} from '../on-call/PagerNotice';
import {usePagingChannels} from '../paging/usePagingChannels';
import {request} from '../useWorkspace';
import {failureMessage} from '../app/FailureLine';
import type {NotificationRules} from '../family/response-operations/on-call-notifications/rules';

type View=NotificationRules & {revision:number;emailChoices?:Record<string,boolean>;delivery?:Record<string,string|null>};
/** Said when a rule is saved, not on the night it is needed. */
const blocked=(view:View)=>{
 const rules=view.rules.flatMap((rule,index)=>view.delivery?.[rule.id]?[`Rule ${index+1} cannot page anyone: ${view.delivery[rule.id]}.`]:[]);
 return rules.length?' '+rules.join(' '):'';
};
/** Person-owned contact methods and notification rules. */
export function PersonNotifications({member,editable,ownRules}:{member:string;editable:boolean;ownRules:boolean}) {
 const [value,setValue]=useState<View|null>(null),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const paging=usePagingChannels(),own=paging.channels?.email==='any';
 const path='/api/members/'+encodeURIComponent(member)+'/notification-rules';
 useEffect(()=>{if(!open)return;let active=true;void request(path).then(next=>{if(active){setValue(next);setError('');}}).catch(cause=>{if(active)setError(failureMessage(cause));});return()=>{active=false;};},[open,path]);
 const change=(next:View)=>{setValue({...next,emailChoices:undefined,delivery:undefined});setNotice('');};
 const ask=async(rule:string,revision:number)=>{
  setBusy(true);setError('');setNotice('');
  try{
   await request('/api/members/'+encodeURIComponent(member)+'/request-email-choice',{rule,revision});
   setNotice(`The ${own?'mail service':'relay'} accepted the request. The recipient has 24 hours to choose.`);
  }catch(cause){setError(failureMessage(cause));}
  finally{setBusy(false);}
 };
 return <details className="person-notifications" onToggle={event=>setOpen(event.currentTarget.open)}><summary>Contact methods and notification rules</summary>
  <PagerNotice {...paging}/>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {value&&<form onSubmit={async event=>{event.preventDefault();setBusy(true);setError('');setNotice('');try{const saved:View=await request(path,{revision:value.revision,contacts:value.contacts,rules:value.rules});setValue(saved);setNotice('Contact methods and notification rules saved.'+blocked(saved));}catch(cause){setError(failureMessage(cause));}finally{setBusy(false);}}}>
   <h4>Contact methods</h4>
   {!value.contacts.length&&<p>No contact methods recorded.</p>}
   {value.contacts.map((contact,index)=><fieldset key={contact.id} disabled={!editable||busy}><legend>Contact {index+1}</legend>
    <label className="field">Label<input required maxLength={100} value={contact.label} onChange={event=>change({...value,contacts:value.contacts.map(c=>c.id===contact.id?{...c,label:event.target.value}:c)})}/></label>
    <label className="field">Method<select aria-label="Method" value={contact.type} onChange={event=>{const type=event.target.value as 'email'|'sms'|'phone';change({...value,contacts:value.contacts.map(c=>c.id===contact.id?{...c,type,address:type==='sms'?'':c.address,countryCode:type==='phone'?c.countryCode??1:null}:c)});}}><option value="email">Email</option><option value="sms">SMS</option><option value="phone">Phone</option></select></label>
    {contact.type==='phone'&&<label className="field">Country calling code<input required type="number" min={1} max={999} value={contact.countryCode??''} onChange={event=>change({...value,contacts:value.contacts.map(c=>c.id===contact.id?{...c,countryCode:Number(event.target.value)}:c)})}/></label>}
    {contact.type==='sms'?<p>SMS goes to the installation owner’s mobile confirmed with the relay.</p>:<label className="field">{contact.type==='email'?'Email address':'National number'}<input required type={contact.type==='email'?'email':'tel'} value={contact.address} onChange={event=>change({...value,contacts:value.contacts.map(c=>c.id===contact.id?{...c,address:event.target.value}:c)})}/></label>}
    {contact.type==='phone'&&<p>Oncall cannot make phone calls, so a rule for this number sends nothing. Add an email contact for pages.</p>}
    {editable&&<button type="button" onClick={()=>change({...value,contacts:value.contacts.filter(c=>c.id!==contact.id),rules:value.rules.filter(r=>r.contact!==contact.id)})}>Remove contact {index+1}</button>}
   </fieldset>)}
   {editable&&<button type="button" disabled={busy||value.contacts.length>=20} onClick={()=>change({...value,contacts:[...value.contacts,{id:crypto.randomUUID(),type:'email',label:'Work email',address:'',countryCode:null}]})}>Add contact method</button>}
   <h4>Notification rules</h4>
   <p>Choose email or SMS, the alert urgency and how long to wait after the escalation step begins. Email goes first when both have the same delay. {paging.channels?.email==='owner'&&'Email pages go to the owner’s verified email address.'}</p>
   {!value.rules.length&&<p>No notification rules recorded.</p>}
   {value.rules.map((rule,index)=><fieldset key={rule.id} disabled={!editable||busy}><legend>Rule {index+1}</legend>
    {rule.enabled!==undefined&&<label><input type="checkbox" checked={rule.enabled} disabled={!ownRules} onChange={event=>change({...value,rules:value.rules.map(r=>r.id===rule.id?{...r,enabled:event.target.checked}:r)})}/> Rule on</label>}
    {value.emailChoices?.[rule.id]===true&&<p>{own?'This mailbox is confirmed: page mails sign this person in. Saving changes requires a new confirmation.':'The recipient opted in. Saving changes requires a new opt-in.'}</p>}
    {value.emailChoices?.[rule.id]===false&&!(own&&rule.enabled===false)?<><p>{own?'Page mails cannot sign this person in until they confirm this mailbox. They have no password.':'The recipient must opt in by email before pages can start.'}</p>
     {editable&&<button type="button" onClick={()=>void ask(rule.id,value.revision)}>{own?'Ask to confirm mailbox':'Request email opt-in'}</button>}</>
     :rule.enabled===false?<p>Held until the member turns it on.</p>
     :value.delivery?.[rule.id]&&<p><strong>Cannot page anyone:</strong> {value.delivery[rule.id]}.</p>}
    <label className="field">Contact<select aria-label="Contact" value={rule.contact} onChange={event=>change({...value,rules:value.rules.map(r=>r.id===rule.id?{...r,contact:event.target.value}:r)})}>{value.contacts.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
    <label className="field">Urgency<select aria-label="Urgency" value={rule.urgency} onChange={event=>change({...value,rules:value.rules.map(r=>r.id===rule.id?{...r,urgency:event.target.value as 'high'|'low'}:r)})}><option value="high">High</option><option value="low">Low</option></select></label>
    <label className="field">Delay in minutes<input required type="number" min={0} max={1440} value={rule.delayMinutes} onChange={event=>change({...value,rules:value.rules.map(r=>r.id===rule.id?{...r,delayMinutes:Number(event.target.value)}:r)})}/></label>
    {editable&&<button type="button" onClick={()=>change({...value,rules:value.rules.filter(r=>r.id!==rule.id)})}>Remove rule {index+1}</button>}
   </fieldset>)}
   {editable&&<><button type="button" disabled={busy||!value.contacts.length||value.rules.length>=40} onClick={()=>change({...value,rules:[...value.rules,{id:crypto.randomUUID(),contact:value.contacts[0].id,delayMinutes:0,urgency:'high'}]})}>Add notification rule</button><button type="submit" disabled={busy}>Save notification rules</button></>}
  </form>}
 </details>;
}
