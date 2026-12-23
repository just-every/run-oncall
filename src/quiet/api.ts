import type {createApi} from '../api-boundary';
import {body, authorizedState, sessionGuard} from '../api-member';
import {fail} from '../family/response-operations/domain';
import {beginOnCall} from '../family/response-operations/on-call-notifications/model';
import {pagingInputs} from '../paging/channels';
import {saveWorkspace} from '../workspace-write';
import {endQuiet, liveQuiet} from './model';

/** A responder can let a quietened alert page again without asking the agent that quietened it. */
export function installQuiet(api: ReturnType<typeof createApi>) {
  api.post('/api/alerts/:id/end-quiet', async c => {
    const input = await body(c), state = await authorizedState(c), actor = c.get('actor'), revision = state.revision, now = Date.now();
    if (!['admin', 'responder'].includes(actor.role)) fail('Responder required', 403);
    const alert = state.alerts.find(row => row.id === c.req.param('id'));
    if (!alert) return fail('Unknown alert', 404);
    if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 500) fail('Say why, in at most 500 characters');
    const quiet = liveQuiet(state, alert, now);
    if (!quiet) return fail('This alert is not quiet', 409);
    endQuiet(state, alert, quiet, {at: new Date(now).toISOString(), by: actor.id, reason: input.reason.trim()});
    const session = sessionGuard(c), paging = await beginOnCall(c.env.DB, state, () => pagingInputs(c.env));
    await saveWorkspace(c.env.DB, state, revision, {sql: `(${session.sql}) AND ${paging.sql}`, values: [...session.values, ...paging.values]}, undefined, true);
    return c.json(alert);
  });
}
