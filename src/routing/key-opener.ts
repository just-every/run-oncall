import type {State} from '../family/response-operations/domain';

// A key an agent made is told apart by the start of its digest. The key itself never enters a record.
export const keyFingerprint=(digest:string)=>digest.slice(0,12);
const opened=(id:string)=>' key '+id+'; revision ';
export const openedText=(provider:string,id:string,revision:number,rule:number,digest:string)=>
  `Configured routed ${provider}${opened(id)}${revision}; rule version ${rule}; fingerprint ${keyFingerprint(digest)}`;
export const shownText=(id:string,revision:number,fingerprint:string)=>`Showed the address of${opened(id)}${revision}; fingerprint ${fingerprint}. It is shown once.`;

/** The agent that last made this address's key. Give the current digest to learn whether the key is still that agent's:
 * a person who replaces it in Settings takes the address over. */
export function agentOpener(state:State,id:string,digest?:string) {
  const entry=state.audit.findLast(row=>row.kind==='routing-key'&&!!row.metadata?.agent&&row.text.startsWith('Configured routed ')&&row.text.includes(opened(id)));
  const agent=entry?.metadata?.agent;
  if(!agent||digest!==undefined&&!entry!.text.endsWith('; fingerprint '+keyFingerprint(digest)))return null;
  return {agent,at:entry!.at};
}
/** Who to name for a key: the agent that made this address, or the one that bound a receiver from a reviewed PagerDuty import.
 * Naming gives no right to change it. Only agentOpener does, and a receiver has its own tools. */
export const keyOpener=(state:State,id:string,digest?:string)=>agentOpener(state,id,digest)?.agent??
  state.audit.findLast(row=>row.kind==='routing-key'&&!!row.metadata?.agent&&/^(Bound|Staged) PagerDuty /.test(row.text)&&row.text.includes(' receiver '+id+' and '))?.metadata?.agent;
export const shownAt=(state:State,id:string,fingerprint:string)=>
  state.audit.find(row=>row.kind==='routing-key'&&row.text.startsWith('Showed the address of'+opened(id))&&row.text.includes('; fingerprint '+fingerprint+'.'))?.at??null;

/** Who closed a key, from its own history. */
export const keyCloser=(state:State,id:string)=>state.audit.findLast(row=>row.kind==='intake-source-revoked'&&['; revision ',' at revision '].some(text=>row.text.startsWith('Revoked integration '+id+text)));
/** The newest message this key brought in that Oncall kept: an alert, a recovery or an SNS message. */
export function lastReceived(state:State,id:string):string|null {
  const times=(state.intakeReceipts??[]).filter(row=>row.source===id).map(row=>row.acceptedAt);
  const sns=state.intakeSources?.find(row=>row.id===id)?.sns?.lastNotification;
  return [...times,...(sns?[sns]:[])].sort((a,b)=>Date.parse(a)-Date.parse(b)).at(-1)??null;
}
