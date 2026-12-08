import type { State } from '../family/response-operations/domain';

/** Owner-authored automation: a source-authored timeline entry of an incident the response policy
 * auto-declared, where the policy's author is an active human member (never an agent seat, an
 * erased or an inactive member). The stored rows are re-read inside the write, bound to its token.
 * Rows that already existed (historical, restored) and delegated rows never gain an origin here. */
export function automationOrigins(db:D1Database, state:State, token:string, prior:ReadonlySet<string>|undefined) {
  if (!prior) return []
  const ids = (state.apiOutbox ?? []).filter(o => !prior.has(o.id) && o.authorized).map(o => o.id)
  if (!ids.length) return []
  return [db.prepare(`INSERT OR IGNORE INTO oc_outbox_native_origin(outbox)
    SELECT o.id FROM json_each(?) new JOIN oc_api_outbox o ON o.id=new.value
    JOIN oc_incidents i ON i.id=json_extract(o.data,'$.incident')
    JOIN oc_members m ON m.id=json_extract(i.data,'$.automaticDeclaration.by')
    WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)
      AND json_extract(m.data,'$.active')=1 AND json_extract(m.data,'$.machine') IS NULL
      AND json_extract(m.data,'$.agent') IS NULL AND json_extract(m.data,'$.erased') IS NULL
      AND EXISTS(SELECT 1 FROM json_each(i.data,'$.timeline') e WHERE json_extract(e.value,'$.id')=json_extract(o.data,'$.entry')
        AND json_extract(e.value,'$.actor') LIKE 'source:%' AND json_extract(e.value,'$.metadata.agent') IS NULL)
      AND NOT EXISTS(SELECT 1 FROM oc_agent_outbox delegated WHERE delegated.outbox=o.id)`)
    .bind(JSON.stringify(ids), token)]
}
