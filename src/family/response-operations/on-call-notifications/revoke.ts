import type {State} from '../domain';
import {stopReason} from './model';

// Remember even a transient stop (acknowledgement timeout, replacement with
// identical IDs). A page that did not go out stays owed until its alert is answered, also after its step.
export function revokePages(db: D1Database, state: State, token: string, replacement: boolean) {
  const stopped = replacement ? [] : state.alerts.filter(a => a.onCall && stopReason(state, a)).map(a => a.id);
  return [db.prepare(`UPDATE oc_page_deliveries SET revoked=1,
    detail=CASE WHEN status='retry' THEN coalesce(detail || '. ','') || 'Stopped before retry' ELSE detail END,
    status=CASE WHEN status='retry' THEN 'failed' ELSE status END
    WHERE status IN ('sending','retry') AND revoked=0 AND (id GLOB 'sms:*' OR id GLOB 'email:*')
    AND (? OR alert IN (SELECT value FROM json_each(?)))
    AND EXISTS (SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
    .bind(Number(replacement), JSON.stringify(stopped), token)];
}
