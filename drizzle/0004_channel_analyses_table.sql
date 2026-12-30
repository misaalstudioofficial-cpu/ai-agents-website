CREATE TABLE analyses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_name TEXT NOT NULL,
  input TEXT NOT NULL,
  data_json TEXT NOT NULL,
  insights_json TEXT NOT NULL,
  muse_command TEXT NOT NULL,
  access_token TEXT NOT NULL DEFAULT '',
  fetched_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
