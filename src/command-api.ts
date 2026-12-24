import type { createApi } from './api-boundary';
import { authorizedState, body, sessionGuard } from './api-member';
import { markCommandNoop } from './audit-request';
import { setAuditSubject } from './audit-store';
import { commandKey, runOnce } from './base/command-receipts';
import { changeHash } from './changes/credentials';
import { authority, command, fail, type Incident } from './family/response-operations/domain';
import { isResponseChange } from './family/response-operations/incident-controls';
import { responseContext } from './manual-pages/context';
import { pagingSnapshot } from './paging-store';
import { loadWorkspace } from './workspace-store';
import { preparePage } from './manual-pages/send-page';
import { recordNativeOrigins } from './automation/dispatch-origin';
import { answerAgain, saveWorkspace } from './workspace-write';

/** A signed-in responder asks for the same page an agent can. */
async function pageByMember(c: any, input: any) {
  const snapshot = await pagingSnapshot(c.env.DB), actor = c.get('actor'), revision = snapshot.workspace.revision;
  authority(snapshot.workspace, actor);
  const page = await preparePage(c.env, snapshot, actor, input.incident, Date.now());
  if (page.guard) {
    const guard = sessionGuard(c);
    await saveWorkspace(c.env.DB, snapshot.workspace, revision, {sql: guard.sql + ' AND ' + page.guard.sql, values: [...guard.values, ...page.guard.values]}, undefined, true);
  }
  return page.result;
}

export function installCommand(api: ReturnType<typeof createApi>) {
  api.post("/api/command", async (c) => {
    const input = await body(c);
    if (input.type === 'page') return c.json(await pageByMember(c, input));
    const needsPolicy=['manual-page','user-assignment','request-responders','respond-request','snooze'].includes(input.type)||input.type==='transition'&&input.state==='acknowledged';
    const read=async()=>{const snapshot=needsPolicy?await pagingSnapshot(c.env.DB):null;return {snapshot,state:snapshot?.workspace??await loadWorkspace(c.env.DB)};};
    const saved=await read(), actor=c.get('actor');
    const execute=async({snapshot,state}=saved)=>{
      const revision=state.revision;
      if (['service', 'member'].includes(input.type) && input.baseValues !== undefined) {
        authority(state, actor, true);
        const record = input.type === 'service' ? state.services.find(row => row.id === input.id) : state.members.find(row => row.id === input.id);
        const fields = input.type === 'service' ? ['name', 'environment', 'owner', 'runbook', 'pager'] : ['role', 'active'];
        if (!record || fields.some(field => JSON.stringify((record as any)[field]) !== JSON.stringify(input.baseValues?.[field])))
          fail('This record changed. Review the saved value before applying your edit.', 409);
      }
      const priorOutbox=state.apiOutbox?.length??0;
      const result=command(state,actor,input,new Date(Date.now()).toISOString(),snapshot?responseContext(snapshot,Date.now()):undefined,c.env.AUTH_ORIGIN);
      if(['declare','manual-page'].includes(input.type)&&result&&typeof result==='object'&&'id' in result)setAuditSubject(c.env.DB,'entity',String(result.id));
      const guard=sessionGuard(c);
      if ((input.type === 'checklist-delegate' || input.type === 'checklist-standing' || input.type === 'template-delegate' || input.type === 'grouping-delegate') && input.agent !== null) {
        // Business identity is bound on admission. A local account can also
        // be selected before first use, subject to its native service grant.
        const local = input.agent.startsWith('oncall-client:');
        const sponsored = local
          ? 'EXISTS(SELECT 1 FROM oc_api_credentials WHERE client=?) AND NOT EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND revoked=1)'
          : 'EXISTS(SELECT 1 FROM agent_door_agents WHERE sponsor=? AND id=? AND revoked=0)';
        const eligible = sponsored + " AND NOT EXISTS(SELECT 1 FROM agent_door_state s, json_each(s.envelope,'$.revoked.agents') r WHERE s.id=1 AND r.value=?)";
        const values = [local ? input.agent.slice('oncall-client:'.length) : actor.id, input.agent, input.agent];
        if (!await c.env.DB.prepare('SELECT 1 WHERE '+eligible).bind(...values).first()) fail('Choose an available agent you sponsor', 403);
        guard.sql += ' AND ('+eligible+')';
        guard.values.push(...values);
      }
      if(result && ('changed' in result && result.changed === false || isResponseChange(input.type) && 'timeline' in result && result.revision === input.revision)){
        // A read fence preserves current authority and the compared snapshot without a write.
        const current=await c.env.DB.prepare(`SELECT revision,${guard.sql} AS activeSession,(SELECT json_extract(data,'$.role') FROM oc_members WHERE id=? AND json_extract(data,'$.active')=1) AS role FROM workspace_control WHERE id=1`)
          .bind(...guard.values,actor.id).first<{revision:number;activeSession:number;role:string|null}>();
        if(!current?.activeSession||!current.role)fail('Access revoked',401);
        if(!['admin','responder'].includes(current.role))fail('Insufficient role',403);
        if(current.revision!==revision)fail('Workspace changed. Reload before applying your edit.',409);
        // Keep the existing security ledger exception limited to response-value
        // comparisons. Other doors retain their accepted-attempt audit facts.
        if (isResponseChange(input.type)) markCommandNoop(c.env.DB);
        return {changed:false,message:'Nothing to change'};
      }
      if(snapshot){guard.sql+=' AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)';guard.values.push(snapshot.revision);}
      const created=(state.apiOutbox??[]).slice(priorOutbox);
      await saveWorkspace(c.env.DB,state,revision,guard,token=>actor.agent||actor.machine?[]:
        recordNativeOrigins(c.env.DB,token,actor.id,created.map(item=>item.id)),input.type==='transition');
      return result;
    };
    if(input.type==='manual-page'){
      const current=saved.state.members.find(m=>m.id===actor.id&&m.active);if(!current||!['admin','responder'].includes(current.role))fail('Only responders and admins may create manual pages',403);
      const key=commandKey({commandKey:input.operationId});
      const fingerprint=await changeHash(JSON.stringify(input));
      const done=await runOnce(c.env.DB,{actor:actor.id,command:'manual-page:'+fingerprint,key},async()=>{const made=await execute() as Incident;return {result:made.id};});
      const currentState=await authorizedState(c),currentActor=currentState.members.find(m=>m.id===actor.id&&m.active);if(!currentActor||!['admin','responder'].includes(currentActor.role))fail('Manual-page access revoked',403);
      const incident=currentState.incidents.find(i=>i.id===done.result);if(!incident)fail('Incident no longer retained',404);return c.json(incident);
    }
    // A change elsewhere only means reading again. A change to this incident is refused by its own revision.
    for(let attempt=1;;attempt++)try{return c.json(await execute(attempt===1?saved:await read()));}
    catch(error){if(input.type!=='transition'||!await answerAgain(error,attempt))throw error;}
  });
}
