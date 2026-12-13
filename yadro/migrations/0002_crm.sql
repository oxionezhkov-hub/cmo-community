CREATE TABLE IF NOT EXISTS crm_people (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  answers TEXT NOT NULL DEFAULT '{}',
  stage INTEGER NOT NULL DEFAULT 0 CHECK(stage BETWEEN 0 AND 6),
  blocked INTEGER DEFAULT NULL CHECK(blocked IS NULL OR blocked IN (0,1)),
  last_active TEXT NOT NULL DEFAULT '',
  group_seen INTEGER NOT NULL DEFAULT 0 CHECK(group_seen IN (0,1)),
  form_done INTEGER NOT NULL DEFAULT 0 CHECK(form_done IN (0,1)),
  event_interest INTEGER NOT NULL DEFAULT 0 CHECK(event_interest IN (0,1)),
  event_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(event_confirmed IN (0,1)),
  core_interest INTEGER NOT NULL DEFAULT 0 CHECK(core_interest IN (0,1)),
  core_joined INTEGER NOT NULL DEFAULT 0 CHECK(core_joined IN (0,1))
);
CREATE INDEX IF NOT EXISTS crm_people_last_active ON crm_people(last_active DESC,id);
CREATE INDEX IF NOT EXISTS crm_people_normalized_username ON crm_people(lower(ltrim(username,'@')));
CREATE TABLE IF NOT EXISTS crm_dialog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  direction TEXT NOT NULL,
  ref TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  ts TEXT NOT NULL,
  UNIQUE(id,direction,ref)
);
CREATE INDEX IF NOT EXISTS crm_dialog_person_seq ON crm_dialog(id,seq DESC);
CREATE TABLE IF NOT EXISTS crm_events (
  id TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS crm_user_media (
  id TEXT NOT NULL, ref TEXT NOT NULL, file_id TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(id,ref)
);
