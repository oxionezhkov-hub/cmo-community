CREATE TABLE IF NOT EXISTS crm_admin_login (
  id TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  decision INTEGER NOT NULL DEFAULT 0 CHECK(decision IN (-1, 0, 1)),
  session_hash TEXT UNIQUE,
  session_expires_at INTEGER,
  CHECK ((session_hash IS NULL) = (session_expires_at IS NULL))
);
CREATE INDEX IF NOT EXISTS crm_admin_login_expiry
  ON crm_admin_login (COALESCE(session_expires_at, expires_at));
