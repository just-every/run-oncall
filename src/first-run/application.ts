import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import type { Bindings } from '../auth.server';
import worker from '../application';
import { restoreAdministrator } from '../first-services.mjs';
import { applyCompanyRota, companyAnswers } from './company';

const content = restoreAdministrator(companyAnswers) ? undefined : companyAnswers;
// Run the same install gate for HTTP, scheduled events and the inbound mail RPC.
const dispatch = {fetch: <T>(proceed: () => Promise<T>, _env: Bindings) => proceed()};
const installed = withFirstRun<Bindings, typeof dispatch>(dispatch, {content, apply: applyCompanyRota});
let claimed = false;

async function afterClaim<T>(env: Bindings, proceed: () => Promise<T>) {
  if (!content || env.RER_DEMO === '1') return proceed();
  // Pre-claim health probes must work without consuming the content marker.
  if (!claimed) claimed = Boolean(await env.DB.prepare('SELECT 1 FROM oa_bootstrap WHERE singleton=1').first());
  return claimed ? installed.fetch(proceed, env) : proceed();
}

export default {
  async fetch(request, env, execution) {
    if (content && !claimed && request.method === 'POST' && ['/auth/bootstrap', '/auth/owner-claim'].includes(new URL(request.url).pathname)) {
      const response = await worker.fetch(request, env, execution);
      // Make errors visible to the installer on the claim request itself.
      return response.status === 303 ? afterClaim(env, async () => response) : response;
    }
    return afterClaim(env, () => worker.fetch(request, env, execution));
  },
  scheduled: (event, env) => afterClaim(env, () => worker.scheduled(event, env)),
  receiveMail: (message, env) => afterClaim(env, () => worker.receiveMail(message, env)),
} satisfies typeof worker;
