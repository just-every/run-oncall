import {coverage, type Schedule} from '../schedules.ts';
import {servicePolicy, type EscalationPolicy} from '../escalation.ts';
import {openingEvent} from '../imported-window.ts';
import type {Alert, State} from '../domain.ts';
import {boundary} from './direct.ts';
import {currentRecord, handoverId} from './epoch.ts';
import {pageChannel, stepRecords, stopReason, type DuePage, type EnabledChannels, type OnCallRecord, type OnCallRun} from './model.ts';
import {unsentOutcome} from './unsent.ts';

const since = 'First on call since the handover';

/** Somebody reassigned the alert or its incident. The rota's own choice is no reassignment. */
const given = (state: State, alert: Alert) => !!alert.coordination?.assignee && alert.coordination.history.some(entry => entry.kind === 'bulk-reassign')
  || state.incidents.some(incident => incident.alerts.includes(alert.id) && !!incident.assignee && incident.timeline.some(entry => entry.kind === 'reassign'));

/** The rota an unanswered alert still follows. An alert that a rule or a person gave to somebody by name stays theirs,
 * and a rota that no longer pages this service asks nobody. */
function followed(state: State, alert: Alert, run: OnCallRun, policies: EscalationPolicy[], schedules: Schedule[]) {
  const {scheduleId, secondStep} = run.policy;
  if (!scheduleId || run.state === 'stopped' || alert.state !== 'active' || alert.suppressed || stopReason(state, alert) || given(state, alert)) return;
  const decision = openingEvent(state, alert)?.decision;
  if (decision?.policy && decision.owner && !(secondStep === 'primary' && run.step >= 2)) return;
  if (servicePolicy(policies, alert.service!)?.scheduleId !== scheduleId) return;
  return schedules.find(schedule => schedule.id === scheduleId);
}

/** One message to each address, at the time of the person's first rule for it. */
function records(state: State, alert: Alert, run: OnCallRun, member: string, now: number, channels: EnabledChannels): OnCallRecord[] {
  const from = boundary(run.startedAt, run.policy, run.step - 1), until = boundary(run.startedAt, run.policy, run.step);
  const rows = stepRecords(state, run, run.step, member, from, now), named = (rule: string) => handoverId(alert, run, member, rule);
  const own = rows.filter(row => row.rule && Date.parse(row.dueAt) < until).sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .filter((row, index, all) => all.findIndex(other => other.contact!.id === row.contact!.id) === index);
  if (!own.length) return [{...rows[0], id: named('no-rule'), contact: null, rule: null, dueAt: new Date(from).toISOString(), recordedAt: new Date(now).toISOString(), state: 'recorded',
    outcome: rows[0].rule ? `${since}; no notification rule within this step` : rows[0].outcome}];
  return own.map(row => {
    const id = named(row.rule!.id);
    return Date.parse(row.dueAt) > now ? {...row, id} : {...row, id, state: 'recorded', recordedAt: new Date(now).toISOString(), outcome: unsentOutcome(row.contact, channels) ?? since};
  });
}

/** Pages whoever became first on call while an alert waits for an answer, also after its escalation has ended. Each
 * person is asked once: nobody already on the run, or on a step still to come, is added. `wakes` says when to look again. */
export function handOver(state: State, due: Set<string>, policies: EscalationPolicy[], schedules: Schedule[], now: number, channels: EnabledChannels) {
  const pages: DuePage[] = [], wakes: {alert: string; at: string}[] = [];
  for (const alert of state.alerts) {
    const run = due.has(alert.id) ? alert.onCall : undefined, schedule = run && followed(state, alert, run, policies, schedules);
    if (!run || !schedule) continue;
    const {primary, windows} = coverage(schedule, state.members, now);
    if (windows[0].end) wakes.push({alert: alert.id, at: windows[0].end});
    if (run.policy.secondStep === 'direct') continue;
    const {secondStep, thirdStep} = run.policy, own = run.records.filter(record => currentRecord(run, record));
    if (primary === null || own.some(record => record.member === primary) || run.step < 3 && thirdStep === primary) continue;
    if (run.step === 1 && (secondStep === 'backup' || secondStep === 'primary') && coverage(schedule, state.members, Date.parse(run.secondStepAt))[secondStep] === primary) continue;
    const added = records(state, alert, run, primary, now, channels);
    if (own.length + added.length > 200) continue;
    run.records.push(...added);
    pages.push(...added.filter(record => record.state === 'recorded' && pageChannel(record.contact)).map(record => ({alert, run, record})));
  }
  return {pages, wakes};
}
