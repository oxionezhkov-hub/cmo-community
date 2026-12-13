CREATE TABLE IF NOT EXISTS yadro_public_state (
  user_id TEXT PRIMARY KEY NOT NULL,
  body TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS yadro_public_bookings (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('registered','waitlist','attended','missed','cancelled')),
  kind TEXT NOT NULL CHECK (kind IN ('guest','member')),
  registered_at TEXT NOT NULL,
  PRIMARY KEY (user_id,event_id)
);
CREATE INDEX IF NOT EXISTS yadro_public_event_status ON yadro_public_bookings(event_id,status,registered_at,user_id);
