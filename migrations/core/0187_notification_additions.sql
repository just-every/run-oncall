-- Local undo custody. Save IDs only. Retire the receipt on the first edit
-- or removal, including delete and re-create with identical contents.
CREATE TABLE oc_notification_additions (
  id TEXT PRIMARY KEY, member TEXT NOT NULL, sponsor TEXT NOT NULL,
  principal TEXT NOT NULL, revision INTEGER NOT NULL, rules TEXT NOT NULL,
  contacts TEXT NOT NULL, dependencies TEXT NOT NULL
);
CREATE INDEX oc_notification_owner ON oc_notification_additions(member);
-- One committed outcome per agent operation or review undo, written in the
-- same guarded batch as the rule change. Edits never retire it.
CREATE TABLE oc_notification_receipts (
  operation TEXT PRIMARY KEY, agent TEXT NOT NULL, tool TEXT NOT NULL,
  digest TEXT NOT NULL, result TEXT NOT NULL
);
CREATE TRIGGER oc_notification_removed AFTER DELETE ON oc_schedule_records
WHEN json_extract(OLD.data,'$.kind')='notification-rules'
BEGIN
  DELETE FROM oc_notification_additions WHERE member=json_extract(OLD.data,'$.member');
END;
CREATE TRIGGER oc_notification_changed AFTER UPDATE OF data ON oc_schedule_records
WHEN json_extract(OLD.data,'$.kind')='notification-rules'
BEGIN
  DELETE FROM oc_notification_additions WHERE member=json_extract(OLD.data,'$.member') AND (
    json_extract(NEW.data,'$.member') IS NOT member OR json_extract(NEW.data,'$.active') IS NOT 1
    OR EXISTS(SELECT 1 FROM json_each(rules) k
      WHERE (SELECT value FROM json_each(OLD.data,'$.data.rules') WHERE json_extract(value,'$.id')=k.value)
      IS NOT (SELECT value FROM json_each(NEW.data,'$.data.rules') WHERE json_extract(value,'$.id')=k.value))
    OR EXISTS(SELECT 1 FROM json_each(dependencies) k
      WHERE (SELECT value FROM json_each(OLD.data,'$.data.contacts') WHERE json_extract(value,'$.id')=k.value)
      IS NOT (SELECT value FROM json_each(NEW.data,'$.data.contacts') WHERE json_extract(value,'$.id')=k.value))
  );
END;
