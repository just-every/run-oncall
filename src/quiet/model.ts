import { fail, type Alert, type Event, type Member, type State } from '../family/response-operations/domain.ts';
import type { Urgency } from '../urgency/types.ts';
import { quietUrgency } from '../urgency/model.ts';
import { isPageAlert } from '../manual-pages/page-alert.ts';
import { markQuietEdge } from '../family/response-operations/on-call-notifications/model.ts';

/** One noisy alert, held or lowered for a stated time. It covers the same source, service, environment and key in every
 * generation, up to the severity, urgency and priority the alert had when it was set. Anything worse ends it. */
export type Quiet = {
  id: string; at: string; by: string; mode: 'hold' | 'low'; until: string; reason: string;
  severity: Event['severity']; urgency: Urgency; priority: NonNullable<Alert['priority']> | null;
  ended: { at: string; by: string; reason: string } | null;
};
export const maximumQuietDays = 7;
const ranks = { info: 0, warning: 1, critical: 2 };
export const sameProblem = (a: Alert, b: Alert) => a.source === b.source && a.service === b.service && a.environment === b.environment && a.key === b.key;
export const quietEnd = (quiet: Quiet) => quiet.ended?.at ?? quiet.until;
const live = (quiet: Quiet, at: number) => !quiet.ended && Date.parse(quiet.until) > at;

export const problemQuiets = (state: Pick<State, 'alerts'>, alert: Alert) => state.alerts.filter(row => row.quiet && sameProblem(row, alert)).flatMap(row => row.quiet!);
export const liveQuiet = (state: Pick<State, 'alerts'>, alert: Alert, at: number) => problemQuiets(state, alert).find(quiet => live(quiet, at));
/** Only the newest open generation starts paging again, so one noisy problem never pages once per generation. */
const newestOpen = (state: State, alert: Alert) => state.alerts.findLast(row => row.state === 'active' && sameProblem(row, alert));

export const quietText = (alert: Alert, quiet: Quiet) =>
  `Alert ${alert.id} (${alert.key}) ${quiet.mode === 'hold' ? 'pages held' : 'lowered to low urgency'} until ${quiet.until}: ${quiet.reason}`;

/** What one alert has shown so far: anything above this is a worse alert and still pages. */
function ceiling(state: State, alert: Alert) {
  const seen = state.events.filter(event => event.intent === 'trigger' && alert.events.includes(event.id));
  if (!seen.length || !alert.service) fail('Only an alert a source raised for one service can be quietened', 409);
  const severity = seen.map(event => event.decision.transformation?.severity ?? event.severity).reduce((a, b) => ranks[b] > ranks[a] ? b : a);
  return { severity, urgency: alert.urgency ?? 'high' as Urgency, priority: alert.priority ?? null };
}

export function planQuiet(state: State, alert: Alert, input: { mode: unknown; until: unknown; reason: unknown }, now: number): Quiet {
  if (isPageAlert(alert)) fail('Somebody asked for this page. Acknowledge its incident instead of quietening it', 409);
  if (state.intakeReceipts?.some(row => row.alert === alert.id && row.incomplete)) fail('An unreadable event may hide a real alert, so it cannot be quietened', 409);
  if (alert.coordination?.state === 'acknowledged' && alert.state === 'active' && input.mode === 'low') fail('Somebody has acknowledged this alert; it is not paging', 409);
  const limits = ceiling(state, alert), until = typeof input.until === 'string' ? Date.parse(input.until) : NaN;
  if (!Number.isFinite(until) || until <= now) fail('"until" must be a time in the future, in ISO 8601 with a timezone');
  if (until > now + maximumQuietDays * 86_400_000) fail(`"until" may be at most ${maximumQuietDays} days ahead; a person can change the service’s rules for longer`);
  if (input.mode === 'low' && limits.urgency === 'low') fail('This alert is already low urgency. Use mode hold to hold its pages', 409);
  if ((alert.quiet?.length ?? 0) >= 100) fail('Quiet history capacity reached for this alert', 429);
  return { id: crypto.randomUUID(), at: new Date(now).toISOString(), by: '', mode: input.mode === 'low' ? 'low' : 'hold',
    until: new Date(until).toISOString(), reason: String(input.reason).trim(), ...limits, ended: null };
}

