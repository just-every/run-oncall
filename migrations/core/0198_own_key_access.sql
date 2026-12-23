-- Access given back is new access. An owner's own agent keys end with the administrator role that made them, and a
-- role given again later revives none.
CREATE TRIGGER oc_own_key_member_changed AFTER UPDATE OF data ON oc_members
WHEN json_extract(NEW.data,'$.active') IS NOT 1 OR json_extract(NEW.data,'$.role') IS NOT 'admin'
 OR json_extract(NEW.data,'$.erased') OR json_extract(NEW.data,'$.machine') BEGIN
 UPDATE agent_door_installer_grants SET revoked_at=unixepoch()*1000
 WHERE sponsor=OLD.id AND agent GLOB 'own:*' AND revoked_at IS NULL;
END;
CREATE TRIGGER oc_own_key_member_removed AFTER DELETE ON oc_members BEGIN
 UPDATE agent_door_installer_grants SET revoked_at=unixepoch()*1000
 WHERE sponsor=OLD.id AND agent GLOB 'own:*' AND revoked_at IS NULL;
END;
