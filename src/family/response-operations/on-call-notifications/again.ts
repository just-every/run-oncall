import {releaseUntold} from '../../../orchestration/outage.ts';
import {directPolicies} from '../../../schedule-coordination/direct.ts';
import {servicePolicy, type EscalationPolicy} from '../escalation.ts';
import {openingEvent} from '../imported-window.ts';
import {coverage, type Schedule} from '../schedules.ts';
import type {Alert, State} from '../domain.ts';
import {boundary, type RotaTiming} from './direct.ts';
import {currentRecord} from './epoch.ts';
import {chooseEscalation, firstPages, oncePerAddress, openRun, pageChannel, rulePolicy, stepRecords, type EnabledChannels, type Escalation, type OnCallRecord, type OnCallRun} from './model.ts';

const day = 86_400;
type Rota = Extract<Escalation, {policy: RotaTiming}>;

/** Whom an escalation asks first when it starts with the text of the person who answered: them, then the primary. */
function textedFirst(state: State, {policy, target}: Rota, member: string, schedules: Schedule[], now: number): Rota {
  if (target === member || policy.revision === 0) return {policy, target: member};
  const schedule = schedules.find(row => row.id === policy.scheduleId);
  const third = policy.thirdStep ?? (policy.secondStep === 'backup' && schedule ? coverage(schedule, state.members, now).backup : null);
  return {target: member, policy: {...policy, secondStep: 'primary', ...(third ? {thirdStep: third} : {})}};
}

/** Pages an alert again whose outage was answered, because the person who answered could not be told of it. They get the
 * page by text when they have one that works. Otherwise the escalation goes on to the next person at once. The run still
 * starts when the alert opened, so its first wait grows by the time that has passed: everybody gets their whole wait. */
export function pageAgain(state: State, alert: Alert, member: string, text: boolean, policies: EscalationPolicy[], schedules: Schedule[], now: number, channels: EnabledChannels) {
  const prior = alert.onCall!, first = openingEvent(state, alert);
  if (!first || !releaseUntold(state, alert, member, new Date(now).toISOString())) return;
  const from = Date.parse(prior.startedAt), {urgency, raise, after} = prior, kept = firstPages(prior);
  const last = Math.max(0, ...kept.filter(record => currentRecord(prior, record)).map(record => Date.parse(record.dueAt) - from)) / 1000;
  const passed = Math.max(Math.floor((now - from) / 1000), last + 1);
  const direct = directPolicies(state).some(row => row.active && row.data.services.includes(alert.service!));
  // Whom the first escalation picked from the rota may be off call by now.
  if (servicePolicy(policies, alert.service!) || direct) alert.owner = first.decision.owner;
  const texts = {email: false, text: true}, own = text ? rulePolicy(state, alert.service!, member, urgency, texts) : undefined;
  const chosen = chooseEscalation(state, alert, policies, schedules, now, urgency, channels, first);
  const origin = {...(raise ? {raise} : {}), ...(after ? {after} : {})};
  // Each address gets one page for the rules whose time has passed. Later rules keep their time.
  const once = (records: OnCallRecord[]) => {
    const due = records.filter(record => record.contact && record.state === 'pending' && Date.parse(record.dueAt) <= now), one = oncePerAddress(due);
    return records.filter(record => !due.includes(record) || one.includes(record));
  };
  const open = (escalation: Escalation, pages: (run: OnCallRun) => OnCallRecord[]) => {
    const run = openRun(state, alert, escalation, schedules, from, now, urgency, channels, origin);
    run.records = [...kept, ...once(pages(run))];
    alert.coordination!.assignee = run.assignee;
  };
  const texted = (run: OnCallRun) => stepRecords(state, run, 1, member, from, now).filter(record => pageChannel(record.contact) === 'text');
  if (chosen?.direct) {
    const {direct} = chosen, [level, ...rest] = direct.data.levels, reads = own && direct.data.texting !== false;
    const skip = !reads && level.targets.every(target => target.member === member);
    const delayMinutes = Math.min(day / 60, skip ? Math.max(last / 60 + 1, Math.floor(passed / 60)) : Math.ceil(passed / 60) + level.delayMinutes);
    // The saved levels keep their waits and their turns. Only this run waits longer at its first.
    open(chosen, run => {
      run.policy = {...run.policy, waits: [delayMinutes, ...rest.map(level => level.delayMinutes)], repeatCount: direct.data.repeatCount} as OnCallRun['policy'];
      run.secondStepAt = run.endsAt = new Date(boundary(run.startedAt, run.policy, 1)).toISOString();
      return [...run.records, ...(reads && !level.targets.some(target => target.member === member) ? texted(run) : [])];
    });
    return;
  }
  const ends = {service: alert.service!, scheduleId: '', revision: 0, secondStep: 'none', primaryWaitSeconds: 1, backupWaitSeconds: 1, retrySeconds: 1, maxAttempts: 1} as const;
  const {policy, target} = own ? textedFirst(state, chosen && chosen.policy.revision !== 0 ? chosen : {policy: own, target: member}, member, schedules, now)
    : chosen ?? {policy: ends, target: null};
  // Nobody but the person who could not be told: the step they were asked in is over, or nobody is left to ask.
  const next = !own && (target === member || !chosen), saved = next ? 0 : policy.primaryWaitSeconds;
  const waiting = {...policy, primaryWaitSeconds: Math.min(policy.revision === 0 ? day + 60 : day, passed + saved)};
  open({policy: waiting, target}, run => own ? texted(run) : next ? [] : run.records.filter(record => currentRecord(run, record)));
}