export function setQuiet(state: State, actor: Member, alert: Alert, input: { mode: unknown; until: unknown; reason: unknown }, now: number) {
  const previous = liveQuiet(state, alert, now), at = new Date(now).toISOString();
  if (previous) endQuiet(state, alert, previous, { at, by: actor.id, reason: 'Replaced by a new decision' }, false);
  const quiet = { ...planQuiet(state, alert, input, now), by: actor.id };
  (alert.quiet ??= []).push(quiet);
  state.audit.push({ id: quiet.id, at, actor: actor.id, kind: 'alert-quiet', text: quietText(alert, quiet) });
  for (const row of state.alerts) if (row.state === 'active' && sameProblem(row, alert)) {
    if (quiet.mode === 'low') quietUrgency(state, row, quiet, 'low', at);
    markQuietEdge(state, row, quiet, 'start');
  }
  return quiet;
}

/** Ending restores the urgency the source asked for and, while the alert is still open and unanswered, its paging. */
export function endQuiet(state: State, alert: Alert, quiet: Quiet, ended: NonNullable<Quiet['ended']>, resume = true) {
  quiet.ended = ended;
  state.audit.push({ id: crypto.randomUUID(), at: ended.at, actor: ended.by, kind: 'alert-quiet-end', text: `Quiet ${quiet.id} on ${alert.key} ended early: ${ended.reason}` });
  liftQuiet(state, alert, quiet, ended.at, resume);
}
function liftQuiet(state: State, alert: Alert, quiet: Quiet, at: string, resume: boolean) {
  const newest = newestOpen(state, alert), end = Date.parse(quietEnd(quiet));
  // A generation that opened at or after the end pages by itself.
  const held = (row: Alert) => state.events.some(event => event.id === row.events[0] && Date.parse(event.acceptedAt) < end);
  for (const row of state.alerts) if (row.state === 'active' && sameProblem(row, alert)) {
    quietUrgency(state, row, quiet, 'high', at);
    if (resume && row === newest && held(row)) markQuietEdge(state, row, quiet, 'end');
  }
}
/** The minute sweep: quiets that reached their time. The due index names the alerts, so an older alert is never picked up later. */
export function lapseQuiets(state: State, due: Set<string>, now: number) {
  for (const alert of state.alerts) if (due.has(alert.id) && alert.state === 'active' && !liveQuiet(state, alert, now)) {
    const last = problemQuiets(state, alert).sort((a, b) => Date.parse(quietEnd(a)) - Date.parse(quietEnd(b))).at(-1);
    if (last && !last.ended && !(alert.onCall?.after?.quiet === last.id && alert.onCall.after.edge === 'end')) liftQuiet(state, alert, last, new Date(now).toISOString(), true);
  }
}
/** Alerts whose paging depends on a live quiet, with the time it ends. */
export function quietDue(state: State, now: number) {
  if (!state.alerts.some(alert => alert.quiet)) return [];
  return state.alerts.flatMap(alert => {
    const quiet = alert.state === 'active' ? liveQuiet(state, alert, now) : undefined;
    return quiet && newestOpen(state, alert) === alert ? [{ alert: alert.id, at: quiet.until }] : [];
  });
}

