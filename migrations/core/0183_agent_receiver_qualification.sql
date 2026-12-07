CREATE TABLE IF NOT EXISTS agent_door_receiver_qualifications (
  id TEXT PRIMARY KEY NOT NULL,
  business_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  seed TEXT NOT NULL,
  scope TEXT NOT NULL,
  statement_json TEXT NOT NULL CHECK(json_valid(statement_json)),
  withdrawn_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_door_receiver_active_scope
  ON agent_door_receiver_qualifications(business_id, installation_id, seed, scope) WHERE withdrawn_at IS NULL;
CREATE TRIGGER IF NOT EXISTS agent_door_receiver_qualification_new_id
  BEFORE INSERT ON agent_door_receiver_qualifications
  WHEN EXISTS (SELECT 1 FROM agent_door_receiver_qualifications WHERE id=NEW.id OR
    (business_id=NEW.business_id AND installation_id=NEW.installation_id AND seed=NEW.seed AND scope=NEW.scope AND withdrawn_at IS NULL))
  BEGIN SELECT RAISE(ABORT,'receiver_qualification_exists'); END;
CREATE TRIGGER IF NOT EXISTS agent_door_receiver_qualification_withdraw_only
  BEFORE UPDATE ON agent_door_receiver_qualifications
  WHEN OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL OR NEW.id IS NOT OLD.id
    OR NEW.business_id IS NOT OLD.business_id OR NEW.installation_id IS NOT OLD.installation_id
    OR NEW.seed IS NOT OLD.seed OR NEW.scope IS NOT OLD.scope OR NEW.statement_json IS NOT OLD.statement_json
  BEGIN SELECT RAISE(ABORT,'receiver_qualification_immutable'); END;
CREATE TRIGGER IF NOT EXISTS agent_door_receiver_qualification_keep
  BEFORE DELETE ON agent_door_receiver_qualifications
  BEGIN SELECT RAISE(ABORT,'receiver_qualification_immutable'); END;
