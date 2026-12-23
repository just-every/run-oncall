import {sweepOnCall} from './family/response-operations/on-call-notifications/sweep';
import { sweepMoveInConsent } from './move-in/pagerduty-oauth';
import {sweepDeadlines} from './incident-deadlines/sweep';
import { dispatchOutbox } from './automation/dispatch'
import { storeReadSnapshot } from './read-snapshot'
import { auditedDatabase } from './audit-database'
import { expireReplayCalls } from './modules/agent-door/index.ts'
import { expireReceiverResults } from './agent-door/receiver-result'
import { expireSignInRows } from './modules/operator-auth/index.mjs';
import { operatorAuth, runtimeBindings, type Bindings } from './auth.server';

export async function scheduled(env: Bindings) {
  await expireReplayCalls({ options: { db: env.DB }, now: Date.now });
  await expireReceiverResults(env.DB, Date.now()).run();
  const moveIn=auditedDatabase(env.DB,{feature:'move-in',kind:'move-in.consent.cleanup',actor:{kind:'service',id:'move-in-consent'},source:{kind:'provider',id:'pagerduty'},commits:0,storageFailed:false});
  if((await sweepMoveInConsent({...env,DB:moveIn.db})).failed)await moveIn.record('failed');
  const deadlines=auditedDatabase(env.DB,{feature:'incident-deadlines',kind:'deadline.sweep',actor:{kind:'service',id:'incident-deadlines'},source:{kind:'door',id:'scheduled'},commits:0,storageFailed:false});
  const deadlineEnv={...env,DB:deadlines.db};
  await sweepDeadlines(deadlines.db,async (args,who)=>{
    const { oncallAgentDoor } = await import('./agent-door/index.server');
    return oncallAgentDoor(deadlineEnv).invoke('oncall.incidents.update',{...args,change:'expire-deadline',idempotency_key:`deadline-${args.deadline}`},who);
  });
  const notifications=auditedDatabase(env.DB,{feature:'on-call',kind:'on-call.record',actor:{kind:'service',id:'on-call'},source:{kind:'door',id:'scheduled'},commits:0,storageFailed:false});
  await sweepOnCall(notifications.db,env);
  for(let n=0;n<10;n++) {
    const audit=auditedDatabase(env.DB,{feature:'automation',kind:'automation.dispatch',actor:{kind:'service',id:'outbox-dispatcher'},source:{kind:'door',id:'outbox-dispatcher'},commits:0,storageFailed:false});
    if(!(await dispatchOutbox({...env,DB:audit.db})).processed)break;
  }
  // Keeps a cold isolate's first read near the change log instead of every stored row.
  await storeReadSnapshot(env.DB);
  // Last, so paging never waits on it: sign-in rate counters from a finished window hold storage only.
  if (env.SESSION_SECRET && env.OWNER_EMAIL) await operatorAuth(runtimeBindings(env)).expireLimits();
  // Links and sessions that ended 30 days ago go once a day: finding them reads the list of all tables, too much for every minute.
  if (new Date(Date.now()).toISOString().slice(11, 16) === '03:17') await expireSignInRows(env.DB);
}
