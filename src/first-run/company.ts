import type { Bindings } from '../auth.server';
import { checkWorkspaceSize, loadWorkspace } from '../workspace-store';
import { applyFirstRota } from './rota';

type CompanyAnswers = Record<string, unknown> & {
  services?: unknown;
  restoreAdministratorId?: unknown;
  peopleLinks?: unknown;
};

// Vite injects company answers into the Worker environment only.
declare const __ONCALL_FIRST_CONTENT__: CompanyAnswers | null;
export const companyAnswers = typeof __ONCALL_FIRST_CONTENT__ === 'undefined' ? undefined : __ONCALL_FIRST_CONTENT__ ?? undefined;

export function applyCompanyRota(env: Pick<Bindings, 'DB'>, content: Record<string, unknown>) {
  return applyFirstRota(env, content, async ({members, services}) => {
    checkWorkspaceSize({...await loadWorkspace(env.DB), members, services});
  });
}
