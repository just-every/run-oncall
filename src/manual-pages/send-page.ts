import type {Bindings} from '../auth.server';
import {command, fail, type Alert, type Incident, type Member} from '../family/response-operations/domain';
import {startOnCall, pageChannel, unmatchedRotaPrimary, type OnCallRun} from '../family/response-operations/on-call-notifications/model';
import {currentDirect, boundary} from '../family/response-operations/on-call-notifications/direct';
import {reach, type Reach} from '../family/response-operations/on-call-notifications/reach';
import {memberNotificationRules} from '../family/response-operations/on-call-notifications/rules';
import {available} from '../schedule-coordination/direct';
import {coverage} from '../family/response-operations/schedules';
import {servicePolicy} from '../family/response-operations/escalation';
import {pagingInputs} from '../paging/channels';
import type {PagingSnapshot} from '../paging-store';
import {handoffOf, isUnknown, unknownOutcome, type Delivery as LoggedDelivery} from '../paging/deliveries';
import type {WriteGuard} from '../workspace-write';
import {openPage} from './page';

export type PageOutcome = 'paging' | 'already_paging' | 'already_paged' | 'held_by_rule' | 'nobody_on_call' | 'not_sendable';
export type PageRecipient = {
  step: number; role: 'primary' | 'backup' | 'responder'; member: string | null; name: string | null; at: string;
  status: 'planned' | 'queued' | 'sending' | 'accepted' | 'unknown' | 'retry' | 'failed' | 'skipped' | 'stopped' | 'not_sendable';
  channel?: 'email' | 'sms'; detail?: string;
};
export type PageResult = {
  id: string; revision: number; outcome: PageOutcome; message: string; urgency: 'high' | 'low' | null;
  alert: string | null; recipients: PageRecipient[];
};
type Delivery = Pick<LoggedDelivery, 'id' | 'alert' | 'status' | 'detail'>;
type Prepared = {result: PageResult; alert?: Alert; guard?: WriteGuard};

// A row that may have reached somebody. An unknown provider outcome counts:
// a second page must never be the way to find out.
const mayHaveSent = `(status IN ('sending','sent','retry') OR status='failed' AND ${unknownOutcome})`;
const handoff = (row: Delivery) => handoffOf(row.status, isUnknown(row.detail));
const reached = (row: Delivery) => ['sending', 'accepted', 'unknown', 'retry'].includes(handoff(row));
const shortUtc = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const temporary = 'Business email permission unavailable';

type Names = (id: string | null) => string;

/** Apply one requested page to `snapshot.workspace`. Without a guard in the answer nothing may be saved.
 * `named` is false for a caller whose grant cannot read responders; it sees their IDs only.
 * `probe` is false where only the people matter, so the mail relay is not asked about them. */
export async function preparePage(env: Bindings, snapshot: PagingSnapshot, actor: Member, id: unknown, at: number, {named = true, probe = true} = {}): Promise<Prepared> {
  const state = snapshot.workspace, incident = state.incidents.find(row => row.id === id);
  if (!incident) fail('Unknown incident', 404);
  const names: Names = id => (named ? state.members.find(member => member.id === id)?.name : id) ?? 'the person on call';
  const view = (alert: Alert, rows: Delivery[], outcome: PageOutcome) => describe(env, snapshot, incident, alert, rows, outcome, at, names, probe);
  const page = openPage(state, incident);
  if (incident.state === 'declared') {
    // A high-urgency alert that is already on its way to somebody is this page.
    const candidates = [...(page?.onCall ? [page] : []), ...state.alerts.filter(alert => alert !== page &&
      incident.alerts.includes(alert.id) && alert.onCall?.state === 'running' && alert.onCall.urgency === 'high')];
    for (const alert of candidates) {
      const rows = (await env.DB.prepare('SELECT id,alert,status,detail FROM oc_page_deliveries WHERE alert=?').bind(alert.id).all<Delivery>()).results;
      const running = alert.onCall!.state === 'running', result = await view(alert, rows, running ? 'already_paging' : 'already_paged');
      // One request sends once. Only when nobody was reached, and a message was refused or none can come, may it start again.
      if (rows.some(reached) || running && !rows.length && result.recipients.some(item => ['queued', 'planned'].includes(item.status))) return {result};
    }
  }

  const answer = (outcome: PageOutcome, message: string, extra: Partial<PageResult> = {}): Prepared =>
    ({result: {id: incident.id, revision, outcome, message, urgency: null, alert: null, recipients: [], ...extra}});
  const revision = incident.revision;
  command(state, actor, {type: 'page', incident: incident.id}, new Date(at).toISOString());
  const alert = openPage(state, incident)!;
  const urgency = alert.urgency ?? 'high';
  if (alert.suppressed) return answer('held_by_rule',
    `Nobody was paged: a coordination rule on this service is holding notifications. ${state.events.find(event => event.id === alert.events[0])!.decision.reason}`, {urgency});
  const channels = pagingInputs(env), {policies, schedules} = snapshot.archive;
  if (!channels.email && !channels.text) return answer('not_sendable', 'Nobody was paged: this installation has no mail or text sender configured.', {urgency});
  startOnCall(state, policies, schedules, at, channels);
  if (!alert.onCall) {
    const someone = alert.owner ?? unmatchedRotaPrimary(state, incident.service, schedules, at)?.primary;
    return someone
      ? answer('not_sendable', `Nobody was paged: ${names(someone)} is responsible, but has no ${urgency}-urgency notification rule that can send.`, {urgency})
      : answer('nobody_on_call', 'Nobody was paged: no one is on call for this service and it has no escalation policy.', {urgency});
  }
  const result = await view(alert, [], 'paging');
  if (result.outcome !== 'paging') return {result: {...result, revision, alert: null}};
  incident.timeline.findLast(entry => entry.kind === 'page')!.text += followedBy(result.recipients);
  return {result, alert, guard: {
    sql: `EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?) AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries WHERE alert=? AND ${mayHaveSent})`,
    values: [snapshot.revision, page?.id ?? ''],
  }};
}

