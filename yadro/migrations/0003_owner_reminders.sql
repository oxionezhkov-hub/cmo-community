CREATE TABLE IF NOT EXISTS owner_reminders (
  owner_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('morning','five','after')),
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('claimed','sent','skipped','failed')),
  PRIMARY KEY(owner_id,run_id,event_id,phase)
);
