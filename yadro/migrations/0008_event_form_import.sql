CREATE TABLE IF NOT EXISTS event_form_import (
  username TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  answers TEXT NOT NULL CHECK(json_valid(answers)),
  telegram_id TEXT UNIQUE
);
