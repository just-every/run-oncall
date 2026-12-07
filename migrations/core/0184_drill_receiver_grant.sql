-- Preserve the original signed grant's enrollment, scopes and epoch for intake.
ALTER TABLE oc_intake_drills ADD COLUMN receiver_grant TEXT;
