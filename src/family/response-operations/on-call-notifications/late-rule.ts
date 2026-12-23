import type {Alert, State} from '../domain.ts';
import {boundary, totalSteps} from './direct.ts';
import {currentRecord, stepBase} from './epoch.ts';
import {pageChannel, type EnabledChannels, type OnCallRecord, type OnCallRun} from './model.ts';
import {untold} from './untold.ts';

const minute = 60_000, iso = (at: number) => new Date(at).toISOString();
const sends = ({contact}: OnCallRecord, channels: EnabledChannels) => {const channel = pageChannel(contact);return !!channel && channels[channel];};
/** Rules of the people an escalation asked whose time comes after the wait of their step. Somebody asked again in a later
 * step has the rule there. A rule for a channel that is off can reach nobody. */
const lateRules = (run: OnCallRun, channels: EnabledChannels) => run.records.filter(record => currentRecord(run, record) && sends(record, channels)
  && (record.state === 'pending' || record.state === 'stopped' && record.outcome.endsWith('wait ended'))
  && !run.records.some(later => later.step > record.step && later.member === record.member && later.rule?.id === record.rule!.id));
const way = (record: Pick<OnCallRecord, 'member' | 'contact'>) => record.member + ':' + pageChannel(record.contact);

/** Alerts whose escalation has reached nobody so far, each with the people and channels a page still waits for. */
export type Unheard = Map<string, Set<string>>;
export async function unheard(db: D1Database, state: State, ids: Set<string>, channels: EnabledChannels): Promise<Unheard> {
  const alerts = state.alerts.filter(({id, onCall: run}) => ids.has(id) && run?.state === 'running' && lateRules(run, channels).length);
  return new Map((await untold(db, state, alerts)).map(({alert, pages}) => {
    const waits = pages.filter(page => page.status === 'retry').map(page => alert.onCall!.records.find(record => record.id === page.record));
    return [alert.id, new Set(waits.flatMap(record => record ? [way(record)] : []))];
  }));
}

/** Moves the end of the last step. A direct escalation that repeats is written out first, so that no earlier turn moves. */
function lastStepUntil(run: OnCallRun, until: number): boolean {
  const {policy} = run, wait = until - boundary(run.startedAt, policy, run.step - 1);
  if (policy.secondStep === 'direct') {
    const waits = Array(1 + policy.repeatCount).fill(policy.waits).flat() as number[], minutes = Math.ceil(wait / minute);
    if (waits.length > 20 || minutes > 1440) return false;
    waits[run.step - 1] = minutes;
    run.policy = {...policy, waits, repeatCount: 0};
  } else {
    const seconds = Math.ceil(wait / 1000);
    if (seconds > 86_400) return false;
    policy[run.step === 1 ? 'primaryWaitSeconds' : run.step === 2 ? 'backupWaitSeconds' : 'thirdWaitSeconds'] = seconds;
  }
  run.secondStepAt = iso(boundary(run.startedAt, run.policy, 1));
  run.endsAt = iso(boundary(run.startedAt, run.policy, policy.secondStep === 'direct' ? run.step : Math.max(run.step, 2)));
  return true;
}

/** An escalation that has reached nobody does not end while somebody it asked has a rule still to come: its last step
 * waits for the first of them. `pagedNow`: pages of this pass, whose outcome the next one knows. */
export function waitForLateRule(alert: Alert, run: OnCallRun, waiting: Set<string>, channels: EnabledChannels, pagedNow: boolean, now: number): boolean {
  if (run.step !== totalSteps(run.policy)) return false;
  const from = boundary(run.startedAt, run.policy, run.step - 1);
  const [next] = lateRules(run, channels).filter(record => !waiting.has(way(record)))
    .map(record => ({record, at: record.step === run.step ? Date.parse(record.dueAt) : from + record.rule!.delayMinutes * minute})).sort((a, b) => a.at - b.at);
  if (!next || !lastStepUntil(run, pagedNow ? now + minute : Math.max(now, next.at) + minute)) return false;
  // A step that is over records nothing more, so the rule of an earlier step counts from the start of this one.
  if (!pagedNow && next.record.step !== run.step) {
    const {record} = next;
    run.records.push({...record, id: `${stepBase(alert, run, run.step)}late:${record.step}:${record.member}:${record.rule!.id}`, step: run.step, dueAt: iso(next.at), state: 'pending', outcome: 'Awaiting due time'});
    record.outcome = 'Asked again in the last step';
  }
  return true;
}
