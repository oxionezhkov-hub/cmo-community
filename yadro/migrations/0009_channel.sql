CREATE TABLE IF NOT EXISTS channel_membership (
 user_id TEXT PRIMARY KEY,
 subscribed INTEGER CHECK(subscribed IN (0,1)),
 checked_at TEXT NOT NULL,
 chat_id TEXT NOT NULL
);
