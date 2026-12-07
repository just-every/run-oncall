-- Legacy enables have no catalogue /2 continuation. The signed authority
-- and settings generation must still be current when a drill signal arrives.
ALTER TABLE oc_intake_drills ADD COLUMN effect_seq INTEGER;
ALTER TABLE oc_intake_drills ADD COLUMN settings_token TEXT;
ALTER TABLE oc_intake_drills ADD COLUMN grant_subject TEXT;
ALTER TABLE oc_intake_drills ADD COLUMN grant_expires INTEGER;
