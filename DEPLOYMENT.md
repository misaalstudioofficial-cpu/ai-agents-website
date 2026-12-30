# Deployment checklist — AI Agents Website

For the website team publishing this site online. The app was built and
verified on the Muse space platform; this checklist covers everything
needed to self-host it at $0. Work top to bottom.

## 0. Ground rules (do not skip)

- [ ] **$0 budget** — free tiers only; get owner approval before anything paid.
- [ ] **Secrets server-side only.** YouTube API key stays in the Cloudflare
      Worker. LLM key stays in server env. Nothing secret in this repo, in
      client code, or in the browser. `.env` is gitignored — keep it that way.
- [ ] Keep the honest product guardrails: no guaranteed views/monetisation,
      genuine viewers only, estimates labelled, AI-voice originality
      warning, residence-vs-target-country split, Coming Soon services stay
      honest placeholders.
- [ ] Do not add any owner channel names/branding to the public site.

## 1. Choose hosting (free tier)

- [ ] A host that runs a long-lived **Node or Bun server** (static-only
      hosting such as GitHub Pages will NOT work on its own).
- [ ] Confirm the free tier allows outbound HTTPS to
      `channel-analyzer.misaalstudioofficial.workers.dev` and to the LLM API.
- [ ] Confirm request timeouts allow ~120s for plan generation (or stream/
      poll — the client loader already shows progress steps).

## 2. Replace the Muse platform SDK (`@hatch/space-sdk`)

The code imports these platform pieces; shim or refactor each one:

- [ ] `defineAction` / `ActionsModule` / `Ctx` (`server/src/actions.ts`)
      → plain async handler functions + an HTTP router. The client POSTs
      `{action, args}` to `./actions` and expects the typed JSON response
      (see `client/src/api.ts`). Keep action names and arg/response shapes:
      `generatePlan`, `listPlans`, `deletePlan`, `analyzeChannel`,
      `listAnalyses`, `deleteAnalysis`. Validate args with the existing
      zod schemas.
- [ ] `ctx.db<typeof schema>()` → Drizzle client bound to your database
      (step 3).
- [ ] `ctx.inference.complete(prompt, {schema, timeout_secs: 120})`
      → LLM API call with structured/JSON-schema output (step 4). Two call
      sites: plan generation and channel insights. Keep the deterministic
      fallbacks and the `used_fallback` flagging.
- [ ] `ctx.blobs.put/getUrl` (thumbnail copies) → object storage / disk,
      or hotlink the YouTube thumbnail URLs returned by the Worker.
- [ ] `ctx.invalidateQueries()` → no-op or your own cache invalidation.
- [ ] Client: `createActionClient`, `spaceQueryClient`,
      `SafeAreaTopScrim`, `actionFields` macro → plain `fetch` wrapper +
      TanStack Query `QueryClient` + remove/replace the scrim and macro.

## 3. Database

- [ ] Provision SQLite (file) or any SQL DB Drizzle supports. Schema is
      SQLite-dialect (`server/src/schema.ts`); port types if you switch.
- [ ] Apply migrations in order: `drizzle/0001_initial.sql` …
      `drizzle/0006_trend_cache_and_plan_trend_evidence.sql`
      (see `drizzle/meta/_journal.json`).
- [ ] Tables: `plans`, `analyses`, `trend_cache`, `usage_events`.
- [ ] Start with an **empty** database — do not import any saved visitor
      data from the Muse space.
- [ ] Set `DATABASE_URL` (or file path) in server env (see `.env.example`).

## 4. LLM API (plan + insight generation)

- [ ] Create a free-tier key — suggested $0 option: **Groq**
      (https://console.groq.com). Any provider with JSON/structured output
      works.
- [ ] Put the key in server env only (`LLM_API_KEY`, `LLM_MODEL`).
- [ ] Verify structured output matches the zod schemas in `actions.ts`
      (`planContentSchema`, `insightsSchema`); invalid output must fall
      through to the existing deterministic fallback, never crash.
- [ ] Respect the provider's free-tier rate limits; the app's own daily
      caps (60 plans/day global) already keep usage low.

## 5. Cloudflare Worker dependency (YouTube data)

- [ ] Confirm both endpoints respond (contracts in
      `docs/WORKER-ENDPOINTS.md`):
      - `GET /analyze?channel=@YouTubeCreators`
      - `GET /trends?q=AI%20tools&region=GB&lang=en`
- [ ] If the Worker ever needs recreating, follow
      `docs/WORKER-ENDPOINTS.md` — YouTube key as Worker env var
      `YOUTUBE_API_KEY`, never in this repo.
- [ ] Point `ANALYZER_URL` / `TRENDS_URL` in `server/src/actions.ts` at
      the Worker (or move them to env: `WORKER_ANALYZE_URL`,
      `WORKER_TRENDS_URL`).
- [ ] Remember YouTube Data API quota: search is expensive (~100 units).
      The app's caches (trends 24h, analyses 6h) and daily caps exist to
      protect it — do not remove them.

## 6. Build & run

```bash
bun install
bun run typecheck
bun run build        # server bundle + client bundle
# then start your server entrypoint serving client/dist + /actions
```

- [ ] Serve the built client (`client/dist`) and the actions endpoint from
      the same origin (client calls `./actions` relatively).
- [ ] HTTPS on the public domain (required for a trustworthy public site).

## 7. Pre-launch verification (all must pass)

- [ ] Fresh visitor (incognito): landing explains the service, no saved
      plans/analyses visible, no owner channels, no example channel.
- [ ] New-channel flow: Saudi-residence → UK+USA target, English AI-tools
      plan shows real **Live trend evidence** with working video links.
- [ ] Existing-channel flow: one link/handle → live stats, Health Score,
      top videos; bare handle without `@` works.
- [ ] Invalid link / unknown channel → friendly plain-English error.
- [ ] Impossible inputs (1h/week, 14 videos, income in 3 months) → low
      Plan Strength Score with honest tips.
- [ ] Repeat analysis within 6h serves cache; daily-limit message appears
      when caps are hit (test with lowered caps in staging).
- [ ] Saved result reopens only in the same browser; another browser sees
      nothing.
- [ ] Mobile + desktop layout, no console errors.
- [ ] Secret scan of the deployed client bundle: no API keys anywhere.

## 8. After launch

- [ ] Monitor free-tier quotas (YouTube via Worker, LLM provider, host).
- [ ] Keep global caps (60 plans / 120 analyses per day) unless the owner
      approves raising them — they are the quota protection.
- [ ] Lead Finder and SEO services are future phases; keep Coming Soon
      honest until built (Lead Finder needs stricter limits: public
      business contacts only, no spam, human sends outreach).
