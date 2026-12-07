/** A v2 policy high-water remains authoritative across Stop and attempted downgrades. */
export const effectDispatchActive = `(EXISTS(SELECT 1 FROM agent_door_effect_head WHERE id=1)
  OR EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND json_extract(envelope,'$.catalogue')='rer-agent-classes/2'))`

/** Only the session command handler calls this, inside the authenticated domain commit.
 * The exact new outbox IDs and their freshly committed human timeline entries must agree. */
export function recordNativeOrigins(db:D1Database, token:string, actor:string, ids:string[]) {
  if (!ids.length) return []
  return [db.prepare(`INSERT INTO oc_outbox_native_origin(outbox)
    SELECT o.id FROM json_each(?) new JOIN oc_api_outbox o ON o.id=new.value
    JOIN oc_incidents i ON i.id=json_extract(o.data,'$.incident')
    WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)
      AND EXISTS(SELECT 1 FROM json_each(i.data,'$.timeline') e WHERE json_extract(e.value,'$.id')=json_extract(o.data,'$.entry')
        AND json_extract(e.value,'$.actor')=? AND json_extract(e.value,'$.metadata.agent') IS NULL)
      AND NOT EXISTS(SELECT 1 FROM oc_agent_outbox delegated WHERE delegated.outbox=o.id)`)
    .bind(JSON.stringify(ids),token,actor)]
}
