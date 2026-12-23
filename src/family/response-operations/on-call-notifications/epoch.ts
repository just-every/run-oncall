import type {OnCallRecord,OnCallRun} from './model.ts';
import type {Alert} from '../domain.ts';
import {leftAnswer} from '../../../orchestration/outage.ts';

/** The notification run as it stood when a later trigger raised its alert to high urgency, including the incident its assignment was written in. */
export type OnCallEpoch = Pick<OnCallRun,'state'|'policy'|'urgency'|'incident'|'assignee'|'startedAt'|'secondStepAt'|'endsAt'|'step'|'endedAt'|'outcome'>;
/** A run opened because a quiet began (lowered to low urgency) or ended with the alert still open. The run it replaced stays inside. */
export type OnCallAfter = {quiet:string; edge:'start'|'end'; prior:OnCallRun|null};
export type OnCallRaise = {event:string; prior:OnCallEpoch|null};
export const epochKeys = ['state','policy','urgency','incident','assignee','startedAt','secondStepAt','endsAt','step','endedAt','outcome'] as const;
export const raisedText = 'Urgency raised to high; high-urgency rules restarted';

// Records made after a raise take their own prefix, so a rule or delivery from
// the earlier epoch can never share an ID with one from the high epoch.
export const recordBase = (run:Pick<OnCallRun,'id'|'raise'|'after'>) => run.id+(run.after?`:quiet-${run.after.edge}:${run.after.quiet}`:'')+(run.raise?':raised':'');
export const currentRecord = (run:Pick<OnCallRun,'id'|'raise'|'after'>,record:Pick<OnCallRecord,'id'>) => record.id.startsWith(recordBase(run)+':');

/** Escalated again after the answer of its outage ended, an alert asks each step anew, under names of its own. */
const again = (alert:Alert|undefined) => {const left = alert&&leftAnswer(alert);return left ? `again:${Date.parse(left)}:` : '';};
export const stepBase = (alert:Alert|undefined,run:Pick<OnCallRun,'id'|'raise'|'after'>,step:number) => `${recordBase(run)}:${step}:${again(alert)}`;

/** Mails that tell the person who answered an outage of an alert that joined it. */
const toldBase = (run:Pick<OnCallRun,'id'|'raise'|'after'>) => recordBase(run)+':1:told:';
export const toldId = (run:Pick<OnCallRun,'id'|'raise'|'after'>,rule:string,at:number) => `${toldBase(run)}${at}:${rule}`;
export const updates = (run:OnCallRun) => run.records.filter(record=>record.id.startsWith(toldBase(run)));

/** Records of somebody who became first on call during a step, or after the escalation had ended. */
const handoverBase = (run:Pick<OnCallRun,'id'|'raise'|'after'>,step:number) => `${recordBase(run)}:${step}:handover:`;
export const handoverId = (alert:Alert,run:OnCallRun,member:string,rule:string) => `${handoverBase(run,run.step)}${member}:${again(alert)}${rule}`;
export const handedOver = (run:Pick<OnCallRun,'id'|'raise'|'after'>,record:Pick<OnCallRecord,'id'|'step'>) => record.id.startsWith(handoverBase(run,record.step));

/** The run and every run a quiet replaced, newest first. */
export function runs(run:OnCallRun|null|undefined):OnCallRun[] {
  return run ? [run,...runs(run.after?.prior)] : [];
}

/** The header a record was made under: the run itself, or the epoch the raise closed. */
export function epochOf(run:OnCallRun,record:Pick<OnCallRecord,'id'>):OnCallRun {
  const prior = run.raise?.prior;
  if(!prior||currentRecord(run,record))return run;
  const {raise,...rest} = run;
  return {...rest,...prior,records:run.records.filter(r=>!currentRecord(run,r))};
}
