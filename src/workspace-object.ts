import { DurableObject } from 'cloudflare:workers';
import type { Bindings } from './auth.server';
import { PageStarts } from './paging/page-starts';
import type { InboundEmail } from './email/parse.mjs';

export const workspaceName = 'workspace-paging';

// D1 remains the durable source for the workspace, sessions, and audit. The
// installation object owns execution and the revision-checked read cache.
// Its private scheduled and mail RPCs are unreachable through HTTP routing.
export class OncallWorkspace extends DurableObject<Bindings> {
  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    if (!ctx.id.equals(env.WORKSPACE.idFromName(workspaceName))) throw Error('Retired workspace identity');
  }

  private readonly installation = {...this.env, DB: new PageStarts(this.ctx, this.env.DB).db};

  async fetch(request: Request) {
    const { default: app } = await import('./first-run/application');
    return app.fetch(request, this.installation, this.ctx);
  }

  private scheduledRun?: Promise<void>;

  runScheduled() {
    // Keep overlapping minute events from overtaking an in-flight email for the same alert.
    return this.scheduledRun ??= this.executeScheduled().finally(() => {this.scheduledRun = undefined;});
  }

  private async executeScheduled() {
    const { default: app } = await import('./first-run/application');
    await app.scheduled(undefined, this.installation);
  }

  async receiveMail(message: InboundEmail): Promise<string | null> {
    const { default: app } = await import('./first-run/application');
    return app.receiveMail(message, this.installation);
  }
}
