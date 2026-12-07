-- Only a catalogue-2 apply that creates a job records its initiating identity.
CREATE TABLE oc_effect_import_origins (
  job TEXT PRIMARY KEY REFERENCES ik_jobs(id) ON DELETE CASCADE,
  principal TEXT NOT NULL
);
