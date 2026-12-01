-- Installation-local spend ceilings. Neither table leaves the installation.
-- Password sign-in charges its caller's source, then the installation, each
-- per minute, before any credential lookup or password derivation. Keys are
-- 'source:<digest>' and 'installation'; a row past its reset is spent history.
CREATE TABLE IF NOT EXISTS oc_login_budget (
  key TEXT NOT NULL PRIMARY KEY,
  attempts INTEGER NOT NULL,
  reset INTEGER NOT NULL
);

-- Every billable page (email or text) reserves one unit of its channel's
-- hourly installation budget immediately before provider handoff. A page the
-- budget refuses is recorded as skipped in oc_page_deliveries.
CREATE TABLE IF NOT EXISTS oc_page_budget (
  channel TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  hour INTEGER NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (channel, hour)
);

-- Hosted workspace sessions move to the __Host-oncall_session cookie. A cookie
-- under the old oncall_session_443 name still signs in a password session that
-- existed before this migration (sessions last 12 hours); after that the old
-- name selects no one, so a parent-domain cookie cannot substitute a session.
CREATE TABLE IF NOT EXISTS oc_session_cookie_cutover (
  id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  legacy_until INTEGER NOT NULL
);
INSERT OR IGNORE INTO oc_session_cookie_cutover(id, legacy_until)
  VALUES (1, CAST(strftime('%s', 'now') AS INTEGER) * 1000 + 43200000);
