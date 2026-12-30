# Cloudflare Worker endpoints

The website gets all live YouTube data from the owner's existing Cloudflare
Worker. The YouTube Data API key lives **only** in that Worker as the env
variable `YOUTUBE_API_KEY` — it is not in this repo, must never be added
to this repo or to browser code, and its value is intentionally not
documented here.

Base URL: `https://channel-analyzer.misaalstudioofficial.workers.dev`

Both endpoints return JSON with CORS headers
(`Access-Control-Allow-Origin: *`, `Content-Type: application/json`).
The same Worker also powers the owner's other dashboards via `/analyze` —
do not break that contract.

---

## GET /analyze — live channel analysis

Used by the "Grow my existing channel" flow
(`ANALYZER_URL` in `server/src/actions.ts`).

### Request

```
GET /analyze?channel=<url-encoded channel link or @handle>
```

Examples: `channel=%40mkbhd`,
`channel=https%3A%2F%2Fwww.youtube.com%2F%40mkbhd`

### Response (200)

```json
{
  "channel": "Channel Name",
  "subs": 21500000,
  "total_views": 5987912805,
  "video_count": 1877,
  "median_views": 6301494,
  "top_videos": [
    {
      "title": "Video title",
      "views": 28377444,
      "published": "2026-09-10",
      "thumbnail": "https://i.ytimg.com/vi/<id>/hqdefault.jpg",
      "likes": 366523
    }
  ],
  "competitors": [
    {
      "channel": "Similar Channel",
      "subs": 23200000,
      "total_views": 9580392688,
      "video_count": 1955,
      "avg_views_per_video": 4900457
    }
  ],
  "next_100k": {
    "gap": 0,
    "videos_at_median": 0,
    "videos_if_3x_median": 0
  }
}
```

Field notes (as consumed by `server/src/actions.ts` — check the code for
the exact mapping, key names may be transformed there):

- `subs`, `total_views`, `video_count`, `median_views` — public stats.
  Public views are **not** qualified monetisation metrics.
- `top_videos` — up to 5, with thumbnail URLs the server copies to blob
  storage (only `ytimg`/`ggpht` hosts are fetched).
- `competitors` — may be empty; the website splits these into comparable
  "channels like yours" vs. honestly labelled "bigger channels to learn
  from" with size multiples.
- `next_100k.gap` — views remaining to the next 100,000-view milestone;
  `videos_at_median` / `videos_if_3x_median` are labelled estimates.

### Errors

- Unknown/invalid channel → JSON error body; the website maps it to a
  friendly "couldn't find that channel" message.
- The website validates input shape before calling (link or `@handle`;
  bare handles get `@` added; video URLs are rejected with guidance).

---

## GET /trends — live trend research

Used by the new-channel planner: one search per fresh plan, aimed at the
visitor's first **target** country/language, cached 24 hours in the
website database (`trend_cache` table) so repeat topics never re-spend
YouTube search quota. (`TRENDS_URL` in `server/src/actions.ts`.)

### Request

```
GET /trends?q=<url-encoded interest>&region=<ISO country code>&lang=<language code>
```

- `q` — required, e.g. `AI%20tools%20for%20office%20work`
- `region` — optional ISO 3166-1 alpha-2, e.g. `GB`, `US`, `PK`, `SA`
- `lang` — optional ISO 639-1, e.g. `en`, `ur`, `ar`

### Response (200)

```json
{
  "query": "AI tools for office work",
  "region": "GB",
  "lang": "en",
  "fetchedAt": "2026-12-30T12:35:42.086Z",
  "videos": [
    {
      "title": "Video title",
      "channel": "Channel Name",
      "views": 7324341,
      "published": "2026-12-10",
      "thumbnail": "https://i.ytimg.com/vi/<id>/hqdefault.jpg",
      "videoId": "EGV79NQS7O0",
      "url": "https://www.youtube.com/watch?v=EGV79NQS7O0"
    }
  ]
}
```

- Up to 10 videos, sorted by `views` descending.
- The website shows these as "Live trend evidence" (thumbnail, title,
  channel, views, date, clickable link) plus pattern takeaways, and feeds
  them into plan generation so niches cite real evidence. It never invents
  trend numbers.
- Known limitation: YouTube search relevance occasionally includes an
  off-topic high-view video.

### Errors

- Missing/empty `q` → `400 {"error":"missing q parameter"}`.
- Upstream YouTube API error → `502 {"error":"..."}` (no key leakage).
- Website behaviour on any failure: plan still generates, with an honest
  "Live trend check was unavailable this time" note.

### How the /trends handler works (to recreate the Worker if needed)

Added to the existing Worker without touching `/analyze` logic, bindings
or variables. Routing: if `pathname === "/trends"`, handle as below;
otherwise existing behaviour.

1. Read `q` (required), `region`, `lang` (optional) from query params.
   Missing `q` → 400 JSON error with the shared CORS headers.
2. Call YouTube Data API v3 **search.list**:
   `part=snippet`, `type=video`, `order=viewCount`, `maxResults=10`,
   `publishedAfter` = 90 days ago (RFC 3339), `q` as given,
   `regionCode` only if `region` provided, `relevanceLanguage` only if
   `lang` provided, `key` from env `YOUTUBE_API_KEY`.
3. Call **videos.list** with `part=statistics,snippet` and the returned
   video IDs to get view counts.
4. Return `{query, region, lang, fetchedAt, videos:[{title, channel,
   views, published (YYYY-MM-DD), thumbnail, videoId, url}]}` sorted by
   views descending, same CORS/JSON headers as `/analyze`.
5. Upstream errors → `{"error": "..."}` with status 502, no key leakage.

Quota note: `search.list` costs ~100 YouTube quota units per call
(default project quota 10,000 units/day, shared with `/analyze` competitor
searches). That is why the website caches trends for 24 hours, runs only
one trend search per fresh plan, and caps plans at 60/day globally.
Do not remove those protections.
