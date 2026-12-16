-- Installation-local. A new sender can retire outstanding D1 writes without
-- ever taking a lock that a failed sender would have to release.
CREATE TABLE oc_page_writer (
  id INTEGER PRIMARY KEY CHECK (id=1),
  generation TEXT NOT NULL
);
INSERT INTO oc_page_writer VALUES (1,'');
ALTER TABLE oc_page_deliveries ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1));

-- A legacy retry can outlive its due projection. Do not change a possible
-- in-flight outcome or discard a retry within the current step.
UPDATE oc_page_deliveries AS d
SET revoked=1,status='failed',detail=coalesce(detail || '. ','') || 'Stopped before retry: escalation ended'
WHERE status='retry' AND id GLOB 'sms:*' AND NOT EXISTS (
  SELECT 1 FROM oc_alerts a WHERE a.id=d.alert AND json_extract(a.data,'$.state')='active'
    AND json_extract(a.data,'$.onCall.state')='running' AND json_extract(a.data,'$.onCall.step')=d.step
    AND julianday(max(d.next_attempt,unixepoch()*1000)/1000.0,'unixepoch') < julianday(CASE
      WHEN d.step=1 THEN json_extract(a.data,'$.onCall.secondStepAt')
      ELSE json_extract(a.data,'$.onCall.endsAt') END)
);

-- The (delivery,attempt) owns at most one debit at a time. A new attempt
-- keeps the previous charge. Only a known unused reservation may be returned.
ALTER TABLE oc_page_deliveries ADD COLUMN reserved_hour INTEGER;
CREATE TRIGGER oc_page_debit AFTER UPDATE OF reserved_hour ON oc_page_deliveries
WHEN NEW.reserved_hour IS NOT OLD.reserved_hour AND NEW.attempts=OLD.attempts
BEGIN
  UPDATE oc_page_budget SET used=used-1 WHERE channel=substr(NEW.id,1,instr(NEW.id,':')-1)
    AND hour=OLD.reserved_hour AND used>0;
  INSERT INTO oc_page_budget(channel,hour,used)
    SELECT substr(NEW.id,1,instr(NEW.id,':')-1),NEW.reserved_hour,1 WHERE NEW.reserved_hour IS NOT NULL
    ON CONFLICT(channel,hour) DO UPDATE SET used=used+1;
END;