/** Called for each accepted trigger, before urgency and paging are decided. */
export function admitUnderQuiet(state: State, alert: Alert, event: Event) {
  if (event.intent !== 'trigger' || alert.state !== 'active') return;
  const quiet = liveQuiet(state, alert, Date.parse(event.acceptedAt));
  if (!quiet) return;
  const severity = event.decision.transformation?.severity ?? event.severity, priority = event.decision.transformation?.priority ?? event.priority;
  const worse = ranks[severity] > ranks[quiet.severity] ? `severity ${severity} is above ${quiet.severity}`
    : event.urgency?.urgency === 'high' && quiet.urgency === 'low' ? 'urgency is now high'
    : priority && (quiet.priority === null ? priority === 'P1' : priority < quiet.priority) ? `priority ${priority} is above ${quiet.priority ?? 'unset'}` : null;
  if (worse) endQuiet(state, alert, quiet, { at: event.acceptedAt, by: `source:${event.source}`, reason: `A worse alert arrived: ${worse}` });
}
/** Unreadable intake and an email rule that raises a low alert are worse whatever the quiet allowed. */
export function overrideQuiet(state: State, alert: Alert, at: string, by: string, reason: string) {
  const quiet = liveQuiet(state, alert, Date.parse(at));
  if (quiet) endQuiet(state, alert, quiet, { at, by, reason });
}

/** Who asked, until when, why, and what was still recorded meanwhile. */
export function quietView(state: State, alert: Alert, quiet: Quiet, now: number) {
  const from = Date.parse(quiet.at), to = Math.min(now, Date.parse(quietEnd(quiet))), agent = state.audit.find(row => row.id === quiet.id)?.metadata?.agent;
  const rows = state.alerts.filter(row => sameProblem(row, alert)), ids = new Set(rows.flatMap(row => row.events));
  const triggers = state.events.filter(event => ids.has(event.id) && event.intent === 'trigger' && Date.parse(event.acceptedAt) >= from && Date.parse(event.acceptedAt) < to);
  const opened = rows.filter(row => triggers.some(event => event.id === row.events[0]));
  return { id: quiet.id, state: live(quiet, now) ? 'active' : 'ended', mode: quiet.mode, setAt: quiet.at, until: quiet.until, reason: quiet.reason,
    by: { id: quiet.by, name: agent?.agent.name ?? state.members.find(row => row.id === quiet.by)?.name ?? quiet.by, ...(agent ? { for: agent.for.name } : {}) },
    pagesAbove: { severity: quiet.severity, urgency: quiet.urgency, priority: quiet.priority },
    counted: { alerts: opened.length, events: triggers.length },
    ended: quiet.ended ?? (live(quiet, now) ? null : { at: quiet.until, by: 'time', reason: 'Reached its end time' }) };
}

export function validateQuiet(state: State, alert: Alert) {
  if (alert.quiet === undefined) return;
  const exact = (value: any, keys: string[]) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join();
  const date = (value: any) => typeof value === 'string' && Number.isFinite(Date.parse(value));
  if (!Array.isArray(alert.quiet) || !alert.quiet.length || alert.quiet.length > 100 || alert.service === null) fail('Invalid alert quiet history');
  for (const quiet of alert.quiet) {
    if (!exact(quiet, ['id', 'at', 'by', 'mode', 'until', 'reason', 'severity', 'urgency', 'priority', 'ended']) || !['hold', 'low'].includes(quiet.mode) ||
      !date(quiet.at) || !date(quiet.until) || Date.parse(quiet.until) <= Date.parse(quiet.at) || Date.parse(quiet.until) > Date.parse(quiet.at) + maximumQuietDays * 86_400_000 ||
      typeof quiet.reason !== 'string' || !quiet.reason.trim() || quiet.reason.length > 500 || !Object.hasOwn(ranks, quiet.severity) || !['high', 'low'].includes(quiet.urgency) ||
      quiet.priority !== null && !/^P[1-5]$/.test(quiet.priority) ||
      quiet.ended !== null && (!exact(quiet.ended, ['at', 'by', 'reason']) || !date(quiet.ended.at) || typeof quiet.ended.by !== 'string' || typeof quiet.ended.reason !== 'string' || quiet.ended.reason.length > 600)) fail('Invalid alert quiet');
    if (!state.audit.some(row => row.id === quiet.id && row.kind === 'alert-quiet' && row.actor === quiet.by && row.at === quiet.at)) fail('Missing alert quiet attribution');
  }
}
