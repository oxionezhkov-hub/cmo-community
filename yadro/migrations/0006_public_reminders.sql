CREATE TABLE IF NOT EXISTS yadro_public_reminders (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('morning','five','after')),
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('claimed','sent','skipped','failed')),
  PRIMARY KEY(user_id,event_id,registered_at,phase)
);

CREATE UNIQUE INDEX IF NOT EXISTS yadro_public_one_guest_slot
  ON yadro_public_bookings(user_id)
  WHERE kind='guest' AND status IN ('registered','waitlist','attended');
