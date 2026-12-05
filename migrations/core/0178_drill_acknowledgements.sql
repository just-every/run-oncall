-- The manager's acknowledgment of its own enabled drill route. Local to the
-- drill row: no incident, page, reminder or notification reads this column.
ALTER TABLE oc_intake_drills ADD COLUMN acknowledged TEXT;
