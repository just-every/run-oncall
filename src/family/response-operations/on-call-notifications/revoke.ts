import type {State} from '../domain';
import {stopReason} from './model';

// Remember even a transient stop (acknowledgement timeout, replacement with
// identical IDs). Natural advance cancels a text's retry but preserves late
// initials, and an email page that did not go out stays owed until its alert is answered.
export function revokePages(db: D1Database, state: State, token: string, replacement: boolean) {
  const stopped = replacement ? [] : state.alerts.filter(a => a.onCall && stopReason(state, a)).map(a => a.id);
  return [db.prepare(`UPDATE oc_page_deliveries SET revoked=1,
    detail=CASE WHEN status='retry' THEN coalesce(detail || '. ','') || 'Stopped before retry' ELSE detail END,
    status=CASE WHEN status='retry' THEN 'failed' ELSE status END
    WHERE status IN ('sending','retry') AND revoked=0 AND (id GLOB 'sms:*' OR id GLOB 'email:*')
    AND (? OR alert IN (SELECT value FROM json_each(?)) OR (status='retry' AND id GLOB 'sms:*' AND NOT EXISTS (
      SELECT 1 FROM oc_alerts a WHERE a.id=oc_page_deliveries.alert
      AND json_extract(a.data,'$.onCall.state')='running' AND json_extract(a.data,'$.onCall.step')=oc_page_deliveries.step)))
    AND EXISTS (SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
    .bind(Number(replacement), JSON.stringify(stopped), token)];
}
