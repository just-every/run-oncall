-- Installation-local evidence for a newly enqueued, session-authored webhook.
-- Historical and restored rows have no inferred origin.
CREATE TABLE oc_outbox_native_origin (
  outbox TEXT PRIMARY KEY REFERENCES oc_api_outbox(id) ON DELETE CASCADE
);

-- Qualifying a row as delegated permanently supersedes its original authority.
CREATE TRIGGER oc_outbox_native_delegated AFTER INSERT ON oc_agent_outbox
BEGIN
  DELETE FROM oc_outbox_native_origin WHERE outbox=NEW.outbox;
END;

-- Preserve delivery-state transitions only. A changed operation, destination,
-- credential generation, or restore cutoff requires a new native operation.
CREATE TRIGGER oc_outbox_native_changed AFTER UPDATE OF data ON oc_api_outbox
WHEN json_extract(NEW.data,'$.authorized') IS NOT 1 OR
  json_extract(NEW.data,'$.id','$.endpoint','$.client','$.owner','$.service','$.incident','$.entry','$.event','$.at','$.payload','$.endpointRevision','$.clientRevision','$.receiverRevision')
    IS NOT json_extract(OLD.data,'$.id','$.endpoint','$.client','$.owner','$.service','$.incident','$.entry','$.event','$.at','$.payload','$.endpointRevision','$.clientRevision','$.receiverRevision')
BEGIN
  DELETE FROM oc_outbox_native_origin WHERE outbox=NEW.id;
END;
