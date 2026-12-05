import { DurableObject } from 'cloudflare:workers';
import type { Bindings } from './auth.server';
import type { InboundEmail } from './email/parse.mjs';

// D1 remains the durable source for the workspace, sessions, and audit. The
// installation object owns execution and the revision-checked read cache.
// Its private scheduled and mail RPCs are unreachable through HTTP routing.
export class OncallWorkspace extends DurableObject<Bindings> {
  async fetch(request: Request) {
    const { default: app } = await import('./first-run/application');
    return app.fetch(request, this.env, this.ctx);
  }

  private scheduledRun?: Promise<void>;

  runScheduled() {
    // Keep overlapping minute events from overtaking an in-flight email for the same alert.
    return this.scheduledRun ??= this.executeScheduled().finally(() => {this.scheduledRun = undefined;});
  }

  private async executeScheduled() {
    const { default: app } = await import('./first-run/application');
    await app.scheduled(undefined, this.env);
  }

  async receiveMail(message: InboundEmail): Promise<string | null> {
    const { default: app } = await import('./first-run/application');
    return app.receiveMail(message, this.env);
  }
}
