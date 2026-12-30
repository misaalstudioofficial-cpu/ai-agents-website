ALTER TABLE plans ADD COLUMN answers_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE plans ADD COLUMN used_fallback INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE analyses ADD COLUMN channel_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE analyses ADD COLUMN used_fallback INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visitor_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX usage_events_kind_time_idx ON usage_events (kind, created_at);
--> statement-breakpoint
CREATE INDEX analyses_channel_key_idx ON analyses (channel_key, fetched_at);
--> statement-breakpoint
CREATE INDEX plans_answers_hash_idx ON plans (answers_hash, created_at);
