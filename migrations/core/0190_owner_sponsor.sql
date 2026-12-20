-- Base schema from src/modules/agent-door/schema/owner-sponsor.sql.
-- Install only on editions opting in to the attested Business owner binding.
-- The consumed challenge remains as the audit record after its authority ends.
CREATE TABLE agent_door_owner_sponsors (
  challenge TEXT PRIMARY KEY NOT NULL, business TEXT NOT NULL, owner_id TEXT NOT NULL,
  native_owner_id TEXT NOT NULL, email TEXT NOT NULL, issuer TEXT NOT NULL,
  installation TEXT NOT NULL, origin TEXT NOT NULL, key_ring TEXT NOT NULL,
  door_key TEXT NOT NULL, binding_kid TEXT NOT NULL, revision_kid TEXT NOT NULL,
  seq INTEGER NOT NULL, revision INTEGER NOT NULL, revision_signature TEXT NOT NULL,
  bound_at INTEGER NOT NULL DEFAULT (unixepoch()), ended TEXT, ended_at INTEGER
);
CREATE INDEX agent_door_owner_sponsors_active ON agent_door_owner_sponsors(owner_id) WHERE ended IS NULL;

CREATE TRIGGER agent_door_owner_sponsor_replace AFTER INSERT ON agent_door_owner_sponsors BEGIN
  UPDATE agent_door_owner_sponsors SET ended='rebound',ended_at=unixepoch()
  WHERE ended IS NULL AND challenge<>NEW.challenge;
END;
CREATE TRIGGER agent_door_owner_sponsor_policy AFTER UPDATE OF envelope,local_paused ON agent_door_state BEGIN
  UPDATE agent_door_owner_sponsors SET ended='policy_changed',ended_at=unixepoch() WHERE ended IS NULL AND (
    NEW.local_paused<>0 OR json_extract(NEW.envelope,'$.paused') IS NOT 0
    OR json_extract(NEW.envelope,'$.business') IS NOT business OR json_extract(NEW.envelope,'$.seq') IS NOT seq
    OR json_extract(NEW.envelope,'$.revision_signature') IS NOT revision_signature);
END;
CREATE TRIGGER agent_door_owner_sponsor_policy_removed AFTER DELETE ON agent_door_state BEGIN
  UPDATE agent_door_owner_sponsors SET ended='policy_removed',ended_at=unixepoch() WHERE ended IS NULL;
END;
CREATE TRIGGER agent_door_owner_sponsor_settings AFTER INSERT ON bs_settings BEGIN
  UPDATE agent_door_owner_sponsors SET ended='business_settings',ended_at=unixepoch() WHERE ended IS NULL;
END;
CREATE TRIGGER agent_door_owner_sponsor_revoke_key AFTER INSERT ON ik_door_revoked_keys BEGIN
  UPDATE agent_door_owner_sponsors SET ended='key_revoked',ended_at=unixepoch()
  WHERE ended IS NULL AND door_key=NEW.installation_id AND NEW.kid IN (binding_kid,revision_kid);
END;

-- Oncall requires the original owner to retain the same active admin link.
-- Restoring custody later must never reactivate a previously lost binding.
CREATE TRIGGER oc_sponsor_operator_changed AFTER UPDATE OF email,role,status ON oa_operators
WHEN OLD.email<>NEW.email OR OLD.role<>NEW.role OR OLD.status<>NEW.status BEGIN
 UPDATE agent_door_owner_sponsors SET ended='operator_changed',ended_at=unixepoch(),email='',revision_signature=''
 WHERE native_owner_id=OLD.id;
END;
CREATE TRIGGER oc_sponsor_operator_deleted AFTER DELETE ON oa_operators BEGIN
 UPDATE agent_door_owner_sponsors SET ended='operator_deleted',ended_at=unixepoch(),email='',revision_signature='',owner_id='',native_owner_id=''
 WHERE native_owner_id=OLD.id;
END;
CREATE TRIGGER oc_sponsor_unlinked AFTER DELETE ON operator_members BEGIN
 UPDATE agent_door_owner_sponsors SET ended='unlinked',ended_at=unixepoch()
 WHERE native_owner_id=OLD.operator_id AND ended IS NULL;
END;
CREATE TRIGGER oc_sponsor_link_changed AFTER UPDATE ON operator_members
WHEN OLD.operator_id<>NEW.operator_id OR OLD.member_id<>NEW.member_id BEGIN
 UPDATE agent_door_owner_sponsors SET ended='link_changed',ended_at=unixepoch()
 WHERE native_owner_id=OLD.operator_id AND ended IS NULL;
END;
CREATE TRIGGER oc_sponsor_member_changed AFTER UPDATE OF data ON oc_members
WHEN json_extract(NEW.data,'$.active') IS NOT 1 OR json_extract(NEW.data,'$.role') IS NOT 'admin'
 OR json_extract(NEW.data,'$.erased') OR json_extract(NEW.data,'$.machine') BEGIN
 UPDATE agent_door_owner_sponsors SET ended='member_changed',ended_at=unixepoch()
 WHERE native_owner_id=OLD.id AND ended IS NULL;
END;
CREATE TRIGGER oc_sponsor_member_removed AFTER DELETE ON oc_members BEGIN
 UPDATE agent_door_owner_sponsors SET ended='member_removed',ended_at=unixepoch()
 WHERE native_owner_id=OLD.id AND ended IS NULL;
END;
