-- Answers of the dry run over an old service's history. No page, report or
-- schedule reads this table. The newest twenty stay readable.
CREATE TABLE oc_dry_runs (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  report TEXT NOT NULL CHECK(json_valid(report))
);
CREATE TRIGGER oc_dry_run_limit AFTER INSERT ON oc_dry_runs
BEGIN
  DELETE FROM oc_dry_runs WHERE id NOT IN (SELECT id FROM oc_dry_runs ORDER BY created_at DESC, rowid DESC LIMIT 20);
END;
-- A saved answer names people and quotes event titles. Any erasure removes
-- every answer; the same history can be run again.
CREATE TRIGGER oc_dry_run_erasure AFTER INSERT ON oc_erasure_fences
BEGIN
  DELETE FROM oc_dry_runs;
END;
-- Erasing the same subject again only updates its fence.
CREATE TRIGGER oc_dry_run_repeated_erasure AFTER UPDATE ON oc_erasure_fences
BEGIN
  DELETE FROM oc_dry_runs;
END;
