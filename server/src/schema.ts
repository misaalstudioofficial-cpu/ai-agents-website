import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const plans = sqliteTable("plans", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  headline: text("headline").notNull(),
  answersJson: text("answers_json").notNull(),
  planJson: text("plan_json").notNull(),
  museCommand: text("muse_command").notNull(),
  accessToken: text("access_token").notNull().default(""),
  answersHash: text("answers_hash").notNull().default(""),
  trendJson: text("trend_json").notNull().default(""),
  usedFallback: integer("used_fallback").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const analyses = sqliteTable("analyses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  channelName: text("channel_name").notNull(),
  input: text("input").notNull(),
  dataJson: text("data_json").notNull(),
  insightsJson: text("insights_json").notNull(),
  museCommand: text("muse_command").notNull(),
  accessToken: text("access_token").notNull().default(""),
  channelKey: text("channel_key").notNull().default(""),
  usedFallback: integer("used_fallback").notNull().default(0),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Live trend evidence cache: one row per normalized query+region+lang,
// reused for 24 hours so repeat plans never re-spend YouTube search quota.
export const trendCache = sqliteTable("trend_cache", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  cacheKey: text("cache_key").notNull().unique(),
  query: text("query").notNull(),
  region: text("region").notNull(),
  lang: text("lang").notNull(),
  dataJson: text("data_json").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});

// One row per fresh (non-cached) plan generation / channel analysis, used
// only for daily quota protection. visitor_key is a hash of a random
// per-browser ID — no login, no personal data.
export const usageEvents = sqliteTable("usage_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  visitorKey: text("visitor_key").notNull(),
  kind: text("kind", { enum: ["plan", "analysis"] }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
