import { fail, Fault, type Alert, type Signal, type State } from './family/response-operations/domain.ts';

const recoveryWords = ['recover', 'recovered', 'recovery', 'resolve', 'resolved'];
/** A readable event that reports an end. No alert can be lost by refusing it: the alert it names stays open. */
export const reportsRecovery = (input: any) => !!input && typeof input === 'object' && !Array.isArray(input) &&
  typeof input.intent === 'string' && recoveryWords.includes(input.intent.trim().toLowerCase());

const unchanged = 'Recovery refused: nothing changed and nobody was paged. ';
export function refuseRecovery(error: Fault): never {
  const form = /^"evidence"/.test(error.message) ? '"evidence" must be an absolute HTTP or HTTPS URL of at most 2,000 characters, such as https://status.example.com/runs/42, or left out'
    : /^"(source|eventId|service|environment|key|generation|title)" is required/.test(error.message) ? error.message.replace(' is required', ' is required on a recovery too') : error.message;
  return fail(unchanged + form + '. Correct it and send the recovery again.');
}

/** A recovery closes the generation its trigger opened. One that names an older or another generation while
 * a later one exists would close nothing, so say which generation is open instead of taking a receipt for it.
 * With no later generation it stays a valid recovery that may have overtaken its own trigger (OC-001). */
export function refuseOldRecovery(state: State, signal: Signal, problem: Pick<Alert, 'source' | 'service' | 'environment'>) {
  if (signal.intent !== 'recover' || state.events.some(e => e.source === problem.source && e.eventId === signal.eventId)) return;
  const generations = state.alerts.filter(a => a.source === problem.source && a.service === problem.service &&
    a.environment === problem.environment && a.key === signal.key);
  const own = generations.findIndex(a => a.generation === signal.generation);
  if (own >= 0 && generations[own].state === 'active') return;
  const open = generations.filter(a => a.state === 'active').map(a => a.generation);
  if (own < 0 ? !open.length : own === generations.length - 1) return;
  fail(unchanged + `"generation" ${JSON.stringify(signal.generation)} is ${own < 0 ? 'not one this "key" has opened' : 'an old one that already recovered'}. ` +
    (open.length ? `Open now: ${open.slice(-3).map(g => JSON.stringify(g)).join(', ')}. To close it, send the generation its trigger carried.`
      : 'Nothing with this "key" is open.'), 409);
}
