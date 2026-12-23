import {activeOwner} from './eligibility';
import {ownerAddress, pagingMailMode} from '../../../mail.server.mjs';
import {consentScope, mailbox} from './business-email';
import {fail,type State} from '../domain.ts';
import {setAuditSubject} from '../../../audit-store.ts';
import {notificationRulesView,writeNotificationRules} from './rules.ts';
import {onCallNotifications} from './read.ts';
import {signInGaps} from './sign-in-gaps';
import {needsPageLink} from './ways-in';
import {pagingInputs, readPagingChannels} from '../../../paging/channels';
import {ruleDelivery, unreachable} from './reach';
import {nobodyReached} from '../../../paging/nobody-reached';
import {pagingStanding} from '../../../paging/standing';
import {withPages} from '../../../paging/run-pages.ts';

type Dependencies = {
  body: (c: any) => Promise<unknown>;
  state: (c: any, admin?: boolean) => Promise<State>;
  save: (db: D1Database, state: State, revision: number, guard: {sql: string; values: (string | number | null)[]}) => Promise<void>;
  guard: (c: any) => {sql: string; values: (string | number | null)[]};
};
async function ruleResponse(c: any, state: State, view: ReturnType<typeof notificationRulesView>) {
  const {email,text} = pagingInputs(c.env), mode = pagingMailMode(c.env);
  let emailChoices:Record<string,boolean>|undefined;
  // Business mail needs the choice before it pages. The company's own mail service only needs it to let someone in who has no other way.
  if (view.active && (mode==='team' ? (await c.env.DB.prepare(activeOwner).bind(ownerAddress(c.env)).first('member_id'))!==view.member
    : mode==='any' && await needsPageLink(c.env.DB,state,view.member))) {
    emailChoices=Object.create(null) as Record<string,boolean>;
    const grants=await c.env.DB.prepare('SELECT rule,scope FROM oc_page_consent WHERE member=? AND revision=? AND accepted IS NOT NULL')
      .bind(view.member,view.revision).all();
    for(const r of view.rules){
      const address=mailbox(view.contacts.find(contact=>contact.id===r.contact && contact.type==='email')?.address);
      if(!address || r.urgency!=='high' || r.delayMinutes!==0)continue;
      const scope=await consentScope(c.env,address);
      emailChoices[r.id]=grants.results.some((g:{rule:string;scope:string})=>g.rule===r.id && g.scope===scope);
    }
  }
  return c.json({...view, emailChoices, delivery: await ruleDelivery(c.env.DB, c.env, state, view.member), paging:email||text?'ON':'OFF', label:email||text?'Paging notification rules':'Recorded destinations only: never verified and never used for delivery'});
}

/** Contacts, notification rules and the provider outcomes held for each run. */
export function installOnCallNotifications(api: any, deps: Dependencies) {
  api.get('/api/members/:id/notification-rules', async (c: any) => {
    const state = await deps.state(c);
    if (!state.members.some(m => m.id === c.req.param('id') && !m.erased)) fail('Unknown member', 404);
    return ruleResponse(c, state, notificationRulesView(state, c.req.param('id')));
  });
  api.post('/api/members/:id/notification-rules', async (c: any) => {
    const input = await deps.body(c), state = await deps.state(c), revision = state.revision;
    setAuditSubject(c.env.DB, 'member', c.req.param('id'));
    const result = writeNotificationRules(state, c.get('actor'), c.req.param('id'), input, new Date().toISOString());
    await deps.save(c.env.DB, state, revision, deps.guard(c));
    return ruleResponse(c, state, result);
  });
  api.get('/api/paging/sign-in-gaps', async (c: any) => {
    const state = await deps.state(c, true);
    return c.json({people: await signInGaps(c.env.DB, c.env, state)});
  });
  api.get('/api/paging/channels', async (c: any) => {
    if (c.get('actor').role === 'stakeholder') fail('Current workspace member required', 403);
    return c.json(await readPagingChannels(c.env.DB, c.env));
  });
  // Who would be missed tonight, said while there is still time to mend it.
  api.get('/api/paging/unreachable', async (c: any) => {
    if (c.get('actor').role === 'stakeholder') fail('Current workspace member required', 403);
    const state = await deps.state(c), {results} = await c.env.DB.prepare('SELECT data FROM paging_schedules').all();
    return c.json({people: await unreachable(c.env.DB, c.env, state, results.map((row: {data: string}) => JSON.parse(row.data)), Date.now())});
  });
  api.get('/api/paging/nobody-reached', async (c: any) => {
    const state = await deps.state(c);
    return c.json({alerts: await nobodyReached(c.env, state, state.alerts)});
  });
  api.get('/api/paging/standing', async (c: any) => {
    if (c.get('actor').role === 'stakeholder') fail('Current workspace member required', 403);
    return c.json(await pagingStanding(c.env.DB, c.env, await deps.state(c)));
  });
  api.get('/api/on-call/notifications', async (c: any) => {
    const state = await deps.state(c);
    const view = await withPages(c.env.DB, c.env, onCallNotifications(state, {incident: c.req.query('incident'), alert: c.req.query('alert')}));
    const missed = await nobodyReached(c.env, state, state.alerts.filter(alert => view.runs.some(run => run.alert === alert.id)));
    return c.json({...view, runs: view.runs.map(run => ({...run, nobodyReached: missed.find(row => row.alert === run.alert)?.message ?? null}))});
  });
}
