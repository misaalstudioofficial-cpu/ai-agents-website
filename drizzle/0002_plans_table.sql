DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  headline TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  muse_command TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