type Slot = {step: number; role: PageRecipient['role']; member: string | null; at: number};
function plannedSteps(snapshot: PagingSnapshot, run: OnCallRun): Slot[] {
  const state = snapshot.workspace;
  if (run.policy.secondStep === 'direct') {
    const timing = run.policy, levels = currentDirect(state, timing)?.data.levels ?? [];
    // Later levels of a round-robin ring depend on its cursor, so only the level's people are named.
    return levels.flatMap((level, index) => index + 1 < run.step ? [] : (index + 1 === run.step
      ? run.records.filter(record => record.step === run.step).map(record => record.member) : level.targets.map(target => target.member))
      .map(member => ({step: index + 1, role: 'responder' as const, member, at: boundary(run.startedAt, timing, index)})));
  }
  const at = Date.parse(run.secondStepAt), {secondStep: role, thirdStep: named} = run.policy, slots: Slot[] = [];
  const schedule = snapshot.archive.schedules.find(row => row.id === run.policy.scheduleId);
  if (run.step === 1 && role !== 'none') slots.push({step: 2, role, member: (schedule && coverage(schedule, state.members, at)[role]) ?? null, at});
  if (run.step < 3 && named) slots.push({step: 3, role: 'responder', member: available(state, named) ? named : null, at: boundary(run.startedAt, run.policy, 2)});
  return slots;
}

