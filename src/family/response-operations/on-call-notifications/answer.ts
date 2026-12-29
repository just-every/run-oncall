import type {Alert,Entry,Incident} from '../domain.ts';
import {isShared,pagesAgainText} from '../../../orchestration/outage.ts';
import {runs} from './epoch.ts';

/** The answers recorded on the alert itself, oldest first: what somebody acknowledged here, and the answer of its outage
 * while that holds, also after the alert closed. A shared answer is over once a later entry gives or withdraws one, the
 * alert is open again, or an escalation began after it, as when the alert became worse. The entry that withdraws one never is an answer. */
export function alertAnswers({coordination,onCall}:Alert):Entry[] {
  const given = coordination?.history.filter(entry=>entry.kind==='bulk-acknowledge')??[], last = given.findLast(isShared);
  const holds = (entry:Entry) => entry===last&&entry.text!==pagesAgainText&&coordination!.state!=='open'
    &&!runs(onCall).some(run=>Date.parse(run.startedAt)>Date.parse(entry.at));
  return given.filter(entry=>!isShared(entry)||holds(entry));
}

/** Who answered first, on the alert itself or on an incident that holds it. A recorded page is never an answer. */
export function firstAnswer(alert:Alert,incidents:Incident[]):Entry|undefined {
  return [
    ...alertAnswers(alert),
    ...incidents.flatMap(incident=>incident.timeline.filter(entry=>entry.lifecycle?.to==='acknowledged')),
  ].sort((a,b)=>a.at.localeCompare(b.at))[0];
}
