CREATE TABLE IF NOT EXISTS edtech_402_reminders (
  user_id TEXT PRIMARY KEY,
  due_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS edtech_402_due ON edtech_402_reminders(due_at);
