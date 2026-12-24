CREATE TABLE IF NOT EXISTS channel_pending (
 user_id TEXT PRIMARY KEY,
 token TEXT NOT NULL,
 payload TEXT NOT NULL,
 expires INTEGER NOT NULL
);
