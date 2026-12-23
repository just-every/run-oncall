import type {Alert,Entry,Incident} from '../domain.ts';
import {isShared} from '../../../orchestration/outage.ts';

/** Who answered first, on the alert itself or on an incident that holds it. A recorded page is never an answer, and
 * neither is an outage's answer that ended because this alert became worse. */
export function firstAnswer(alert:Alert,incidents:Incident[]):Entry|undefined {
  return [
    ...(alert.coordination?.history??[]).filter(entry=>entry.kind==='bulk-acknowledge'&&!(alert.coordination!.state==='open'&&isShared(entry))),
    ...incidents.flatMap(incident=>incident.timeline.filter(entry=>entry.lifecycle?.to==='acknowledged')),
  ].sort((a,b)=>a.at.localeCompare(b.at))[0];
}
