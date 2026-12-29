import type { Alert, State } from '../family/response-operations/domain.ts';
import type { ResponseReport } from './report.ts';
import { alertAnswers } from '../family/response-operations/on-call-notifications/answer.ts';
import { acknowledgements, acknowledger, alertAcknowledger, memberName, type Acknowledger } from './acknowledger.ts';
import { problemQuiets, quietEnd, quietView } from '../quiet/model.ts';
import { isPageAlert } from '../manual-pages/page-alert.ts';

export type LoggedPage = { alert: string; member: string | null; step: number; channel: 'email' | 'sms'; attempts: number; handoff: string; at: number };
type Answer = Acknowledger & { at: string; seconds: number };

const answeredRun = ['Stopped: incident acknowledged', 'Stopped: alert acknowledged'];

/** The acknowledgment that answered this alert. A late one still counts; one that predates the alert
 * counts from when it stopped the alert's escalation, as when the alert joined an incident already in hand. */
function answer(state: State, alert: Alert, start: number): Answer | null {
  const entries = [
    ...state.incidents.filter(row => row.alerts.includes(alert.id) || row.id === alert.onCall?.incident)
      .flatMap(incident => acknowledgements(incident).map(entry => ({ entry, incident }))),
    ...alertAnswers(alert).map(entry => ({ entry, incident: undefined })),
  ].sort((a, b) => Date.parse(a.entry.at) - Date.parse(b.entry.at));
  const reply = ({ entry, incident }: typeof entries[number], at: string): Answer =>
    ({ at, seconds: (Date.parse(at) - start) / 1000, ...(incident ? acknowledger(state, entry, incident) : alertAcknowledger(state, entry)) });
  const later = entries.find(({ entry }) => Date.parse(entry.at) >= start), run = alert.onCall;
  const stopped = run?.endedAt && answeredRun.includes(run.outcome) ? run.endedAt : null;
  const held = stopped ? entries.findLast(({ entry }) => Date.parse(entry.at) <= Date.parse(stopped)) : undefined;
  if (stopped && held && (!later || Date.parse(stopped) <= Date.parse(later.entry.at))) return reply(held, stopped);
  return later ? reply(later, later.entry.at) : null;
}

const seenTitle = (alert: Alert, events: Map<string, State['events'][number]>) => alert.events.map(id => events.get(id)).findLast(event => event?.intent === 'trigger')?.title ?? alert.key;

