import type {State} from './family/response-operations/domain';
import {windowDue} from './family/response-operations/imported-window';
import {answeredNow} from './orchestration/outage';
import {quietDue} from './quiet/model';

/** When to look at an alert that no escalation wakes the sweep for: at once when the answer of its outage has just covered
 * it, and when something that holds its pages ends. Maintenance and a quiet time can hold one alert together: the earlier
 * end is looked at first, and the other is still ahead then. */
export function holdDue(state: State, now: number) {
  const ends = new Map<string, string>(), soon = new Date(now + 1000).toISOString();
  for (const {alert, at} of [...answeredNow(state).map(alert => ({alert, at: soon})), ...quietDue(state, now), ...windowDue(state, now)]) if (!ends.has(alert) || at < ends.get(alert)!) ends.set(alert, at);
  return [...ends].map(([alert, at]) => ({alert, at}));
}
