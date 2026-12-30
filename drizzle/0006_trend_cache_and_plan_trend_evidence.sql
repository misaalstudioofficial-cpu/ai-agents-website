ALTER TABLE plans ADD COLUMN trend_json text NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE trend_cache (
  id integer PRIMARY KEY AUTOINCREMENT,
  cache_key text NOT NULL UNIQUE,
  query text NOT NULL,
  region text NOT NULL,
  lang text NOT NULL,
  data_json text NOT NULL,
  fetched_at integer NOT NULL
);
