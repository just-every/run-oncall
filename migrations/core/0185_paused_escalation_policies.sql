-- Standalone paused authoring. Routing and notification workers only read
-- service-bound paging_policies, which this catalogue never writes.
CREATE TABLE paused_escalation_policies (
  id TEXT PRIMARY KEY NOT NULL,
  version TEXT NOT NULL,
  sponsor TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data))
);