async function describe(env: Bindings, snapshot: PagingSnapshot, incident: Incident, alert: Alert, rows: Delivery[], outcome: PageOutcome, now: number, names: Names, probe: boolean): Promise<PageResult> {
  const state = snapshot.workspace, run = alert.onCall!, channels = pagingInputs(env);
  const roleOf = (step: number) => run.policy.secondStep === 'direct' || step === 3 ? 'responder' as const : step === 1 ? 'primary' as const : run.policy.secondStep === 'primary' ? 'primary' as const : 'backup' as const;
  const recipients: PageRecipient[] = [];
  const reaches = new Map<string, Reach>();
  const canReach = async (id: string) => {
    if (!reaches.has(id)) reaches.set(id, await reach(env.DB, env, state, id, run.urgency));
    return reaches.get(id)!;
  };
  for (const record of run.records) {
    const channel = pageChannel(record.contact), row = rows.find(row => row.id.endsWith(':' + record.id));
    const base = {step: record.step, role: roleOf(record.step), member: record.member, name: record.member && names(record.member), at: record.dueAt};
    if (row) recipients.push({...base, channel: row.id.startsWith('email:') ? 'email' : 'sms', status: handoff(row), ...(row.detail ? {detail: row.detail} : {})});
    else if (!channel || !channels[channel]) {
      if (!recipients.some(item => item.step === record.step && item.member === record.member))
        recipients.push({...base, status: 'not_sendable', detail: record.member === null ? 'Nobody is on call for this step' : record.contact ? 'No sender for this contact' : record.outcome});
    } else recipients.push({...base, channel: channel === 'text' ? 'sms' : 'email', status: record.state === 'stopped' ? 'stopped' : 'queued', ...(record.state === 'stopped' ? {detail: record.outcome} : {})});
  }
  if (run.state === 'running') for (const slot of plannedSteps(snapshot, run)) {
    if (slot.step === run.step && run.records.some(record => record.step === slot.step)) continue;
    const base = {step: slot.step, role: slot.role, member: slot.member, name: slot.member && names(slot.member), at: new Date(slot.at).toISOString()};
    const rules = slot.member ? memberNotificationRules(state, slot.member) : null;
    const usable = rules?.rules.some(rule => {
      const channel = pageChannel(rules.contacts.find(contact => contact.id === rule.contact) ?? null);
      return rule.urgency === run.urgency && channel !== null && channels[channel];
    });
    recipients.push(usable ? {...base, status: 'planned'} : {...base, status: 'not_sendable', detail: slot.member ? `No ${run.urgency}-urgency notification rule for this person` : 'Nobody is on call for this step'});
  }
  let possible = false;
  for (const item of recipients) if (['queued', 'planned'].includes(item.status)) {
    if (!probe) {possible = true; continue;}
    const known = await canReach(item.member!);
    if (known.ok || known.reason === temporary) possible = true;
    else {item.status = 'not_sendable'; item.detail = known.reason;}
  }
  if (outcome === 'paging' && !possible) outcome = recipients.every(item => item.member === null) ? 'nobody_on_call' : 'not_sendable';
  return {id: incident.id, revision: incident.revision, outcome, message: sentence(outcome, recipients, run, now), urgency: run.urgency, alert: alert.id, recipients};
}

const follows = {primary: 'the person on call again', backup: 'the backup', responder: 'the next person'};
/** Who the request still pages after its first step, as the incident's timeline keeps it. */
function followedBy(recipients: PageRecipient[]) {
  const next = [...new Set(recipients.filter(item => item.status === 'planned').map(item => follows[item.role]))];
  return next.length ? ` If nobody acknowledges, Oncall pages ${next.join(', then ')}.` : ' Oncall pages nobody else for this request.';
}
const label = (item: PageRecipient) => `${item.name} (${item.role === 'responder' ? 'step ' + item.step : item.role + ' on call'})`;
const unique = (items: PageRecipient[]) => [...new Set(items.map(label))].join(', ');
function sentence(outcome: PageOutcome, recipients: PageRecipient[], run: OnCallRun, now: number) {
  const why = [...new Set(recipients.filter(item => item.status === 'not_sendable').map(item => item.member ? `${label(item)}: ${item.detail}` : `Step ${item.step}: ${item.detail}`))].join('. ');
  if (outcome === 'nobody_on_call') return 'Nobody was paged: no one is on call for this service.';
  if (outcome === 'not_sendable') return `Nobody was paged: no message can reach the people on call. ${why}.`;
  const sent = recipients.filter(item => item.status === 'accepted'), next = recipients.filter(item => ['queued', 'sending'].includes(item.status));
  const again = recipients.filter(item => item.status === 'retry');
  const soon = next.filter(item => Date.parse(item.at) <= now + 60_000), delayed = next.filter(item => !soon.includes(item));
  const later = recipients.filter(item => item.status === 'planned');
  const [first, ...then] = [...new Set(later.map(item => item.at))].sort().map(at => ({who: unique(later.filter(item => item.at === at)), at: shortUtc(Date.parse(at))}));
  return [
    outcome === 'already_paged' ? `This incident was already paged. ${run.outcome}.` : outcome === 'already_paging' ? 'This incident is already being paged.' : '',
    sent.length ? `The sender accepted the message for ${unique(sent)}. That does not show it arrived.` : '',
    soon.length ? `Paging ${unique(soon)}: the message leaves within about a minute.` : '',
    again.length ? `The message for ${unique(again)} did not go out, or may not have. Oncall tries it again while nobody has acknowledged.` : '',
    delayed.length ? `${unique(delayed)}: paged at ${shortUtc(Math.min(...delayed.map(item => Date.parse(item.at))))}, as their own rules ask.` : '',
    first ? `If nobody acknowledges, ${first.who} ${sent.length || next.length || again.length ? 'is' : 'is the first person'} paged at ${first.at}${then.map(row => `, then ${row.who} at ${row.at}`).join('')}.` : '',
    why ? `${why}.` : '',
  ].filter(Boolean).join(' ');
}
