-- Mailbox choices are installation-local. No portable archive can grant consent.
CREATE TABLE oc_page_consent (
  member TEXT NOT NULL,
  rule TEXT NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  revision INTEGER NOT NULL,
  requested INTEGER NOT NULL,
  accepted INTEGER,
  PRIMARY KEY(member,rule)
);
-- An edit, restore, deletion or erasure retires both pending links and grants.
CREATE TRIGGER oc_consent_change AFTER UPDATE OF data ON oc_schedule_records
WHEN OLD.data<>NEW.data AND json_extract(OLD.data,'$.kind')='notification-rules'
BEGIN
  DELETE FROM oc_page_consent WHERE member=json_extract(OLD.data,'$.member');
END;
CREATE TRIGGER oc_consent_delete AFTER DELETE ON oc_schedule_records
WHEN json_extract(OLD.data,'$.kind')='notification-rules'
BEGIN
  DELETE FROM oc_page_consent WHERE member=json_extract(OLD.data,'$.member');
END;
CREATE TRIGGER oc_consent_member AFTER UPDATE OF data ON oc_members
WHEN OLD.data<>NEW.data
BEGIN
  DELETE FROM oc_page_consent WHERE member=OLD.id;
END;
CREATE TRIGGER oc_consent_remove AFTER DELETE ON oc_members
BEGIN
  DELETE FROM oc_page_consent WHERE member=OLD.id;
END;
