import type {State} from './family/response-operations/domain';
import {windowDue} from './family/response-operations/imported-window';
import {quietDue} from './quiet/model';

/** When something that holds an alert's pages ends. Maintenance and a quiet time can hold one alert together: the earlier
 * end is looked at first, and the other is still ahead then. */
export function holdDue(state: State, now: number) {
  const ends = new Map<string, string>();
  for (const {alert, at} of [...quietDue(state, now), ...windowDue(state, now)]) if (!ends.has(alert) || at < ends.get(alert)!) ends.set(alert, at);
  return [...ends].map(([alert, at]) => ({alert, at}));
}
