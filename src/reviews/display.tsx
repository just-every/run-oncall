import {shortTime,browserZone} from './time';
import type { ReactNode } from 'react';
import type { Action, Incident } from '../family/response-operations/domain';
import type { ResponseDuration } from './report';
import { acknowledgedText } from './acknowledger';

export const incidentStateLabel = (value: string) => ({declared:'Declared',acknowledged:'Acknowledged',mitigating:'Mitigating',recovered:'Recovered',resolved:'Resolved',erased:'Erased incident',active:'Active'}[value] ?? value);
export const severityLabel = (value: string) => ({critical:'Critical',warning:'Warning',info:'Information'}[value] ?? value);
export const urgencyLabel = (value: string) => ({high:'High',low:'Low'}[value] ?? value);
export const completionLabel = (value: string | undefined) => value === 'human-review' ? 'Human review' : 'Completes with evidence';

export function followupActor(incident: Incident, action: Action, record: NonNullable<Action['submission'] | Action['accepted']>, name: (id: string) => string) {
  if (!('evidence' in record) && action.completionPolicy === 'human-review') return name(record.by);
  const candidates = incident.timeline.filter(row => row.kind === 'complete' && row.actor === record.by && row.at === record.at);
  const entry = candidates.findLast(row => row.actionId === action.id);
  if (entry) return entry.metadata?.agent?.label ?? name(record.by);

  // Earlier events lack an action ID. Never borrow another action's agent label.
  const message = action.completionPolicy === 'human-review' ? 'Completion evidence submitted; awaiting human acceptance' : 'Completed under evidence policy';
  const matches = candidates.filter(row => !row.actionId && row.text === `${message}: ${action.title} — ${action.evidence}`);
  if (matches.length > 1 && matches.some(row => row.metadata?.agent)) return 'Unconfirmed submitter';
  return matches[0]?.metadata?.agent?.label ?? name(record.by);
}

export const utc = (value: string) => shortTime(value);
const decimal = new Intl.NumberFormat('en', {maximumFractionDigits: 1});
const secondsFormat = new Intl.NumberFormat('en', {maximumFractionDigits: 3});
export function duration(seconds: number | null, lowerBound = false) {
  if (seconds === null) return 'No samples';
  if (seconds < 60) return seconds > 0 && seconds < 0.001 ? '<0.001 s' : `${secondsFormat.format(seconds)} s`;
  const unit = seconds < 3600 ? 60 : 3600;
  // Rounding an "at least" value up would claim more time than we observed.
  const elapsed = lowerBound ? Math.floor(seconds / (unit / 10)) / 10 : seconds / unit;
  return `${decimal.format(elapsed)} ${unit === 60 ? 'min' : 'h'}`;
}
export function EvidenceLink({url, children}: {url: string | null | undefined; children?: ReactNode}) {
  let safe = false;
  try { safe = !!url && ['https:', 'http:'].includes(new URL(url).protocol); } catch { /* Retained invalid links remain visible as text. */ }
  return safe ? <a href={url!} target="_blank" rel="noreferrer">{children ?? url} ↗</a> : url ? <span>{url} (not an HTTP(S) link)</span> : null;
}
export function DurationSource({value,zone=browserZone()}: {value: ResponseDuration;zone?:string}) {
  return <div className="response-source">
    <strong>{value.status === 'unknown' ? 'Unknown duration' : value.status === 'censored' ? `At least ${duration(value.seconds, true)} · censored` : `${duration(value.seconds)} · measured`}</strong>
    <p>{value.reason.replace(/\bgeneratedAt\b/g, 'the report time').replace(/\bseconds is a lower bound\b/g, 'the duration is a lower bound')}</p>
    {value.acknowledgedBy && <p>{acknowledgedText(value.acknowledgedBy)}</p>}
    <p className="review-meta">{value.sourceKind === 'source-event' ? 'Report accepted' : 'Source time'}: {value.sourceAt ? shortTime(value.sourceAt,zone) : 'Unavailable'}<br />
      Record: {value.sourceKind === 'structured' ? 'Recorded timeline entry' : value.sourceKind === 'legacy-derived' ? 'Earlier timeline entry' : value.sourceKind === 'source-event' ? 'Source event' : 'Unavailable'}</p>
    {value.evidence && <EvidenceLink url={value.evidence}>{value.sourceKind === 'source-event' ? 'Source evidence' : 'Recorded attestation'}</EvidenceLink>}
  </div>;
}
