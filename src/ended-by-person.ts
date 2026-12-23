import type {Alert, Signal, State} from './family/response-operations/domain.ts';

type Problem = Pick<Alert, 'source' | 'service' | 'environment' | 'key'>;
type Records = Pick<State, 'alerts' | 'events' | 'incidents'>;
const hour = 3_600_000;
const sameProblem = (a: Problem, b: Problem) => a.source === b.source && a.service === b.service && a.environment === b.environment && a.key === b.key;

/** When a person ended this alert: closed it from the alert list, or resolved the incident it belongs to. */
export function personEndedAt(state: Pick<State, 'incidents'>, alert: Alert): number | null {
  const closed = alert.coordination?.state === 'closed' ? alert.coordination.history.findLast(entry => entry.kind === 'bulk-resolve') : undefined;
  if (closed) return Date.parse(closed.at);
  const incidents = state.incidents.filter(incident => incident.alerts.includes(alert.id) && !incident.mergedInto);
  if (!incidents.length || incidents.some(incident => incident.state !== 'resolved')) return null;
  return Math.max(...incidents.map(incident => Date.parse(incident.timeline.findLast(entry => entry.lifecycle?.to === 'resolved')?.at ?? incident.createdAt)));
}

/** Its monitor never sent an all-clear, but a person said the problem is over. A further signal says it is not, or that it
 * came back, so it opens a new alert and pages once; later repeats join that new alert. Whoever closed too early hears so
 * while still at it, and whoever wants quiet from a noisy monitor holds its pages instead.
 * Earlier versions filed such signals under the ended alert and told nobody. Where a monitor still repeats one of those,
 * the update must not wake anybody: its next signal counts once it has been silent for longer than monitors repeat. */
export function endedByPerson(state: Records, alert: Alert, now: number): boolean {
  if (alert.state !== 'active') return false;
  const ended = personEndedAt(state, alert);
  if (ended === null) return false;
  const last = alert.events.map(id => state.events.find(event => event.id === id)).findLast(event => event?.intent === 'trigger');
  const heard = last ? Date.parse(last.acceptedAt) : 0;
  return heard <= ended || now - heard > 6 * hour;
}
/** A later alert took over from one a person ended. */
export const replaced = (state: Records, alert: Alert) => alert.state === 'active' && personEndedAt(state, alert) !== null &&
  state.alerts.findLast(row => sameProblem(row, alert)) !== alert;

/** The alert a door without its own occurrence names should add this signal to. An all-clear still reaches one a person ended. */
export function openAlert(state: Records, problem: Problem, intent: Signal['intent'] | 'other', now: number) {
  const active = state.alerts.filter(row => row.state === 'active' && sameProblem(row, problem));
  return active.findLast(row => !endedByPerson(state, row, now)) ?? (intent === 'trigger' ? undefined : active.at(-1));
}

const name = (generation: string, nth: number) => {const mark = ` [again ${nth}]`; return generation.slice(0, 100 - mark.length) + mark;};
/** Whether an alert's generation is the one its sender named, or a later turn of it after a person ended the alert. */
export function sameGeneration(held: string, sent: string) {
  if (held === sent) return true;
  const nth = Number(/ \[again (\d{1,5})\]$/.exec(held)?.[1]);
  return nth > 1 && held === name(sent, nth);
}
/** The turn of the sender's generation this signal belongs to. */
export function currentGeneration(state: Records, signal: Problem & Pick<Signal, 'generation' | 'intent'>, now: number): string {
  const turns = state.alerts.filter(row => sameProblem(row, signal) && sameGeneration(row.generation, signal.generation)), last = turns.at(-1);
  if (!last) return signal.generation;
  if (signal.intent === 'recover') return (turns.findLast(row => row.state === 'active') ?? last).generation;
  return endedByPerson(state, last, now) ? name(signal.generation, turns.length + 1) : last.generation;
}
