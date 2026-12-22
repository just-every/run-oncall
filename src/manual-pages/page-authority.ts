import {isAgentPage, pageCustody} from './page-alert.ts';
import type {Alert} from '../family/response-operations/domain.ts';

/** An agent's page keeps its authority only while the agent does. This reads the
 * retained principal against the current door in the transaction that starts a
 * message. Missing custody, for example after a restore, refuses. */
export function pageAuthority(alert: Pick<Alert, 'id' | 'source' | 'generation'>, now = Date.now()): {sql: string; values: (string | number)[]} | null {
  if (!isAgentPage(alert)) return null;
  return {sql: `EXISTS(SELECT 1 FROM oc_agent_outbox held JOIN agent_door_state door ON door.id=1
      JOIN oc_members sponsor ON sponsor.id=json_extract(held.principal,'$.person.id')
      WHERE held.outbox=? AND door.local_paused=0
        AND json_extract(sponsor.data,'$.active')=1 AND json_extract(sponsor.data,'$.role') IN ('admin','responder')
        AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)
        AND NOT EXISTS(SELECT 1 FROM agent_door_agents WHERE id=json_extract(held.principal,'$.agent.id') AND revoked=1)
        AND (door.envelope IS NULL OR json_extract(door.envelope,'$.paused')=0 AND json_extract(door.envelope,'$.exp')>?
          AND NOT EXISTS(SELECT 1 FROM json_each(door.envelope,'$.revoked.agents') WHERE value=json_extract(held.principal,'$.agent.id'))
          AND NOT EXISTS(SELECT 1 FROM json_each(door.envelope,'$.revoked.consents') WHERE value=json_extract(held.principal,'$.consent')))
        AND (json_extract(held.principal,'$.agent.id') NOT GLOB 'oncall-client:*' OR EXISTS(
          SELECT 1 FROM oc_api_clients client JOIN oc_api_credentials credential ON credential.client=client.id
          WHERE client.id=json_extract(held.principal,'$.clientId') AND json_extract(client.data,'$.active')=1
            AND json_extract(client.data,'$.owner')=sponsor.id AND json_extract(sponsor.data,'$.role')='admin'
            AND EXISTS(SELECT 1 FROM json_each(held.principal,'$.scopes')
              WHERE value='oncall-client-revision:'||json_extract(client.data,'$.revision')))))`,
  values: [pageCustody(alert.id), now / 1000]};
}
export const authorityEnded = 'Stopped before sending: agents are stopped or paused here, or this agent’s access was withdrawn';