/** Who was paged for each alert, when, and who answered. Pages come from the sender's log, never from a schedule. */
export function pageReport(state: State, { cohort, generatedAt, revision }: ResponseReport, log: LoggedPage[]) {
  const from = Date.parse(cohort.from), to = Date.parse(cohort.to);
  const name = (id: string | null) => memberName(state, id);
  const events = new Map(state.events.map(event => [event.id, event]));
  const pages = new Map<string, LoggedPage[]>();
  for (const page of log) pages.set(page.alert, [...pages.get(page.alert) ?? [], page]);
  const alerts = state.alerts.filter(alert => cohort.service === null || alert.service === cohort.service).flatMap(alert => {
    const seen = alert.events.map(id => events.get(id)).filter(event => event !== undefined);
    const first = seen.find(event => event.intent === 'trigger');
    if (!first) return [];
    const start = Date.parse(first.acceptedAt), sent = pages.get(alert.id) ?? [];
    if (!sent.length && (start < from || start >= to)) return [];
    const answered = answer(state, alert, start);
    // Only the first all-clear closes a generation. A requested page closes with its incident.
    const recoveredAt = alert.state === 'recovered' && !isPageAlert(alert) ? seen.find(event => event.intent === 'recover')?.acceptedAt ?? null : null;
    const incidents = state.incidents.filter(row => row.alerts.includes(alert.id));
    const closed = alert.coordination?.state === 'closed' || incidents.some(row => row.state === 'resolved');
    return [{
      alert: alert.id, service: alert.service, source: alert.source, key: alert.key, title: first.title, urgency: alert.urgency ?? null,
      quiet: problemQuiets(state, alert).find(quiet => Date.parse(quiet.at) <= start && start < Date.parse(quietEnd(quiet)))?.id ?? null,
      startedAt: first.acceptedAt, recoveredAt, incident: incidents.find(row => !row.mergedInto)?.id ?? null,
      outcome: answered ? 'answered' : recoveredAt ? 'recovered-unanswered' : closed ? 'closed-unanswered' : 'unanswered',
      answered,
      pages: sent.map(({ at, member, step, channel, handoff, attempts }) =>
        ({ at: new Date(at).toISOString(), member, name: name(member), step, channel, handoff, attempts })),
    }];
  }).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.alert.localeCompare(b.alert));

  const accepted = alerts.flatMap(alert => alert.pages.filter(page => page.handoff === 'accepted').map(page => ({ ...page, alert })));
  const ids = [...new Set([...alerts.flatMap(row => row.pages.map(page => page.member)), ...alerts.map(row => row.answered?.member ?? null)])].filter(id => id !== null);
  const people = ids.map(member => {
    const mine = accepted.filter(page => page.member === member), named = alerts.filter(row => row.answered?.member === member);
    return { member, name: name(member), pages: mine.length, alerts: new Set(mine.map(page => page.alert.alert)).size,
      answered: named.filter(row => row.answered?.by === 'person').length, answeredByAgent: named.filter(row => row.answered?.by === 'agent').length };
  }).sort((a, b) => b.pages - a.pages || a.member.localeCompare(b.member));
  const keys = new Map<string, typeof alerts>();
  for (const row of alerts) if (!isPageAlert(row)) {
    const key = JSON.stringify([row.source, row.service, row.key]);
    keys.set(key, [...keys.get(key) ?? [], row]);
  }
  const repeats = [...keys.values()].filter(rows => rows.length > 1).map(rows => ({
    source: rows[0].source, service: rows[0].service, key: rows[0].key, title: rows.at(-1)!.title, alerts: rows.length,
    pages: accepted.filter(page => rows.includes(page.alert)).length, unanswered: rows.filter(row => !row.answered).length,
  })).sort((a, b) => b.pages - a.pages || b.alerts - a.alerts || a.key.localeCompare(b.key));
  const now = Date.parse(generatedAt);
  const quieted = state.alerts.filter(alert => cohort.service === null || alert.service === cohort.service).flatMap(alert => (alert.quiet ?? [])
    .filter(quiet => Date.parse(quiet.at) < to && Date.parse(quietEnd(quiet)) > from)
    .map(quiet => ({ alert: alert.id, service: alert.service, source: alert.source, key: alert.key, title: seenTitle(alert, events), ...quietView(state, alert, quiet, now) })))
    .sort((a, b) => a.setAt.localeCompare(b.setAt));
  const outcomes: Record<string, number> = {};
  for (const page of log) outcomes[page.handoff] = (outcomes[page.handoff] ?? 0) + 1;
  return {
    revision, generatedAt, cohort: { from: cohort.from, to: cohort.to, service: cohort.service },
    totals: { alerts: alerts.length, answered: alerts.filter(row => row.answered).length, answeredByAgent: alerts.filter(row => row.answered?.by === 'agent').length, pages: accepted.length, handoff: outcomes },
    people, quieted, repeats: repeats.slice(0, 20), alerts: alerts.slice(0, 200), omittedAlerts: Math.max(0, alerts.length - 200),
    basis: [
      'Alerts that opened in [from,to), or were paged in it, oldest first. A row whose source is page:incident is a page somebody asked for about that incident; it starts when they asked and is never a repeat. Every total covers all of them, including omitted ones. Times are UTC; use the rota’s time zone to tell night from day.',
      'A page is one email or text of the range. Its at is when the run that got it accepted began, also after a retry. A page that was not accepted keeps the time it was first due to leave. Accepted means the sender took it, not that it arrived or woke anyone. Totals per person and per repeated alert count accepted pages.',
      'Answered runs from the first trigger to the first acknowledgment of the alert or its incident. by says who recorded that: a person, an agent, or unknown when the record does not say. For an agent, agent is its name, member and name are the responder it named (null when the record holds none), and the time is when the agent recorded it, not when that responder did anything. An alert answered together with its outage counts from when that answer reached it, for whoever gave it. If Oncall ended that answer and paged again, it counts for nobody. Per person, answered counts only what they acknowledged themselves; answeredByAgent counts what an agent acknowledged for them.',
      'recoveredAt is when Oncall accepted the first source recovery for this alert. It can fall outside the range. For recoveries during a shift, follow every page of oncall.alerts.list. Recovered-unanswered means the source reported recovery and there is no recorded answer. Recovery alone cannot tell you whether anyone saw the alert. Many unanswered recoveries of the same problem can suggest noise.',
      'Quieted lists each alert whose pages were held or lowered in the range: who asked, for whom, until when and why. counted is what still arrived meanwhile. A row in alerts whose quiet is set opened during that time, so no page can be expected.',
    ],
  };
}
