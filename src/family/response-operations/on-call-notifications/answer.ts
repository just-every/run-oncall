import type {Alert,Entry,Incident} from '../domain.ts';

/** Who answered first, on the alert itself or on an incident that holds it. A recorded page is never an answer. */
export function firstAnswer(alert:Alert,incidents:Incident[]):Entry|undefined {
  return [
    ...(alert.coordination?.history??[]).filter(entry=>entry.kind==='bulk-acknowledge'),
    ...incidents.flatMap(incident=>incident.timeline.filter(entry=>entry.lifecycle?.to==='acknowledged')),
  ].sort((a,b)=>a.at.localeCompare(b.at))[0];
}
