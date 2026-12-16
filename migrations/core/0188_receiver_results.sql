-- Local authority to activate exists only for a deliberately staged route.
CREATE TABLE oc_receiver_stages(source TEXT PRIMARY KEY REFERENCES oc_intake_sources(id) ON DELETE CASCADE, binding TEXT NOT NULL);
CREATE TABLE oc_receiver_results(
  decision TEXT PRIMARY KEY, digest TEXT NOT NULL, binding TEXT NOT NULL,
  action TEXT NOT NULL, source TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TRIGGER oc_receiver_retire AFTER DELETE ON agent_door_calls BEGIN
  DELETE FROM oc_receiver_results WHERE decision=OLD.decision_id;
END;
CREATE TRIGGER oc_receiver_forget AFTER UPDATE OF key,digest ON agent_door_calls
WHEN OLD.key IS NOT NEW.key OR OLD.digest IS NOT NEW.digest BEGIN
  DELETE FROM oc_receiver_results WHERE decision=OLD.decision_id;
END;
