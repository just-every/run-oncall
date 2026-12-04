-- Installation-local receiver bindings. Each route owns at most one suppressed
-- alert. The paging scheduler has no input from this table.
CREATE TABLE oc_intake_drills (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  service TEXT NOT NULL,
  tenant TEXT NOT NULL,
  sponsor TEXT NOT NULL,
  agent TEXT NOT NULL,
  consent TEXT NOT NULL,
  policy_revision INTEGER,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  alert TEXT UNIQUE,
  opened TEXT,
  recovered TEXT,
  severity TEXT,
  CHECK ((alert IS NULL) = (opened IS NULL)),
  CHECK (recovered IS NULL OR opened IS NOT NULL)
);

-- Use the existing unique intake credential ledger. Its triggers already
-- exclude incumbent aliases. The reserved source ID cannot name a routed key.
CREATE TRIGGER oc_drill_retirement AFTER DELETE ON oc_intake_drills
BEGIN
  DELETE FROM oc_intake_credentials WHERE source='drill:'||OLD.id;
  DELETE FROM oc_key_rate_usage WHERE key_id='drill:'||OLD.id;
  DELETE FROM oc_key_rate_notified WHERE key_id='drill:'||OLD.id;
END;
