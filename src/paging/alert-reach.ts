import type {Bindings} from '../auth.server';
import {admit, type State} from '../family/response-operations/domain';
import {directPolicies} from '../schedule-coordination/direct';
import {servicePolicy} from '../family/response-operations/escalation';
import {advanceOnCall, endStepWait, pageChannel, startOnCall, unmatchedRotaPrimary, type OnCallRecord} from '../family/response-operations/on-call-notifications/model';
import {currentDirect, totalSteps} from '../family/response-operations/on-call-notifications/direct';
import {reach} from '../family/response-operations/on-call-notifications/reach';
import {coverage, scheduleServices} from '../family/response-operations/schedules';
import type {PagingSnapshot} from '../paging-store';
import {finishResponseAdmission} from '../response-policy/model';
import {pagingInputs} from './channels';

type Person = {step: number; role: 'primary' | 'backup' | 'responder' | 'assigned'; member: string | null; name: string | null;
  channel: 'email' | 'sms' | null; afterSeconds: number; paged: boolean; reason?: string};
type Outcome = 'pages' | 'held_by_rule' | 'nobody_assigned' | 'not_sendable';
const severities = ['critical', 'warning', 'info'] as const;

/** A step that tells nobody lasts a second here; the next person hears on the next full minute. */
const wait = (seconds: number) => seconds < 60 ? seconds > 5 ? `after ${seconds} seconds` : 'at once' : `after ${Math.round(seconds / 6) / 10} min`;
const label = (person: Person) => person.member ? `${person.name} (${person.role})` : `Step ${person.step}`;
function sentence(outcome: Outcome, severity: string, urgency: string, people: Person[], held: string) {
  const start = `A new ${severity} alert is ${urgency} urgency`;
  if (!people.length && outcome === 'nobody_assigned') return `${start} and pages nobody: no escalation covers this service and its rotas do not give one primary on call now.`;
  if (outcome === 'held_by_rule') return `${start} and pages nobody: a coordination rule is holding notifications. ${held}`;
  const paged = people.filter(person => person.paged).map(person => `${label(person)} by ${person.channel === 'sms' ? 'text' : 'email'} ${wait(person.afterSeconds)}`);
  const missed = [...new Set(people.filter(person => !person.paged).map(person => `${label(person)}${person.channel ? person.channel === 'sms' ? ' by text' : ' by email' : ''}: ${person.reason}`))];
  return `${start} and pages ${paged.length ? paged.join(', then ') + ', until someone acknowledges' : 'nobody'}.${missed.length ? ` Not paged: ${missed.join('; ')}.` : ''}`;
}

