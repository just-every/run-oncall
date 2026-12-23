import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import {answeredWith, joinedId, leftAnswer, outageOf, outages, type Outage} from '../../../orchestration/outage';
import {refusedTexts} from '../../../paging/text-relay';
import {directPolicies} from '../../../schedule-coordination/direct';
import type {EscalationPolicy} from '../escalation';
import type {Schedule} from '../schedules';
import type {Alert, State} from '../domain';
import {pageAgain} from './again';
import {boundary} from './direct';
import {activeOwner} from './eligibility';
import {earlierCopy} from './email';
import {updates} from './epoch';
import {telling, tellOnCall, type EnabledChannels, type OnCallRun} from './model';
import {memberNotificationRules} from './rules';
import {margin, told} from './together';

const minute = 60_000;
/** An answer is looked at once, in the minutes after it was given. What was answered long ago stays answered. */
const justAnswered = 10 * minute;

type Row = {id: string; alert: string; member: string | null; status: string; detail: string | null; at: number};
/** Who answered an outage and when. `named`: they acknowledged an incident that already listed this alert. */
type Given = {member: string; at: number; named: boolean};
/** One alert whose outage somebody answered, and what was sent for the outage. */
type Look = Given & {alert: Alert; run: OnCallRun; outage: Outage; rows: Row[]};

/** The answer of an alert that has none of its own. An alert that somebody reassigned or acknowledged since is theirs. */
function sharedAnswer(state: State, alert: Alert): Given | null {
  const {coordination} = alert, entry = answeredWith(alert) && coordination!.history.findLast(entry => entry.kind === 'bulk-acknowledge');
  if (entry) return coordination!.assignee ? {member: coordination!.assignee, at: Date.parse(entry.at), named: false} : null;
  const incident = state.incidents.find(row => !row.mergedInto && row.alerts.includes(alert.id)), member = incident?.assignee ?? incident?.commander;
  if (!incident || incident.state === 'declared' || incident.state === 'resolved' || !member) return null;
  const at = incident.timeline.findLast(row => row.lifecycle?.to === 'acknowledged')?.at, joined = incident.timeline.find(row => row.id === joinedId(alert));
  return at ? {member, at: Date.parse(at), named: !joined || joined.at <= at} : null;
}

/** Alerts that the answer of their outage covers and whose person may not know of them, with the page log of the outage. */
export async function answersToCheck(db: D1Database, state: State, ids: Set<string>, now: number): Promise<Look[]> {
  const open = state.alerts.flatMap(alert => {
    const run = ids.has(alert.id) && alert.state === 'active' ? alert.onCall : undefined, answer = run && sharedAnswer(state, alert);
    if (!run || !answer) return [];
    // Told by the version before this one, which counted every update as told.
    if (telling(run) ? run.state !== 'running' || run.assignee !== answer.member || !updates(run).length : now - answer.at > justAnswered) return [];
    return [{alert, run, ...answer}];
  });
  if (!open.length) return [];
  const all = outages(state), rows = (await db.prepare(`SELECT id,alert,member,status,detail,next_attempt AS at FROM oc_page_deliveries
    WHERE alert IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...new Set(open.flatMap(({alert}) => outageOf(all, alert)?.map(down => down.alert.id) ?? []))])).all<Row>()).results;
  return open.flatMap(look => {
    const outage = outageOf(all, look.alert);
    return outage ? [{...look, outage, rows: rows.filter(row => outage.some(down => down.alert.id === row.alert))}] : [];
  });
}

/** Whether a message that was sent named this alert: its own, or one for the outage written after it opened. */
function heardOf({alert, outage, rows}: Look, member?: string) {
  const opened = outage.find(down => down.alert.id === alert.id)!.opened;
  return rows.some(row => (!member || row.member === member) && (row.alert === alert.id ? row.status === 'sent' || told.includes(row.detail) || row.detail === earlierCopy
    : row.status === 'sent' && row.at >= opened + margin));
}
/** What became of the update: told, still under way, or failed. One that only waits for the mail service has failed when
 * the first person of an escalation would have had their whole wait: `tellOnCall` ends the run then. */
function outcome({run, rows, alert}: Look, now: number): 'pending' | 'waiting' | 'failed' {
  const sent = updates(run);
  if (sent.some(record => record.state === 'pending')) return 'pending';
  const own = rows.filter(row => row.alert === alert.id && sent.some(record => row.id === 'email:' + record.id));
  return own.some(row => row.status === 'sending') || own.some(row => row.status === 'retry') && now < Date.parse(run.endsAt) ? 'waiting' : 'failed';
}
/** Moves the end of a run that only tells: to now when nothing is left to do, or further while its mail is on its way. */
function endAt(run: OnCallRun, at: number) {
  const from = Date.parse(run.startedAt), last = Math.max(...updates(run).map(record => Date.parse(record.dueAt))) - from;
  if (run.policy.secondStep === 'direct') return;
  run.policy.primaryWaitSeconds = Math.min(86_460, Math.max(Math.floor((at - from) / 1000), last / 1000 + 1));
  run.secondStepAt = run.endsAt = new Date(boundary(run.startedAt, run.policy, 1)).toISOString();
}

/** An answer counts for an alert only when somebody was told of it. The person who answered is told by mail when no
 * message named the alert to them. When that mail cannot go, the alert pages again, unless somebody else was told and the
 * person who answered has no other way, or they acknowledged an incident that listed the alert: that they have seen.
 * Returns the alerts to look at again in the next sweep. */
export async function checkAnswers(db: D1Database, env: Bindings, state: State, looks: Look[], archive: {policies: EscalationPolicy[]; schedules: Schedule[]}, now: number, channels: EnabledChannels): Promise<string[]> {
  if (!looks.length) return [];
  const owner = channels.text ? await db.prepare(activeOwner).bind(ownerAddress(env) ?? '').first<string>('member_id') : null, soon: string[] = [];
  for (const look of looks) {
    const {alert, run, member, named, rows} = look;
    // An earlier alert of the same outage may have changed this one in this pass.
    if (alert.onCall !== run || leftAnswer(alert)) continue;
    if (heardOf(look, member)) {
      if (telling(run) && !updates(run).some(record => record.state === 'pending')) endAt(run, now);
      continue;
    }
    if (telling(run)) {
      const came = outcome(look, now);
      if (came === 'waiting' && now >= Date.parse(run.endsAt)) endAt(run, now + minute);
      if (came !== 'failed') continue;
    } else if (rows.some(row => row.alert === alert.id && row.member === member && row.status === 'sending')) {
      soon.push(alert.id);
      continue;
    } else if (tellOnCall(state, alert, member, now)) continue;
    const {contacts, rules} = memberNotificationRules(state, member);
    const text = !named && member === owner && rules.some(rule => rule.urgency === run.urgency && contacts.find(contact => contact.id === rule.contact)?.type === 'sms')
      && !directPolicies(state).some(row => row.active && row.data.services.includes(alert.service!) && row.data.texting === false)
      && !rows.some(row => row.alert === alert.id && row.member === member && row.id.startsWith('sms:') && refusedTexts.some(words => row.detail?.startsWith(words)));
    if (text || !named && !heardOf(look)) pageAgain(state, alert, member, text, archive.policies, archive.schedules, now, channels);
    else if (telling(run)) endAt(run, now);
  }
  return soon;
}
