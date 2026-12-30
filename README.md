# AI Agents Website

A public website where a visitor submits a requirement and AI agents prepare
the result. The first live service is the **YouTube Channel Planner**;
Lead Finder and SEO Audit are shown as "Coming Soon" (honest placeholders,
no fake functionality).

**Budget rule: $0.** Free tiers only. No paid services without owner approval.

## What it does

### 1. Start a new YouTube channel
Visitor answers a short form (interest or "suggest for me", language,
**country of residence** — kept separate from **target audience countries**,
face / faceless-own-voice / faceless-AI-voice, weekly time, videos per week,
target and timeframe). The server then:

- runs **one live trend search** for the interest in the first target
  country/language (via the Cloudflare Worker `/trends` endpoint, cached
  24 hours),
- generates 3 niche options citing that real trend evidence, a recommended
  video format and posting rhythm, a month-by-month plan, first 10 video
  ideas, a first-week checklist,
- shows a **Plan Strength Score** (0–100, transparent breakdown — a
  readiness estimate from the visitor's answers, never a guarantee),
- produces a copy-paste **Muse command** the visitor pastes into their own
  Muse assistant for channel setup, video creation and performance
  tracking (there is no direct website-to-Muse connection).

### 2. Grow my existing channel
Visitor pastes **only** a channel link or `@handle` (bare handles without
`@` also work). The server fetches live public stats via the Worker
`/analyze` endpoint and returns: subscribers/views/videos/median views with
fetched time, a **Channel Health Score** with breakdown and fix-first tips,
milestone bars (1,000 subscribers, next 100,000 views — estimates labelled;
public views are kept separate from qualified monetisation metrics),
"beat your best video" challenge, top videos with thumbnails, what's
working, next 5 video ideas, comparable vs. bigger channels to learn from,
a Muse growth command, downloadable report, and refresh.

Results are saved privately per visitor (random access token kept in the
visitor's browser). No login, no passwords, no personal data.

### Guardrails built into the product
- Genuine human viewers only — no fake views, bots or artificial engagement.
- No guaranteed views, subscribers or monetisation; estimates are labelled.
- AI-voice plans carry an originality warning (reused/low-effort content
  can be refused monetisation).
- Residence country is used only for channel-country/monetisation/payment
  setup guidance and must be the visitor's real residence; research, topics
  and posting times target the audience countries.
- If trend research or model generation fails, the site still returns a
  result with an honest on-page note (deterministic fallback, flagged).

## Architecture

| Part | Location | Notes |
|---|---|---|
| Client | `client/` | React 19 + Tailwind CSS 4, single-page app (`client/src/App.tsx`), typed RPC client in `client/src/api.ts` |
| Server | `server/src/actions.ts` | All business logic as typed actions: `generatePlan`, `listPlans`, `deletePlan`, `analyzeChannel`, `listAnalyses`, `deleteAnalysis` |
| DB schema | `server/src/schema.ts` | Drizzle ORM, SQLite dialect |
| Migrations | `drizzle/0001…0006_*.sql` | Apply in order |
| Platform config | `space.json`, `package.json` | Built for the Muse space platform (see "Publishing online") |

### Database tables
- `plans` — generated channel plans (answers, plan JSON, Muse command,
  private `access_token`, dedupe `answers_hash`, trend evidence JSON,
  fallback flag).
- `analyses` — channel analyses (live data JSON, insights JSON, Muse
  command, `access_token`, `channel_key` for cache lookup, `fetched_at`).
- `trend_cache` — one row per normalized `query+region+lang`, reused 24h.
- `usage_events` — one row per fresh plan/analysis for daily quota
  protection (`visitor_key` is a hash of a random per-browser ID).

### Quota protection (already implemented)
- Per visitor per day: **5 fresh plans, 10 fresh analyses**.
- Global per day: **60 plans, 120 fresh analyses** (protects free quotas;
  late visitors get a friendly "come back tomorrow" message).
- Channel analyses cached **6 hours**; refresh cooldown **30 minutes**.
- Trend results cached **24 hours**; identical plan submissions deduped.
- Cached/deduped results don't count against limits and are cloned under a
  fresh private token.

### External dependency: Cloudflare Worker
Live YouTube data comes from the owner's existing Worker — the YouTube Data
API key lives **only** there (env var `YOUTUBE_API_KEY`), never in this
repo or the browser:

- `GET https://channel-analyzer.misaalstudioofficial.workers.dev/analyze?channel=<link|@handle>`
- `GET https://channel-analyzer.misaalstudioofficial.workers.dev/trends?q=<interest>&region=<GB>&lang=<en>`

Full request/response contracts and how to recreate the Worker:
[`docs/WORKER-ENDPOINTS.md`](docs/WORKER-ENDPOINTS.md).

## Run locally (as built, Muse space platform)

Requires [Bun](https://bun.sh) 1.3+.

```bash
bun install
bun run typecheck   # tsc --noEmit for client and server
bun run build       # build:server (bun build) + build:client (client/build.mjs)
```

Note: `package.json` depends on `@hatch/space-sdk` via a local file path
(`file:/opt/hatch/skills/spaces/ts-runtime/dist/space-sdk.tgz`) — that SDK
provides `defineAction`, `ctx.db()`, `ctx.blobs`, `ctx.inference.complete()`
and the client RPC/query plumbing. Outside the Muse platform that package
is not available, which is exactly what the self-hosting work below replaces.

## Publishing online (read this before deploying)

This app was built and verified on the **Muse space platform**, which
provides the server runtime, SQLite database, blob storage (thumbnails),
and the LLM call (`ctx.inference.complete`) used for plan/insight
generation. **GitHub Pages alone cannot run it** — Pages is static hosting
only (no server, no database).

To self-host, the website team must provide:

1. **A Node/Bun server host** (free tier is fine) serving the built client
   and exposing the actions as HTTP endpoints (the client POSTs
   `{action, args}` to `./actions` — see `client/src/api.ts`).
2. **A SQL database** (SQLite file is enough at this scale) with the
   `drizzle/` migrations applied, replacing `ctx.db()`.
3. **Blob/file storage** for copied thumbnails, replacing `ctx.blobs`
   (or hotlink YouTube thumbnail URLs instead — simpler, check licensing/
   reliability trade-off).
4. **An LLM API** replacing `ctx.inference.complete(prompt, {schema})`
   (structured JSON output, 120s timeout). $0 option: **Groq free tier**
   with a server-side-only key. The deterministic fallbacks in
   `actions.ts` already cover LLM failure — keep them.
5. **Keep the YouTube API key only in the Cloudflare Worker** (see
   `docs/WORKER-ENDPOINTS.md`). Never put it in this repo, the client, or
   browser code. Same rule for the LLM key: server-side env only.
6. A small adapter layer for the `@hatch/space-sdk` imports
   (`defineAction`, `Ctx`, `createActionClient`, `spaceQueryClient`,
   `SafeAreaTopScrim`, `actionFields` macro) — either shim them or refactor
   to plain fetch + React Query.

Step-by-step checklist: [`DEPLOYMENT.md`](DEPLOYMENT.md).
Environment variables: [`.env.example`](.env.example) (placeholders only).

## Repo contents

```
client/            React client (src/App.tsx is the whole UI)
server/src/        actions.ts (all server logic), schema.ts (DB schema)
drizzle/           SQL migrations 0001–0006 + meta/_journal.json
docs/              WORKER-ENDPOINTS.md (Worker API contracts)
package.json       scripts: typecheck, build, build:server, build:client
space.json         Muse space platform config (reference)
README.md          this file
DEPLOYMENT.md      self-hosting checklist for the website team
.env.example       placeholder env names only — never commit real values
```

Not included (by design): `node_modules`, build outputs, databases, blobs,
saved visitor data, caches, audit logs, any `.env` or secrets.