/** Admit one alert to a private copy and run the pager's own clock over it. Nothing is saved or sent. */
async function simulate(env: Bindings, snapshot: PagingSnapshot, serviceId: string, severity: typeof severities[number], now: number, ask: boolean) {
  const {policies, schedules} = snapshot.archive, channels = pagingInputs(env);
  const state: State = structuredClone({...snapshot.workspace, events: [], alerts: [], incidents: [], audit: [], triage: [], intakeReceipts: []});
  const service = state.services.find(row => row.id === serviceId)!, at = new Date(now).toISOString();
  const {event, alert: id} = admit(state, {source: 'reach-check', eventId: 'reach-check', key: 'reach-check', generation: 'reach-check', intent: 'trigger',
    service: service.id, environment: service.environment, severity, title: 'Reach check', observedAt: at, evidence: ''}, at);
  const alert = state.alerts.find(row => row.id === id)!;
  finishResponseAdmission(state, alert, event, event.id);
  startOnCall(state, policies, schedules, now, channels);
  const urgency = alert.urgency ?? 'high', name = (member: string | null) => state.members.find(row => row.id === member)?.name ?? member;
  const answer = (outcome: Outcome, people: Person[]) =>
    ({severity, urgency, outcome, message: sentence(outcome, severity, urgency, people, event.decision.reason), people});
  if (alert.suppressed) return answer('held_by_rule', []);

  // A coordination rule can name somebody other than the primary on call.
  const first = event.decision.policy !== null && event.decision.owner ? 'assigned' as const : 'primary' as const;
  const run = alert.onCall;
  if (!run) {
    const member = alert.owner ?? unmatchedRotaPrimary(state, serviceId, schedules, now)?.primary ?? null;
    if (!member) return answer('nobody_assigned', []);
    const {reason} = await reach(env.DB, env, state, member, urgency, {ask});
    return answer('not_sendable', [{step: 1, role: first, member, name: name(member), channel: null, afterSeconds: 0, paged: false, reason}]);
  }

  const direct = run.policy.secondStep === 'direct', steps = run.policy.secondStep === 'direct' ? currentDirect(state, run.policy)!.data.levels.length : totalSteps(run.policy);
  const due = new Set<OnCallRecord>();
  const answers = new Map<string, ReturnType<typeof reach>>(), reached = (record: OnCallRecord) => {
    const way = record.member + ':' + record.rule?.id;
    if (!answers.has(way)) answers.set(way, reach(env.DB, env, state, record.member!, urgency, {ask, rule: record.rule?.id}));
    return answers.get(way)!;
  };
  const stepEnd = () => Date.parse(!direct && run.step === 1 ? run.secondStepAt : run.endsAt);
  const advance = (tick: number) => {for (const page of advanceOnCall(state, schedules, tick, channels)) due.add(page.record);};
  // The scheduled job runs inside a step and again at its end. Repeats of a direct escalation reach the same levels.
  let tick = now;
  while (run.state === 'running' && run.step <= steps) {
    const {step} = run, rules = run.records.filter(record => record.step === step && record.state === 'pending').map(record => Date.parse(record.dueAt));
    for (const at of [...new Set([tick, ...rules])].filter(at => at >= tick && at < stepEnd()).sort((a, b) => a - b)) {
      advance(at);
      // Pages that would all be refused tell nobody, so the step ends there, as it does when they are sent.
      const pages = [...due].filter(record => record.step === step);
      if (pages.length && (await Promise.all(pages.map(reached))).every(answer => !answer.ok)) endStepWait(state, {alert: alert.id, record: pages.at(-1)!.id}, at, channels);
    }
    tick = stepEnd();
    advance(tick - 1);
    advance(tick);
  }
  const people = await Promise.all(run.records.filter(record => record.step <= steps).map(async (record): Promise<Person> => {
    const role = direct || record.step === 3 ? 'responder' : record.step === 1 ? first : run.policy.secondStep === 'primary' ? 'primary' : 'backup';
    const channel = pageChannel(record.contact), {member} = record;
    const base = {step: record.step, role, member, name: name(member), channel: channel === 'text' ? 'sms' as const : channel,
      afterSeconds: Math.round((Date.parse(record.dueAt) - now) / 1000)} as const;
    if (member === null) return {...base, paged: false, reason: 'nobody is on call for this step'};
    const known = await reached(record);
    if (known.ok && record.state === 'stopped') return {...base, paged: false, reason: 'the rule’s delay is longer than this step'};
    return known.ok && due.has(record) ? {...base, paged: true} : {...base, paged: false, reason: known.ok ? record.outcome : known.reason};
  }));
  return answer(people.some(person => person.paged) ? 'pages' : people.every(person => person.member === null) ? 'nobody_assigned' : 'not_sendable', people);
}

/** Who a new alert on this service would reach now, and how. */
export async function alertReach(env: Bindings, snapshot: PagingSnapshot, service: string, now: number, {ask = true} = {}) {
  const {workspace: state, archive} = snapshot, person = (id: string | null) => id && {member: id, name: state.members.find(row => row.id === id)?.name ?? id};
  return {
    at: new Date(now).toISOString(),
    escalation: servicePolicy(archive.policies, service) ? 'rota' as const
      : directPolicies(state).some(row => row.active && row.data.services.includes(service)) ? 'direct' as const : 'none' as const,
    onCall: archive.schedules.filter(row => scheduleServices(row).includes(service)).map(schedule => {
      const {primary, backup} = coverage(schedule, state.members, now);
      return {schedule: schedule.id, name: schedule.name, primary: person(primary), backup: person(backup)};
    }),
    alerts: await Promise.all(severities.map(severity => simulate(env, snapshot, service, severity, now, ask))),
    basis: 'Worked out by the pager’s own code for a new alert at this time that only this service’s rules decide. An incident, a quiet time or a rule about that alert’s own text can change it. Nothing was saved or sent.',
  };
}
