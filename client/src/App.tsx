import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type PlanRecord = ApiResponse<typeof api, "listPlans">["plans"][number];
type GoalType = "new" | "grow";
type Presence = "face" | "faceless-own" | "faceless-ai";
// Saved plans from before this change may carry the older values.
type StoredPresence = Presence | "voice" | "faceless";

function presenceText(p: StoredPresence): string {
  switch (p) {
    case "face":
      return "Face on camera";
    case "faceless-own":
    case "voice":
      return "Faceless — my own voice";
    case "faceless-ai":
      return "Faceless — AI voice";
    case "faceless":
      return "Fully faceless";
  }
}

function realisticVideos(a: { hoursPerWeek: number }): number {
  return Math.max(1, Math.min(5, Math.floor(a.hoursPerWeek / 1.25)));
}
function isUnrealistic(a: { hoursPerWeek: number; videosPerWeek: number }): boolean {
  return a.hoursPerWeek / Math.max(1, a.videosPerWeek) < 0.75;
}

/* Random per-browser ID for daily quota protection. No login, no personal
   data — the server only stores a hash of it with a daily counter. */
const VISITOR_KEY = "ai-agents-visitor-id";
function visitorId(): string {
  try {
    let id = localStorage.getItem(VISITOR_KEY);
    if (!id || id.length < 16) {
      id = crypto.randomUUID() + crypto.randomUUID();
      localStorage.setItem(VISITOR_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

/* Never show raw server/validation errors to visitors. Our own plain
   messages pass through; anything technical becomes a friendly retry. */
function friendlyError(e: unknown, fallback: string): string {
  const msg = e instanceof Error ? e.message : "";
  if (
    msg &&
    msg.length < 400 &&
    !/zod|invalid_type|too_big|too_small|expected|undefined|null|stack|fetch failed|network|500|internal/i.test(msg)
  ) {
    return msg;
  }
  return fallback;
}

const AI_VOICE_NOTE =
  "You chose AI voice. That can work well — but write original scripts and add your own value, examples, and editing to every video. Reused or low-effort content can be refused monetisation, even with a good AI voice.";

/* ---------- Plan Strength Score (transparent, from the answers) ---------- */

type ScorePart = { label: string; points: number; max: number; why: string; tip: string };
type PlanScore = { total: number; band: string; parts: ScorePart[]; tips: string[] };

function computePlanScore(a: PlanRecord["answers"]): PlanScore {
  const parts: ScorePart[] = [];

  const words = a.interest.trim().split(/\s+/).filter(Boolean).length;
  const nichePoints = a.suggestForMe || words === 0 ? 9 : words >= 3 ? 18 : words === 2 ? 15 : 12;
  parts.push({
    label: "Niche clarity",
    points: nichePoints,
    max: 20,
    why:
      a.suggestForMe || words === 0
        ? "You asked us to suggest — a clear topic of your own scores higher."
        : words >= 3
          ? `“${a.interest.trim()}” is a specific topic viewers can understand.`
          : `“${a.interest.trim()}” is a start — a more specific topic scores higher.`,
    tip: "Pick ONE specific topic (for example “AI tools for small shops”, not just “tech”) and stay with it for your first 30 videos.",
  });

  const h = a.hoursPerWeek;
  const timePoints = h >= 15 ? 20 : h >= 10 ? 18 : h >= 7 ? 16 : h >= 5 ? 13 : h >= 3 ? 10 : h >= 2 ? 7 : 4;
  parts.push({
    label: "Weekly time",
    points: timePoints,
    max: 20,
    why: `About ${h} hour(s) a week to make and improve videos.`,
    tip: "Protect 2 more hours a week for scripting and thumbnails — small, regular time beats one big push.",
  });

  const v = a.videosPerWeek;
  const realistic = realisticVideos(a);
  const impossible = h / Math.max(1, v) < 0.75;
  let postPoints = v >= 10 ? 4 : v >= 7 ? 10 : v === 5 ? 19 : v === 4 ? 18 : v === 3 ? 16 : v === 2 ? 13 : 9;
  if (impossible) postPoints = Math.min(postPoints, 5);
  parts.push({
    label: "Posting consistency",
    points: postPoints,
    max: 20,
    why: impossible
      ? `${v} videos a week in ${h} hour(s) is not a rhythm you can keep — a plan you cannot keep scores low. Your plan uses about ${realistic} video(s) a week to start.`
      : v >= 7
        ? `${v} videos a week is a lot — quality and rest matter too.`
        : `${v} video(s) a week, every week, builds momentum.`,
    tip: impossible
      ? `Start with about ${realistic} good video(s) a week that fit your ${h} hour(s). Raise the number only when you have more time — a kept rhythm beats a broken promise.`
      : v >= 7
        ? "Try 4–5 strong videos a week instead of rushed ones — consistency you can keep scores higher."
        : "Add one more video a week when you can, or batch-record so you never miss a week.",
  });

  const hoursPerVideo = h / Math.max(1, v);
  let formatPoints =
    hoursPerVideo >= 2 ? 19 : hoursPerVideo >= 1.5 ? 17 : hoursPerVideo >= 1 ? 15 : hoursPerVideo >= 0.75 ? 12 : hoursPerVideo >= 0.5 ? 7 : hoursPerVideo >= 0.25 ? 4 : 2;
  if (hoursPerVideo >= 0.75 && (a.presence === "face" || a.presence === "faceless-own" || a.presence === "voice")) {
    formatPoints = Math.min(20, formatPoints + 1);
  }
  const minutesPerVideo = Math.round(hoursPerVideo * 60);
  parts.push({
    label: "Format fit",
    points: formatPoints,
    max: 20,
    why:
      hoursPerVideo < 0.75
        ? `${presenceText(a.presence)}, but only about ${minutesPerVideo} minutes per video (${v} videos in ${h} hour(s)). Idea, script, recording, editing, and thumbnail cannot fit in ${minutesPerVideo} minutes.`
        : `${presenceText(a.presence)}, with about ${hoursPerVideo.toFixed(1)} hour(s) available per video.`,
    tip:
      hoursPerVideo < 0.75
        ? `Give each video at least about an hour. With ${h} hour(s) a week, about ${realistic} video(s) a week is the honest starting rhythm in your plan.`
        : a.presence === "faceless-ai"
          ? "With AI voice, spend the saved time on original scripts, examples, and editing — that is what protects monetisation."
          : "Give each video enough time for a strong title, hook, and thumbnail — do not rush all three.",
  });

  const targetLower = a.target.toLowerCase();
  const hugeTarget =
    /100\s?k|100,?000|1\s?(m|million)|million|lakh|crore|full[- ]?time|income|salary|quit (my|the) job|rich|\$\s?\d|\d+\s?(dollars|usd|rupees|pkr)/.test(
      targetLower,
    );
  let targetPoints = a.timeframeMonths === 12 ? 16 : a.timeframeMonths === 6 ? 11 : 6;
  if (hugeTarget) targetPoints = Math.max(2, targetPoints - 7);
  if (hugeTarget && a.timeframeMonths === 3) targetPoints = 2;
  parts.push({
    label: "Target & timeframe",
    points: targetPoints,
    max: 20,
    why: hugeTarget
      ? `“${a.target}” in ${a.timeframeMonths} months is a very big jump for a beginner${a.timeframeMonths === 3 ? " — almost no new channel reaches that in 3 months, so this scores low on purpose" : ""}.`
      : `“${a.target}” in ${a.timeframeMonths} months gives the plan room to work.`,
    tip: hugeTarget
      ? "Keep the big dream as the long-term direction, but judge the first months on a milestone you control — for example 30 published videos and your first 1,000 subscribers."
      : "Keep the big dream, but set a first milestone you control — for example 30 published videos — and judge progress on that.",
  });

  const total = parts.reduce((sum, p) => sum + p.points, 0);
  const band =
    total >= 80
      ? "Excellent readiness"
      : total >= 65
        ? "Strong start"
        : total >= 50
          ? "Good foundation"
          : total >= 35
            ? "Getting started — fix the weak parts"
            : "Not realistic yet — adjust time, videos, or target";
  const tips = [...parts]
    .sort((x, y) => x.points / x.max - y.points / y.max)
    .slice(0, 3)
    .map((p) => p.tip);
  return { total, band, parts, tips };
}

const TOKEN_KEY = "ai-agents-plan-tokens";
const ANALYSIS_TOKEN_KEY = "ai-agents-analysis-tokens";
type StoredToken = { id: number; token: string };
function loadTokens(key: string = TOKEN_KEY): StoredToken[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is StoredToken =>
        typeof t === "object" && t !== null && typeof (t as StoredToken).id === "number" && typeof (t as StoredToken).token === "string",
    );
  } catch {
    return [];
  }
}
function saveTokens(tokens: StoredToken[], key: string = TOKEN_KEY) {
  try {
    localStorage.setItem(key, JSON.stringify(tokens.slice(0, 50)));
  } catch {
    // Storage unavailable: the plan still shows now and can be downloaded.
  }
}

const inputCls =
  "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const labelCls = "block text-sm font-semibold text-[var(--text)]";
const hintCls = "mt-1 text-sm text-[var(--dim)]";

function PlayIcon() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2" y="5" width="20" height="14" rx="4" fill="currentColor" opacity="0.16" />
      <path d="M10 8.8v6.4c0 .8.9 1.3 1.6.9l5-3.2c.6-.4.6-1.4 0-1.8l-5-3.2c-.7-.4-1.6.1-1.6.9Z" fill="currentColor" />
    </svg>
  );
}
function UsersIcon() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5S13.9 16 14.5 19" />
      <circle cx="17" cy="9" r="2.4" />
      <path d="M16.5 14.7c2.2.2 3.6 1.6 4 4" />
    </svg>
  );
}
function ChartIcon() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M4 4v15.5h16" />
      <path d="M8 15.5v-4M12 15.5V8M16 15.5v-6.5" />
    </svg>
  );
}

function ChoiceGroup<T extends string>({
  legend,
  hint,
  value,
  onChange,
  options,
}: {
  legend: string;
  hint?: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; sub?: string }[];
}) {
  return (
    <fieldset>
      <legend className={labelCls}>{legend}</legend>
      {hint ? <p className={hintCls}>{hint}</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((o) => {
          const active = o.value === value;
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(o.value)}
              className={`rounded-xl border px-4 py-2.5 text-left text-sm font-semibold transition-colors ${
                active
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
              }`}
            >
              {o.label}
              {o.sub ? (
                <span className={`block text-xs font-normal ${active ? "opacity-85" : "text-[var(--dim)]"}`}>{o.sub}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function SectionTitle({ children, sub }: { children: ReactNode; sub?: string }) {
  return (
    <div className="mt-10 mb-4">
      <h2 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[var(--text)]">{children}</h2>
      {sub ? <p className="mt-1 text-sm text-[var(--dim)]">{sub}</p> : null}
    </div>
  );
}

function ScoreMeter({
  score,
  title = "Your Plan Strength Score",
  intro,
}: {
  score: PlanScore;
  title?: string;
  intro?: ReactNode;
}) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setShown(score.total);
      return;
    }
    let raf = 0;
    let start: number | null = null;
    const tick = (now: number) => {
      if (start === null) start = now;
      const t = Math.max(0, Math.min(1, (now - start) / 1300));
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(Math.round(score.total * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score.total]);

  // Semicircle gauge: arc length for r=80 is PI*80.
  const arc = Math.PI * 80;
  const filled = arc * (shown / 100);
  const angle = Math.PI * (1 - shown / 100);
  const needleX = 100 + 62 * Math.cos(angle);
  const needleY = 100 - 62 * Math.sin(angle);

  return (
    <section aria-label={title} className="mt-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 md:p-6">
      <div className="grid items-center gap-5 md:grid-cols-[240px_1fr]">
        <div className="mx-auto w-full max-w-[260px] text-center">
          <svg viewBox="0 0 200 118" className="w-full" role="img" aria-label={`${title} ${score.total} out of 100 — ${score.band}`}>
            <path d="M 20 100 A 80 80 0 0 1 180 100" fill="none" stroke="var(--surface-2)" strokeWidth="16" strokeLinecap="round" />
            <path
              d="M 20 100 A 80 80 0 0 1 180 100"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="16"
              strokeLinecap="round"
              strokeDasharray={`${filled} ${arc}`}
            />
            <line x1="100" y1="100" x2={needleX} y2={needleY} stroke="var(--text)" strokeWidth="3.5" strokeLinecap="round" />
            <circle cx="100" cy="100" r="7" fill="var(--text)" />
            <text x="20" y="116" fontSize="11" fill="var(--dim)">0</text>
            <text x="168" y="116" fontSize="11" fill="var(--dim)">100</text>
          </svg>
          <p className="-mt-3 font-[family-name:var(--font-display)] text-5xl font-black text-[var(--text)]">
            {shown}
            <span className="text-xl font-bold text-[var(--dim)]"> / 100</span>
          </p>
          <p className="mt-1 font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--accent)]">{score.band}</p>
        </div>
        <div>
          <h2 className="font-[family-name:var(--font-display)] text-2xl font-extrabold tracking-tight text-[var(--text)]">
            {title}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            {intro ?? (
              <>
                Our channel readiness estimate from your answers — how clear, consistent, and realistic your starting plan
                is. It is <strong className="text-[var(--text)]">not a guarantee and not a success probability</strong>.
                Real results come from publishing and learning from genuine viewers.
              </>
            )}
          </p>
          <ul className="mt-4 space-y-3">
            {score.parts.map((part) => (
              <li key={part.label}>
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="font-semibold text-[var(--text)]">{part.label}</span>
                  <span className="font-bold text-[var(--text)]">
                    {part.points}
                    <span className="font-normal text-[var(--dim)]"> / {part.max}</span>
                  </span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]" aria-hidden="true">
                  <div
                    className="score-bar h-full rounded-full bg-[var(--accent)]"
                    style={{ width: `${(part.points / part.max) * 100}%` }}
                  />
                </div>
                <p className="mt-1 text-sm text-[var(--dim)]">{part.why}</p>
              </li>
            ))}
          </ul>
          <div className="mt-4 rounded-2xl bg-[var(--surface-2)] p-4">
            <p className="text-sm font-bold text-[var(--text)]">Raise your score</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-[var(--text)]">
              {score.tips.map((tip) => (
                <li key={tip}>{tip}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

function planLoaderSteps(targetCountry: string): string[] {
  return [
    "Reading your answers",
    `Searching live YouTube trends in ${targetCountry || "your target country"}`,
    "Choosing 3 niche options for you",
    "Matching the video type to your time",
    "Building your month-by-month plan",
    "Writing your first 10 video ideas",
    "Preparing your Muse command",
  ];
}

const ANALYSIS_LOADER_STEPS = [
  "Finding your channel",
  "Fetching live public stats from YouTube",
  "Studying your top videos",
  "Checking what's working on your channel",
  "Building your growth plan and next video ideas",
  "Preparing your Muse command",
];

function ProcessingLoader({
  steps = planLoaderSteps(""),
  sub = "Checking live trends, then building your plan. Please keep this page open.",
}: {
  steps?: string[];
  sub?: string;
}) {
  const [step, setStep] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = window.setInterval(() => {
      setStep((s) => Math.min(s + 1, steps.length - 1));
    }, 2800);
    return () => window.clearInterval(timer);
  }, [steps.length]);
  const progress = Math.round(((step + 0.6) / steps.length) * 100);

  return (
    <div
      ref={panelRef}
      role="status"
      aria-live="polite"
      aria-label="Your agents are working"
      className="rounded-3xl bg-[var(--ink-panel)] p-5 text-[var(--on-ink)] md:p-6"
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="loader-spinner shrink-0" />
        <div className="min-w-0">
          <p className="font-[family-name:var(--font-display)] text-lg font-extrabold">Your agents are working…</p>
          <p className="text-sm opacity-80">{sub}</p>
        </div>
        <span className="ml-auto font-[family-name:var(--font-display)] text-2xl font-black">{progress}%</span>
      </div>
      <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-white/15" aria-hidden="true">
        <div className="loader-bar h-full rounded-full bg-[var(--accent)]" style={{ width: `${progress}%` }} />
      </div>
      <ol className="mt-4 space-y-2.5">
        {steps.map((label, i) => {
          const done = i < step;
          const active = i === step;
          return (
            <li key={label} className={`flex items-center gap-3 text-sm ${done || active ? "" : "opacity-45"}`}>
              <span
                aria-hidden="true"
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  done ? "bg-[var(--accent)] text-[var(--on-accent)]" : active ? "border-2 border-[var(--accent)]" : "border-2 border-white/30"
                }`}
              >
                {done ? "✓" : active ? <span className="loader-dot" /> : i + 1}
              </span>
              <span className={active ? "font-bold" : ""}>
                {label}
                {active ? "…" : ""}
              </span>
              {done ? <span className="sr-only">(done)</span> : active ? <span className="sr-only">(in progress)</span> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function planToText(r: PlanRecord): string {
  const a = r.answers;
  const p = r.plan;
  const score = computePlanScore(a);
  const lines = [
    r.headline,
    "",
    p.summary,
    "",
    `Goal: ${a.goalType === "new" ? "Start a new channel" : "Grow existing channel"} | Language: ${a.language}`,
    `Country I live in: ${a.residenceCountry || "not stated"} | Countries I want viewers from: ${a.targetCountries.join(", ") || a.country}`,
    `Appearance: ${presenceText(a.presence)} | Time: ${a.hoursPerWeek} hour(s)/week | Videos you said: ${a.videosPerWeek}/week${isUnrealistic(a) ? ` | Realistic starting rhythm in this plan: about ${realisticVideos(a)}/week (${a.videosPerWeek} videos do not fit in ${a.hoursPerWeek} hour(s))` : ""} | Target: ${a.target} in ${a.timeframeMonths} months`,
    ...(r.usedFallback
      ? ["", "Note: our AI writer was unavailable, so this plan was built with our built-in starter template from your answers. It is still a usable starting plan — you can generate again later for a more tailored version."]
      : []),
    ...(a.presence === "faceless-ai" ? ["", AI_VOICE_NOTE] : []),
    "",
    `PLAN STRENGTH SCORE: ${score.total}/100 — ${score.band}`,
    "(Our readiness estimate from your answers, not a guarantee or a success probability.)",
    ...score.parts.map((part) => `- ${part.label}: ${part.points}/${part.max} — ${part.why}`),
    "Raise your score:",
    ...score.tips.map((t) => `- ${t}`),
    "",
    ...(r.trend && r.trend.status === "ok"
      ? [
          `LIVE TREND EVIDENCE — top recent videos for "${r.trend.query}", aimed at ${r.trend.regionLabel} (region ${r.trend.region}, language ${r.trend.lang}), fetched ${new Date(r.trend.fetchedAt).toLocaleString()}${r.trend.fromCache ? " (recent cached check)" : ""}`,
          ...r.trend.videos.map(
            (v, i) =>
              `${i + 1}. "${v.title}" by ${v.channel} — ${fmtNum(v.views)} views${v.published ? `, published ${v.published}` : ""}${v.url ? ` — ${v.url}` : ""}`,
          ),
          "Patterns:",
          ...r.trend.takeaways.map((t) => `- ${t}`),
          "",
        ]
      : r.trend
        ? [
            "LIVE TREND CHECK: unavailable this time — plan built from your answers. Research current trending videos for your topic before finalizing your niche.",
            "",
          ]
        : []),
    "3 NICHE OPTIONS",
    ...p.niches.flatMap((n, i) => [`${i + 1}. ${n.name}`, `   Why it fits: ${n.whyFits}`, `   Start with: ${n.firstAngle}`, `   Effort: ${n.effort}`]),
    "",
    "RECOMMENDED FORMAT",
    `${p.recommendedFormat.type} — ${p.recommendedFormat.why}`,
    `Posting rhythm: ${p.recommendedFormat.postingRhythm}`,
    "",
    "MONTH-BY-MONTH PLAN",
    ...p.monthlyPlan.flatMap((m) => [`${m.month}: ${m.focus}`, ...m.tasks.map((t) => `  - ${t}`)]),
    "",
    "FIRST 10 VIDEO IDEAS",
    ...p.firstVideos.map((v, i) => `${i + 1}. "${v.title}" (${v.format}) — Hook: ${v.hook}`),
    "",
    "FIRST WEEK CHECKLIST",
    ...p.firstWeekChecklist.map((c) => `- ${c}`),
    "",
    "COPY-PASTE MUSE COMMAND",
    r.museCommand,
    "",
    "Note: This starter plan combines your answers with the live trend evidence above (when available). It is not a guarantee of views, subscribers, or monetisation. Genuine viewers only.",
  ];
  return lines.join("\n");
}

function formatPublished(published: string): string {
  if (!published) return "";
  const t = Date.parse(published);
  if (Number.isNaN(t)) return published;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function TrendEvidenceSection({ record }: { record: PlanRecord }) {
  const trend = record.trend;
  if (!trend) {
    return (
      <p className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
        This saved plan was made before live trend research was added, so it has no trend evidence. Make a new plan to
        get a live trend check for your topic and target country.
      </p>
    );
  }
  if (trend.status !== "ok" || trend.videos.length === 0) {
    return (
      <p className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
        <strong>Live trend check was unavailable this time — plan built from your answers.</strong> Nothing is blocked:
        your niches and video ideas below still stand. Generate again later and we will retry the live check for{" "}
        {trend.regionLabel}.
      </p>
    );
  }
  const fetched = new Date(trend.fetchedAt);
  return (
    <>
      <SectionTitle
        sub={`Real top recent videos for “${trend.query}”, aimed at viewers in ${trend.regionLabel} (region ${trend.region}, language ${trend.lang}). Your niches and first videos below are shaped by this evidence.`}
      >
        Live trend evidence
      </SectionTitle>
      <p className="-mt-2 mb-4 text-sm text-[var(--dim)]">
        <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[var(--teal)] align-middle" aria-hidden="true" />
        Live public YouTube data · fetched{" "}
        {fetched.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} at{" "}
        {fetched.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
        {trend.fromCache ? " · recent cached check, reused to protect our free quota" : ""}
      </p>
      <ol className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        {trend.videos.map((v, i) => (
          <li key={`${v.videoId}-${i}`} className={`flex gap-3 p-4 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}>
            {v.thumbnailUrl ? (
              <img
                src={v.thumbnailUrl}
                alt={`Thumbnail of “${v.title}”`}
                className="h-[54px] w-24 shrink-0 rounded-lg object-cover"
                loading="lazy"
              />
            ) : (
              <span
                aria-hidden="true"
                className="flex h-[54px] w-24 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--dim)]"
              >
                {i + 1}
              </span>
            )}
            <div className="min-w-0">
              {v.url ? (
                <a
                  href={v.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-[var(--text)] underline decoration-[var(--border)] underline-offset-2"
                >
                  {v.title}
                </a>
              ) : (
                <p className="font-semibold text-[var(--text)]">{v.title}</p>
              )}
              <p className="mt-0.5 text-sm text-[var(--dim)]">
                {v.channel} · {fmtNum(v.views)} views
                {v.published ? ` · published ${formatPublished(v.published)}` : ""}
              </p>
            </div>
          </li>
        ))}
      </ol>
      {trend.takeaways.length > 0 ? (
        <div className="mt-4 rounded-2xl bg-[var(--surface-2)] p-5">
          <p className="font-bold text-[var(--text)]">What this evidence tells us</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-[var(--text)]">
            {trend.takeaways.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
            Learn from these topics, title styles, and hooks — never copy a video. Trends change, so re-check with
            your Muse every week.
          </p>
        </div>
      ) : null}
    </>
  );
}

function ResultView({ record, onBack }: { record: PlanRecord; onBack: () => void }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const a = record.answers;
  const p = record.plan;

  async function copyCommand() {
    setCopyError("");
    try {
      await navigator.clipboard.writeText(record.museCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = record.museCommand;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
      } else {
        setCopyError("Copy did not work here — press and hold the text below to copy it manually.");
      }
    }
  }

  function downloadPlan() {
    const blob = new Blob([planToText(record)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "youtube-channel-plan.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <button type="button" onClick={onBack} className="mt-5 text-sm font-semibold text-[var(--accent)]">
        ← Back to services
      </button>
      <p className="mt-4 text-sm font-bold tracking-wide text-[var(--accent)] uppercase">Your YouTube channel plan</p>
      <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl font-extrabold tracking-tight text-[var(--text)]">
        {record.headline}
      </h1>
      <p className="mt-3 text-base leading-relaxed text-[var(--text)]">{p.summary}</p>
      <div className="mt-4 flex flex-wrap gap-2 text-sm">
        {[
          a.goalType === "new" ? "New channel" : "Growing a channel",
          `${a.language} videos`,
          ...(a.residenceCountry ? [`Lives in ${a.residenceCountry}`] : []),
          `Viewers in ${a.targetCountries.join(", ") || a.country}`,
          presenceText(a.presence),
          isUnrealistic(a)
            ? `You said ${a.videosPerWeek} videos/week — plan starts at about ${realisticVideos(a)}/week`
            : `${a.videosPerWeek} video(s) / week`,
          `Target: ${a.target} · ${a.timeframeMonths} months`,
        ].map((chip) => (
          <span key={chip} className="rounded-full bg-[var(--surface-2)] px-3 py-1.5 font-medium text-[var(--text)]">
            {chip}
          </span>
        ))}
      </div>
      {record.usedFallback ? (
        <p className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
          <strong>Honest note:</strong> our AI writer was unavailable just now, so this plan was built with our
          built-in starter template from your answers. It is a usable starting plan — generate again later for a more
          tailored version.
        </p>
      ) : null}
      {a.presence === "faceless-ai" ? (
        <p className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
          <strong>AI voice note:</strong> {AI_VOICE_NOTE.replace("You chose AI voice. That can work well — but write", "Write")}
        </p>
      ) : null}
      <ScoreMeter score={computePlanScore(a)} />
      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={downloadPlan}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--text)]"
        >
          Download full plan (.txt)
        </button>
      </div>

      <TrendEvidenceSection record={record} />

      <SectionTitle sub="Pick ONE to start. You can test the others later — one clear topic grows faster than three mixed topics.">
        3 niche options for you
      </SectionTitle>
      <div className="grid gap-3 md:grid-cols-3">
        {p.niches.map((n, i) => (
          <article key={n.name} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <p className="font-[family-name:var(--font-display)] text-4xl font-black text-[var(--accent)]">{i + 1}</p>
            <h3 className="mt-2 text-lg font-bold text-[var(--text)]">{n.name}</h3>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
              <strong>Why it fits you:</strong> {n.whyFits}
            </p>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text)]">
              <strong>Start with:</strong> {n.firstAngle}
            </p>
            <p className="mt-3 text-sm text-[var(--dim)]">{n.effort}</p>
          </article>
        ))}
      </div>

      <SectionTitle>Best video type for your time</SectionTitle>
      <div className="rounded-2xl bg-[var(--ink-panel)] p-5 text-[var(--on-ink)] md:p-6">
        <p className="font-[family-name:var(--font-display)] text-xl font-extrabold">{p.recommendedFormat.type}</p>
        <p className="mt-2 leading-relaxed opacity-90">{p.recommendedFormat.why}</p>
        <p className="mt-3 leading-relaxed">
          <strong>Posting rhythm:</strong> {p.recommendedFormat.postingRhythm}
        </p>
      </div>

      <SectionTitle sub="A realistic pace for a beginner. If a month goes badly, repeat it — do not quit over one slow month.">
        Your {a.timeframeMonths}-month plan
      </SectionTitle>
      <ol className="space-y-0">
        {p.monthlyPlan.map((m, i) => (
          <li key={m.month} className="relative flex gap-4 pb-6 last:pb-0">
            {i < p.monthlyPlan.length - 1 ? (
              <span aria-hidden="true" className="absolute top-10 left-[19px] h-[calc(100%-40px)] w-0.5 bg-[var(--border)]" />
            ) : null}
            <span className="z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] font-[family-name:var(--font-display)] text-sm font-extrabold text-[var(--on-accent)]">
              {i + 1}
            </span>
            <div className="min-w-0 pt-1">
              <h3 className="font-bold text-[var(--text)]">
                {m.month} — {m.focus}
              </h3>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-[var(--text)]">
                {m.tasks.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>

      <SectionTitle sub="Publish these first, in this order. Judge them after 10 videos, not after 1.">
        Your first 10 video ideas
      </SectionTitle>
      <ol className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        {p.firstVideos.map((v, i) => (
          <li key={v.title} className={`flex gap-3 p-4 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}>
            <span className="font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--dim)]">{i + 1}</span>
            <div className="min-w-0">
              <p className="font-semibold text-[var(--text)]">{v.title}</p>
              <p className="mt-0.5 text-sm text-[var(--dim)]">
                {v.format} · Opening hook: {v.hook}
              </p>
            </div>
          </li>
        ))}
      </ol>

      <SectionTitle>Your first week</SectionTitle>
      <ul className="space-y-2">
        {p.firstWeekChecklist.map((c) => (
          <li key={c} className="flex gap-3 rounded-xl bg-[var(--surface)] p-3.5 text-sm text-[var(--text)]">
            <span aria-hidden="true" className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 border-[var(--accent)] text-xs font-bold text-[var(--accent)]">
              ✓
            </span>
            {c}
          </li>
        ))}
      </ul>

      <SectionTitle sub="Copy this into your own Muse. It sets up your channel plan, helps you make each video, and tracks your real numbers every week.">
        Copy-paste Muse command
      </SectionTitle>
      <div className="overflow-hidden rounded-2xl bg-[var(--ink-panel)] text-[var(--on-ink)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/15 px-5 py-3">
          <p className="text-sm font-semibold">Paste this as your first message to Muse</p>
          <button
            type="button"
            onClick={copyCommand}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--on-accent)]"
          >
            {copied ? "Copied ✓" : "Copy command"}
          </button>
        </div>
        {copyError ? <p className="px-5 pt-3 text-sm text-amber-300">{copyError}</p> : null}
        <pre className="max-h-96 overflow-auto px-5 py-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap">{record.museCommand}</pre>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
        Honest note: this is a copy-paste prompt, not a direct connection. This website cannot create your YouTube channel or
        publish videos for you — that needs your own account and your approval. Your Muse will guide you step by step.
      </p>

      <div className="mt-8 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm leading-relaxed text-[var(--text)]">
        <p className="font-bold">Please read this before you start</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">
          <li>Your starter plan combines your answers with a live trend check: real top recent videos for your topic, aimed at your first target country, fetched when you generated the plan (recent checks are cached for a day to protect our free quota). If that check was unavailable, the plan says so plainly above.</li>
          <li>This is a plan, not a guarantee. Nobody can promise views, subscribers, or monetisation.</li>
          <li>Genuine viewers only — no fake views, bots, or bought engagement. They harm channels and break YouTube rules.</li>
          <li>Your plan is saved below under “Saved plans” in this browser, privately — other visitors cannot see it. Download it too, to keep a copy anywhere.</li>
        </ul>
      </div>
    </div>
  );
}

/* ---------- Live channel analysis (Grow my existing channel) ---------- */

type AnalysisRecord = ApiResponse<typeof api, "listAnalyses">["analyses"][number];

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}
function fmtCompact(n: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

/* Channel Health Score: transparent, computed only from the live public
   numbers returned for this channel. Four parts, 25 points each. */
function computeHealthScore(r: AnalysisRecord): PlanScore {
  const parts: ScorePart[] = [];
  const best = r.topVideos[0];
  const topSum = r.topVideos.reduce((s, v) => s + v.views, 0);

  const ratio = best && best.views > 0 ? r.medianViews / best.views : 0;
  const consistencyPoints =
    r.videoCount === 0 ? 0 : ratio >= 0.5 ? 25 : ratio >= 0.35 ? 21 : ratio >= 0.25 ? 17 : ratio >= 0.15 ? 13 : ratio >= 0.08 ? 9 : 5;
  parts.push({
    label: "Consistent views",
    points: consistencyPoints,
    max: 25,
    why:
      r.videoCount === 0
        ? "No public videos yet, so there is nothing to measure."
        : `A typical video gets ${fmtNum(r.medianViews)} views; your best got ${fmtNum(best?.views ?? 0)}. The closer typical is to best, the healthier the channel.`,
    tip: "Make more videos like your proven winners — same topic area, similar title style — so a typical video performs closer to your best.",
  });

  const subsPer1k = r.totalViews > 0 ? (r.subs / r.totalViews) * 1000 : 0;
  const conversionPoints =
    r.totalViews === 0 ? 0 : subsPer1k >= 15 ? 25 : subsPer1k >= 10 ? 22 : subsPer1k >= 6 ? 19 : subsPer1k >= 3 ? 15 : subsPer1k >= 1.5 ? 11 : subsPer1k >= 0.5 ? 7 : 4;
  parts.push({
    label: "Viewers becoming subscribers",
    points: conversionPoints,
    max: 25,
    why: `${subsPer1k.toFixed(1)} subscribers for every 1,000 public views (${fmtNum(r.subs)} subscribers, ${fmtNum(r.totalViews)} views).`,
    tip: "Give viewers a reason to subscribe: a clear topic promise, a start-here video, and one honest subscribe reminder in each video.",
  });

  const libraryPoints =
    r.videoCount >= 200 ? 25 : r.videoCount >= 100 ? 22 : r.videoCount >= 50 ? 19 : r.videoCount >= 25 ? 16 : r.videoCount >= 10 ? 12 : r.videoCount >= 5 ? 8 : r.videoCount >= 1 ? 5 : 0;
  parts.push({
    label: "Video library",
    points: libraryPoints,
    max: 25,
    why: `${fmtNum(r.videoCount)} public video(s). A bigger library gives YouTube more chances to recommend you.`,
    tip: "Publish on a rhythm you can keep every week. A growing library of on-topic videos beats one perfect video.",
  });

  const share = best && topSum > 0 ? best.views / topSum : 1;
  const spreadPoints =
    r.topVideos.length < 2 ? 6 : share <= 0.3 ? 25 : share <= 0.4 ? 21 : share <= 0.5 ? 17 : share <= 0.65 ? 12 : 7;
  parts.push({
    label: "Not depending on one video",
    points: spreadPoints,
    max: 25,
    why:
      r.topVideos.length < 2
        ? "Too few top videos to measure yet — publish more so one video does not carry the channel."
        : `Your best video is ${Math.round(share * 100)}% of your top ${r.topVideos.length} videos' views. Spread-out success is safer than one hit.`,
    tip: "Turn your best video into a small series: Part 2, common mistakes, beginner version. Several strong videos protect the channel.",
  });

  const total = parts.reduce((sum, p) => sum + p.points, 0);
  const band =
    total >= 80 ? "Very healthy channel" : total >= 65 ? "Healthy, keep pushing" : total >= 50 ? "Growing — fix the weak spots" : "Early stage — build the base";
  const tips = [...parts]
    .sort((x, y) => x.points / x.max - y.points / y.max)
    .slice(0, 3)
    .map((p) => p.tip);
  return { total, band, parts, tips };
}

function analysisToText(r: AnalysisRecord): string {
  const score = computeHealthScore(r);
  const lines = [
    `${r.channelName} — live channel analysis`,
    `Live public YouTube data fetched ${new Date(r.fetchedAt).toLocaleString()}`,
    "",
    r.insights.summary,
    "",
    `Subscribers: ${fmtNum(r.subs)} | Total public views: ${fmtNum(r.totalViews)} | Public videos: ${fmtNum(r.videoCount)} | Median views per video: ${fmtNum(r.medianViews)}`,
    "",
    `CHANNEL HEALTH SCORE: ${score.total}/100 — ${score.band}`,
    "(Our estimate from your live public numbers, not a guarantee or a success probability.)",
    ...score.parts.map((p) => `- ${p.label}: ${p.points}/${p.max} — ${p.why}`),
    "Fix first:",
    ...score.tips.map((t) => `- ${t}`),
    "",
    "TOP VIDEOS",
    ...r.topVideos.map(
      (v, i) => `${i + 1}. "${v.title}" — ${fmtNum(v.views)} views, ${fmtNum(v.likes)} likes${v.published ? `, published ${v.published}` : ""}`,
    ),
    "",
    "WHAT'S WORKING",
    ...r.insights.whatsWorking.map((w) => `- ${w}`),
    "",
    ...(r.usedFallback
      ? ["Note: our AI writer was unavailable, so the what's-working points and video ideas were built with our built-in template from your channel's own live numbers.", ""]
      : []),
    "NEXT 5 VIDEO IDEAS",
    ...r.insights.nextVideos.map((v, i) => `${i + 1}. "${v.title}" (${v.format}) — ${v.why}`),
    "",
    "COPY-PASTE MUSE COMMAND",
    r.museCommand,
    "",
    "Note: Public views are not qualified monetisation metrics — YouTube Studio's Earn tab is the real source. Estimates are not guarantees. Genuine viewers only.",
  ];
  return lines.join("\n");
}

function MilestoneBar({
  label,
  detail,
  percent,
  done,
}: {
  label: string;
  detail: string;
  percent: number;
  done?: boolean;
}) {
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold text-[var(--text)]">
          {label} {done ? <span className="text-[var(--teal)]">✓</span> : null}
        </p>
        <p className="text-sm text-[var(--dim)]">{detail}</p>
      </div>
      <div
        className="mt-1.5 h-3 overflow-hidden rounded-full bg-[var(--surface-2)]"
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(Math.min(100, Math.max(0, percent)))}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="score-bar h-full rounded-full"
          style={{ width: `${Math.min(100, Math.max(2, percent))}%`, background: done ? "var(--teal)" : "var(--accent)" }}
        />
      </div>
    </div>
  );
}

function AnalysisResultView({
  record,
  onBack,
  onRefresh,
  refreshing,
  refreshError,
}: {
  record: AnalysisRecord;
  onBack: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  refreshError: string;
}) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");
  const r = record;
  const best = r.topVideos[0];
  const fetched = new Date(r.fetchedAt);

  async function copyCommand() {
    setCopyError("");
    try {
      await navigator.clipboard.writeText(r.museCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = r.museCommand;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2500);
      } else {
        setCopyError("Copy did not work here — press and hold the text below to copy it manually.");
      }
    }
  }

  function downloadReport() {
    const blob = new Blob([analysisToText(r)], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "channel-growth-report.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  const subMilestones = [1000, 10000, 100000, 1000000, 10000000];
  const nextSubMilestone = subMilestones.find((m) => r.subs < m);
  const prevSubMilestone = nextSubMilestone
    ? (subMilestones[subMilestones.indexOf(nextSubMilestone) - 1] ?? 0)
    : 0;
  const subPercent = nextSubMilestone
    ? ((r.subs - prevSubMilestone) / (nextSubMilestone - prevSubMilestone)) * 100
    : 100;
  const viewsGap = r.next100k.gap;
  const viewsPercent = viewsGap > 0 ? ((100000 - viewsGap) / 100000) * 100 : 100;

  return (
    <div>
      <button type="button" onClick={onBack} className="mt-5 text-sm font-semibold text-[var(--accent)]">
        ← Back to services
      </button>
      <p className="mt-4 text-sm font-bold tracking-wide text-[var(--accent)] uppercase">Live channel analysis</p>
      <h1 className="mt-1 font-[family-name:var(--font-display)] text-3xl font-extrabold tracking-tight text-[var(--text)]">
        {r.channelName}
      </h1>
      <p className="mt-2 text-sm text-[var(--dim)]">
        <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[var(--teal)] align-middle" aria-hidden="true" />
        Live public YouTube data · fetched{" "}
        {fetched.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} at{" "}
        {fetched.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
      </p>
      <p className="mt-3 text-base leading-relaxed text-[var(--text)]">{r.insights.summary}</p>
      {r.fromCache && r.cacheNotice ? (
        <p className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
          <strong>Recent result:</strong> {r.cacheNotice}
        </p>
      ) : null}
      {r.usedFallback ? (
        <p className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
          <strong>Honest note:</strong> our AI writer was unavailable just now, so the what's-working points and next
          video ideas were built with our built-in template from your channel's own live numbers above. The stats
          themselves are live and real.
        </p>
      ) : null}
      {r.videoCount < 5 ? (
        <p className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
          <strong>Early channel:</strong> with {fmtNum(r.videoCount)} public video(s), the data is still small. Treat this
          report as a starting direction — publish consistently, then analyze again to see real patterns.
        </p>
      ) : null}

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: "Subscribers", value: fmtCompact(r.subs), exact: fmtNum(r.subs) },
          { label: "Total views", value: fmtCompact(r.totalViews), exact: fmtNum(r.totalViews) },
          { label: "Public videos", value: fmtCompact(r.videoCount), exact: fmtNum(r.videoCount) },
          { label: "Typical video views", value: fmtCompact(r.medianViews), exact: `median ${fmtNum(r.medianViews)}` },
        ].map((s) => (
          <div key={s.label} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="font-[family-name:var(--font-display)] text-3xl font-black text-[var(--text)]">{s.value}</p>
            <p className="mt-1 text-sm font-semibold text-[var(--text)]">{s.label}</p>
            <p className="text-xs text-[var(--dim)]">{s.exact}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
          className="rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--on-accent)] disabled:opacity-60"
        >
          {refreshing ? "Fetching live data…" : "↻ Refresh live data"}
        </button>
        <button
          type="button"
          onClick={downloadReport}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--text)]"
        >
          Download full report (.txt)
        </button>
        <button
          type="button"
          onClick={onBack}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--text)]"
        >
          Analyze another channel
        </button>
      </div>
      {refreshError ? (
        <p role="alert" className="mt-3 rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-semibold text-[var(--accent)]">
          {refreshError} Showing the data fetched at {fetched.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.
        </p>
      ) : null}
      {refreshing ? (
        <div className="mt-4">
          <ProcessingLoader steps={ANALYSIS_LOADER_STEPS} sub="Fetching fresh live public data for your channel. Please keep this page open." />
        </div>
      ) : null}

      <ScoreMeter
        score={computeHealthScore(r)}
        title="Your Channel Health Score"
        intro={
          <>
            Our health estimate from your channel's live public numbers — consistent views, subscribers per 1,000 views,
            library size, and not depending on one video (25 points each). It is{" "}
            <strong className="text-[var(--text)]">not a guarantee and not a success probability</strong>.
          </>
        }
      />

      <SectionTitle sub="Estimates from your public numbers — a direction to aim at, never a promise.">
        Your next milestones
      </SectionTitle>
      <div className="space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        {nextSubMilestone ? (
          <MilestoneBar
            label={`Subscribers: ${fmtNum(r.subs)} of ${fmtNum(nextSubMilestone)}`}
            detail={`${fmtNum(nextSubMilestone - r.subs)} to go${nextSubMilestone === 1000 ? " — the 1,000-subscriber monetisation milestone" : ""}`}
            percent={subPercent}
          />
        ) : (
          <MilestoneBar label={`Subscribers: ${fmtNum(r.subs)}`} detail="Past 10,000,000 — incredible" percent={100} done />
        )}
        {r.subs >= 1000 && nextSubMilestone ? (
          <p className="-mt-2 text-sm text-[var(--teal)]">✓ Already past 1,000 subscribers. Next milestone above.</p>
        ) : null}
        {viewsGap > 0 ? (
          <>
            <MilestoneBar
              label={`Next 100,000 total views: ${fmtNum(viewsGap)} to go`}
              detail={`${fmtNum(r.totalViews)} total public views so far`}
              percent={viewsPercent}
            />
            <p className="-mt-2 text-sm leading-relaxed text-[var(--dim)]">
              Estimate: at your typical {fmtNum(r.medianViews)} views per video, that is about{" "}
              <strong className="text-[var(--text)]">{fmtNum(r.next100k.videosAtMedian)} more video(s)</strong>
              {r.next100k.videosIf3xMedian > 0 ? (
                <>
                  {" "}— or about <strong className="text-[var(--text)]">{fmtNum(r.next100k.videosIf3xMedian)} video(s)</strong> if
                  your new videos perform 3× your typical video, like your winners do.
                </>
              ) : (
                "."
              )}
            </p>
          </>
        ) : (
          <MilestoneBar
            label={`Total views: ${fmtNum(r.totalViews)}`}
            detail="Already past 100,000 public views ✓"
            percent={100}
            done
          />
        )}
        <p className="text-sm leading-relaxed text-[var(--dim)]">
          Honest note: public views and subscribers are not the same as qualified monetisation metrics. YouTube Studio's
          Earn tab is the real source for monetisation progress.
        </p>
      </div>

      {best ? (
        <>
          <SectionTitle>Beat your best video — your challenge</SectionTitle>
          <div className="rounded-3xl bg-[var(--accent)] p-5 text-[var(--on-accent)] md:p-6">
            <p className="text-sm font-bold tracking-wide uppercase opacity-90">Your current champion</p>
            <p className="mt-2 font-[family-name:var(--font-display)] text-2xl font-extrabold">“{best.title}”</p>
            <p className="mt-1 text-lg opacity-95">
              {fmtNum(best.views)} views{r.medianViews > 0 ? ` — ${(best.views / r.medianViews).toFixed(1)}× your typical video` : ""}
            </p>
            <p className="mt-3 leading-relaxed opacity-95">
              Your challenge: publish a follow-up on this topic — Part 2, the mistakes version, or the beginner version —
              and honestly try to beat {fmtNum(best.views)} views. Your Muse command below includes this challenge.
            </p>
          </div>
        </>
      ) : null}

      <SectionTitle sub="Your proven winners. Make more like these — same topic area, similar title style.">
        Your top videos
      </SectionTitle>
      {r.topVideos.length === 0 ? (
        <p className="rounded-2xl bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
          No public videos found yet. Publish your first videos, then analyze again — your top videos will appear here.
        </p>
      ) : (
        <ol className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
          {r.topVideos.map((v, i) => (
            <li key={`${v.title}-${i}`} className={`flex gap-3 p-4 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}>
              {v.thumbnailUrl ? (
                <img
                  src={v.thumbnailUrl}
                  alt={`Thumbnail of “${v.title}”`}
                  className="h-[54px] w-24 shrink-0 rounded-lg object-cover"
                  loading="lazy"
                />
              ) : (
                <span aria-hidden="true" className="flex h-[54px] w-24 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--dim)]">
                  {i + 1}
                </span>
              )}
              <div className="min-w-0">
                <p className="font-semibold text-[var(--text)]">{v.title}</p>
                <p className="mt-0.5 text-sm text-[var(--dim)]">
                  {fmtNum(v.views)} views · {fmtNum(v.likes)} likes
                  {v.published ? ` · ${v.published}` : ""}
                  {r.medianViews > 0 && v.views >= r.medianViews * 2 ? (
                    <span className="font-semibold text-[var(--teal)]"> · {(v.views / r.medianViews).toFixed(1)}× typical</span>
                  ) : null}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}

      <SectionTitle sub="Real patterns from your own top titles and numbers — not generic advice.">
        What's working on your channel
      </SectionTitle>
      <ul className="space-y-2">
        {r.insights.whatsWorking.map((w) => (
          <li key={w} className="flex gap-3 rounded-xl bg-[var(--surface)] p-4 text-sm leading-relaxed text-[var(--text)]">
            <span aria-hidden="true" className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--teal)] text-xs font-bold text-white">
              ✓
            </span>
            {w}
          </li>
        ))}
      </ul>

      <SectionTitle sub="Built on your top-performing topics. Publish these next, then judge against your typical video.">
        Your next 5 video ideas
      </SectionTitle>
      <ol className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        {r.insights.nextVideos.map((v, i) => (
          <li key={v.title} className={`flex gap-3 p-4 ${i > 0 ? "border-t border-[var(--border)]" : ""}`}>
            <span className="font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--accent)]">{i + 1}</span>
            <div className="min-w-0">
              <p className="font-semibold text-[var(--text)]">{v.title}</p>
              <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">
                {v.format} · {v.why}
              </p>
            </div>
          </li>
        ))}
      </ol>

      {(() => {
        // Comparable size only counts as "like yours" (within about 5x your
        // subscribers). Much bigger channels are labelled honestly as
        // bigger channels to learn from — never as peers.
        const peers = r.competitors.filter((c) => c.subs <= Math.max(1000, r.subs * 5) && c.subs >= r.subs / 5);
        const bigger = r.competitors.filter((c) => c.subs > Math.max(1000, r.subs * 5));
        const smaller = r.competitors.filter((c) => !peers.includes(c) && !bigger.includes(c));
        const card = (c: (typeof r.competitors)[number]) => (
          <li key={c.channel} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <p className="font-bold text-[var(--text)]">{c.channel}</p>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              {fmtCompact(c.subs)} subscribers · {fmtCompact(c.totalViews)} views
              <br />
              {fmtNum(c.videoCount)} videos · about {fmtCompact(c.avgViewsPerVideo)} views per video
              {r.subs > 0 && c.subs > r.subs * 5 ? (
                <>
                  <br />
                  About {Math.round(c.subs / Math.max(1, r.subs))}× your subscriber count — study their topics and
                  titles, do not compare your numbers to theirs.
                </>
              ) : null}
            </p>
          </li>
        );
        return (
          <>
            {peers.length > 0 ? (
              <>
                <SectionTitle sub="Channels at a similar size to yours, found in live public data. Study what their viewers love — then make your own version, never a copy.">
                  Channels like yours
                </SectionTitle>
                <ul className="grid gap-3 md:grid-cols-3">{peers.map(card)}</ul>
              </>
            ) : null}
            {smaller.length > 0 ? (
              <>
                <SectionTitle sub="These channels are smaller than yours today. Their topics may still give you ideas, but you are ahead of them on size.">
                  Smaller channels in your topic
                </SectionTitle>
                <ul className="grid gap-3 md:grid-cols-3">{smaller.map(card)}</ul>
              </>
            ) : null}
            {bigger.length > 0 ? (
              <>
                <SectionTitle
                  sub={
                    peers.length > 0
                      ? "These are much bigger than your channel today. Learn from their topics, titles, and thumbnails — their numbers are not a fair comparison for you yet."
                      : "We did not find channels at your size in this topic, so here are bigger channels to learn from. They are much bigger than your channel today — study their topics and titles, do not compare your numbers to theirs."
                  }
                >
                  Bigger channels in your topic to learn from
                </SectionTitle>
                <ul className="grid gap-3 md:grid-cols-3">{bigger.map(card)}</ul>
              </>
            ) : null}
          </>
        );
      })()}

      <SectionTitle sub="Copy this into your own Muse. It tracks your real numbers every week and helps you make the next videos.">
        Copy-paste Muse command
      </SectionTitle>
      <div className="overflow-hidden rounded-2xl bg-[var(--ink-panel)] text-[var(--on-ink)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/15 px-5 py-3">
          <p className="text-sm font-semibold">Paste this as your first message to Muse</p>
          <button
            type="button"
            onClick={copyCommand}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-bold text-[var(--on-accent)]"
          >
            {copied ? "Copied ✓" : "Copy command"}
          </button>
        </div>
        {copyError ? <p className="px-5 pt-3 text-sm text-amber-300">{copyError}</p> : null}
        <pre className="max-h-96 overflow-auto px-5 py-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap">{r.museCommand}</pre>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
        Honest note: this is a copy-paste prompt, not a direct connection. This website cannot publish or change anything
        on your channel — that needs your own account and your approval. Your Muse will guide you step by step.
      </p>

      <div className="mt-8 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm leading-relaxed text-[var(--text)]">
        <p className="font-bold">Please read this before you act</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">
          <li>This analysis uses live public YouTube data only — no login, no password, no private analytics.</li>
          <li>Scores and milestone estimates are guides, not guarantees. Nobody can promise views, subscribers, or monetisation.</li>
          <li>Genuine viewers only — no fake views, bots, or bought engagement. They harm channels and break YouTube rules.</li>
          <li>Your analysis is saved below under “Saved channel analyses” in this browser, privately — other visitors cannot see it. Download it too, to keep a copy anywhere.</li>
        </ul>
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<PlanRecord | null>(null);
  const [selectedAnalysis, setSelectedAnalysis] = useState<AnalysisRecord | null>(null);
  const [analyzeInput, setAnalyzeInput] = useState("");
  const [analyzeError, setAnalyzeError] = useState("");
  const [refreshError, setRefreshError] = useState("");

  const [goalType, setGoalType] = useState<GoalType>("new");
  const [interest, setInterest] = useState("");
  const [suggestForMe, setSuggestForMe] = useState(false);
  const [language, setLanguage] = useState("");
  const [residenceCountry, setResidenceCountry] = useState("");
  const [targetCountries, setTargetCountries] = useState<string[]>([]);
  const [customTarget, setCustomTarget] = useState("");
  const [presence, setPresence] = useState<Presence>("faceless-own");
  const [hoursPerWeek, setHoursPerWeek] = useState(5);
  const [videosPerWeek, setVideosPerWeek] = useState(3);
  const [target, setTarget] = useState("");
  const [timeframeMonths, setTimeframeMonths] = useState<3 | 6 | 12>(12);
  const [fieldError, setFieldError] = useState("");
  const [formError, setFormError] = useState("");

  const [tokens, setTokens] = useState<StoredToken[]>(loadTokens);
  const saved = useQuery({
    queryKey: ["plans", tokens.map((t) => t.id).join(",")],
    queryFn: () => api.listPlans({ tokens: tokens.map((t) => t.token), limit: 20 }),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["plans"] });

  const generate = useMutation({
    mutationFn: (targets: string[]) =>
      api.generatePlan({
        goalType,
        interest: interest.trim(),
        suggestForMe,
        language: language.trim(),
        country: targets.join(", "),
        residenceCountry: residenceCountry.trim(),
        targetCountries: targets,
        presence,
        hoursPerWeek,
        videosPerWeek,
        target: target.trim(),
        timeframeMonths,
        channelLink: "",
        visitorId: visitorId(),
      }),
    onSuccess: ({ plan, accessToken }) => {
      setTokens((prev) => {
        const next = [{ id: plan.id, token: accessToken }, ...prev.filter((t) => t.id !== plan.id)];
        saveTokens(next);
        return next;
      });
      setSelectedAnalysis(null);
      setSelected(plan);
      window.scrollTo({ top: 0 });
    },
    onError: (e) =>
      setFormError(friendlyError(e, "Something went wrong making your plan. Please check your answers and try again.")),
    onSettled: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: number) => {
      const token = tokens.find((t) => t.id === id)?.token ?? "";
      return api.deletePlan({ id, token });
    },
    onSuccess: (_data, id) => {
      setTokens((prev) => {
        const next = prev.filter((t) => t.id !== id);
        saveTokens(next);
        return next;
      });
      if (selected?.id === id) setSelected(null);
    },
    onError: () => {},
    onSettled: invalidate,
  });

  const [analysisTokens, setAnalysisTokens] = useState<StoredToken[]>(() => loadTokens(ANALYSIS_TOKEN_KEY));
  const savedAnalyses = useQuery({
    queryKey: ["analyses", analysisTokens.map((t) => t.id).join(",")],
    queryFn: () => api.listAnalyses({ tokens: analysisTokens.map((t) => t.token), limit: 20 }),
  });
  const invalidateAnalyses = () => queryClient.invalidateQueries({ queryKey: ["analyses"] });

  const removeAnalysis = useMutation({
    mutationFn: (id: number) => {
      const token = analysisTokens.find((t) => t.id === id)?.token ?? "";
      return api.deleteAnalysis({ id, token });
    },
    onSuccess: (_data, id) => {
      setAnalysisTokens((prev) => {
        const next = prev.filter((t) => t.id !== id);
        saveTokens(next, ANALYSIS_TOKEN_KEY);
        return next;
      });
      if (selectedAnalysis?.id === id) setSelectedAnalysis(null);
    },
    onError: () => {},
    onSettled: invalidateAnalyses,
  });

  const analyze = useMutation({
    mutationFn: (vars: { input: string; replaceId?: number }) =>
      api.analyzeChannel({
        channelInput: vars.input,
        visitorId: visitorId(),
        forceRefresh: Boolean(vars.replaceId),
      }),
    onSuccess: ({ analysis, accessToken }, vars) => {
      setAnalysisTokens((prev) => {
        const next = [
          { id: analysis.id, token: accessToken },
          ...prev.filter((t) => t.id !== analysis.id && t.id !== vars.replaceId),
        ];
        saveTokens(next, ANALYSIS_TOKEN_KEY);
        return next;
      });
      if (vars.replaceId && vars.replaceId !== analysis.id) {
        const oldToken = analysisTokens.find((t) => t.id === vars.replaceId)?.token;
        if (oldToken) {
          api.deleteAnalysis({ id: vars.replaceId, token: oldToken }).catch(() => {});
        }
      }
      setAnalyzeError("");
      setRefreshError("");
      setSelected(null);
      setSelectedAnalysis(analysis);
      window.scrollTo({ top: 0 });
    },
    onError: (e, vars) => {
      const message = friendlyError(e, "Live analysis could not finish just now. Please try again in a minute.");
      if (vars.replaceId) {
        setRefreshError(message);
      } else {
        setAnalyzeError(message);
      }
    },
    onSettled: invalidateAnalyses,
  });

  function submitAnalyze(e: FormEvent) {
    e.preventDefault();
    const input = analyzeInput.trim();
    if (!input) {
      setAnalyzeError("Paste your channel link or handle first — for example youtube.com/@yourchannel, or just yourchannel with no @.");
      return;
    }
    setAnalyzeError("");
    setSelectedAnalysis(null);
    analyze.mutate({ input });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setFormError("");
    if (interest.trim().length > 200) {
      setFieldError("Keep your interest short — a few words is enough (200 characters at most).");
      return;
    }
    if (!suggestForMe && !interest.trim()) {
      setFieldError("Tell us your interest or skill — or tick “I don't know, suggest for me”.");
      return;
    }
    if (!language.trim()) {
      setFieldError("Tell us the language of your videos, for example Urdu or English.");
      return;
    }
    if (!residenceCountry.trim()) {
      setFieldError("Tell us which country you live in — your real country of residence.");
      return;
    }
    // Include a typed-but-not-added custom country.
    const pending = customTarget.trim();
    const targets = pending && !targetCountries.some((c) => c.toLowerCase() === pending.toLowerCase())
      ? [...targetCountries, pending]
      : targetCountries;
    if (targets.length === 0) {
      setFieldError("Choose at least one country you want viewers from, for example UK and USA.");
      return;
    }
    if (targets.length > 10) {
      setFieldError("Choose at most 10 countries you want viewers from — start with your most important ones, and remove the rest.");
      return;
    }
    if (!target.trim()) {
      setFieldError("Tell us your target, for example: monetisation, or 10,000 subscribers.");
      return;
    }
    if (targets !== targetCountries) setTargetCountries(targets);
    setCustomTarget("");
    setFieldError("");
    generate.mutate(targets);
  }

  function scrollToForm() {
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-5xl px-4 pb-16 md:px-6">
        {/* Top strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-5">
          <p className="font-[family-name:var(--font-display)] text-lg font-black tracking-tight text-[var(--text)]">
            AI Agents<span className="text-[var(--accent)]">.</span>
          </p>
          <p className="rounded-full bg-[var(--surface-2)] px-3 py-1 text-xs font-bold tracking-wide text-[var(--text)] uppercase">
            Free · No login needed
          </p>
        </div>

        {selectedAnalysis ? (
          <AnalysisResultView
            record={selectedAnalysis}
            onBack={() => {
              setSelectedAnalysis(null);
              setRefreshError("");
            }}
            onRefresh={() => {
              setRefreshError("");
              analyze.mutate({ input: selectedAnalysis.input, replaceId: selectedAnalysis.id });
            }}
            refreshing={analyze.isPending}
            refreshError={refreshError}
          />
        ) : selected ? (
          <ResultView record={selected} onBack={() => setSelected(null)} />
        ) : (
          <>
            {/* Hero */}
            <header className="pt-8 md:pt-12">
              <h1 className="max-w-3xl font-[family-name:var(--font-display)] text-4xl leading-[1.05] font-black tracking-tight text-[var(--text)] md:text-5xl">
                Tell us your goal.
                <br />
                Our AI agents prepare your plan.
              </h1>
              <p className="mt-4 max-w-2xl text-lg leading-relaxed text-[var(--dim)]">
                AI Agents helps you plan and grow a YouTube channel. <strong className="text-[var(--text)]">Starting new?</strong>{" "}
                Answer a few simple questions and get niches, a month-by-month plan, and your first 10 video ideas,
                shaped by live trend research in the country you want viewers from.{" "}
                <strong className="text-[var(--text)]">Already have a channel?</strong> Paste one link and get a live
                analysis of your public stats and top videos. Free, no login, no password.
              </p>
              <p className="mt-4 max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
                <strong>What is open today:</strong> the YouTube Channel Planner below works now. Lead Finder and SEO
                Quick Audit are coming soon — they are not open yet, so there is nothing to fill in for them. No plan
                can guarantee views, subscribers, or monetisation, and we work for genuine viewers only — never fake
                views or bots.
              </p>
            </header>

            {/* Three doors */}
            <section aria-label="Services" className="mt-8 grid gap-3 md:grid-cols-3">
              <article className="rounded-3xl bg-[var(--accent)] p-6 text-[var(--on-accent)] md:col-span-1">
                <div className="flex items-start justify-between">
                  <PlayIcon />
                  <span className="rounded-full bg-white/20 px-2.5 py-1 text-xs font-bold tracking-wide uppercase">Live now</span>
                </div>
                <h2 className="mt-4 font-[family-name:var(--font-display)] text-2xl font-extrabold">YouTube Channel Planner</h2>
                <p className="mt-2 leading-relaxed opacity-95">
                  Already have a channel? Just paste your link — live analysis, Channel Health Score, top videos, next
                  milestones, and your next 5 video ideas. Starting new? Answer a few questions and we check live
                  trends in your target country, then give you niches, a month-by-month plan, and your first 10 video
                  ideas.
                </p>
                <button
                  type="button"
                  onClick={scrollToForm}
                  className="mt-5 w-full rounded-xl bg-white px-4 py-3 font-bold text-[var(--accent-dark)]"
                >
                  Start my channel plan →
                </button>
              </article>

              <article className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6">
                <div className="flex items-start justify-between text-[var(--teal)]">
                  <UsersIcon />
                  <span className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
                    Coming soon
                  </span>
                </div>
                <h2 className="mt-4 font-[family-name:var(--font-display)] text-2xl font-extrabold text-[var(--text)]">Lead Finder</h2>
                <p className="mt-2 leading-relaxed text-[var(--dim)]">
                  Tell us what you sell, which business type, and which city. Our agents will find and rank real businesses
                  that need you — public business contacts only, every lead with evidence. You approve and send outreach
                  yourself.
                </p>
                <p className="mt-5 text-sm font-semibold text-[var(--dim)]">Not open yet — we are adding it after the YouTube planner.</p>
              </article>

              <article className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6">
                <div className="flex items-start justify-between text-[var(--amber)]">
                  <ChartIcon />
                  <span className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
                    Coming soon
                  </span>
                </div>
                <h2 className="mt-4 font-[family-name:var(--font-display)] text-2xl font-extrabold text-[var(--text)]">SEO Quick Audit</h2>
                <p className="mt-2 leading-relaxed text-[var(--dim)]">
                  Paste your website link. Our agents will check your public pages and give you a clear list of problems,
                  each with evidence, plus a handover note your developer can act on.
                </p>
                <p className="mt-5 text-sm font-semibold text-[var(--dim)]">Not open yet — read-only checks, no changes to your site.</p>
              </article>
            </section>

            {/* How it works */}
            <SectionTitle sub="Three simple steps. You stay in control — nothing is published or changed on your channel by this website.">
              How it works
            </SectionTitle>
            <section aria-label="How it works" className="grid gap-3 md:grid-cols-3">
              {[
                ["1", "Paste a link, or answer questions", "Existing channel? Just paste your channel link or handle. New channel? Answer a few simple questions in plain words."],
                ["2", "Agents research and prepare your result", "Live public stats and top videos for existing channels; live trend evidence, niches, and a month-by-month plan for new ones."],
                ["3", "Download it, and use it with your Muse", "Keep a copy of your result, then paste one ready command into your own Muse for step-by-step help making each video."],
              ].map(([num, title, sub]) => (
                <div key={num} className="flex gap-3 rounded-2xl bg-[var(--surface)] p-4">
                  <span className="font-[family-name:var(--font-display)] text-3xl font-black text-[var(--accent)]">{num}</span>
                  <div>
                    <p className="font-bold text-[var(--text)]">{title}</p>
                    <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{sub}</p>
                  </div>
                </div>
              ))}
            </section>

            {/* Planner form */}
            <div ref={formRef} className="scroll-mt-6">
              <SectionTitle
                sub={
                  goalType === "grow"
                    ? "One link is enough — we do the rest live. Nothing here needs a login or password."
                    : "Answer honestly — your plan is only as good as your answers. Nothing here needs a login or password."
                }
              >
                YouTube Channel Planner
              </SectionTitle>
              <form noValidate onSubmit={goalType === "grow" ? submitAnalyze : submit} className="space-y-6 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 md:p-7">
                <ChoiceGroup
                  legend="What do you want?"
                  value={goalType}
                  onChange={(v) => {
                    setGoalType(v);
                    setFieldError("");
                    setFormError("");
                    setAnalyzeError("");
                  }}
                  options={[
                    { value: "new", label: "Start a new channel", sub: "Answer a few questions, get a starter plan" },
                    { value: "grow", label: "Grow my existing channel", sub: "Just paste your link — live analysis" },
                  ]}
                />

                {goalType === "grow" ? (
                  <div>
                    <label htmlFor="analyzeInput" className={labelCls}>
                      Your channel link or handle
                    </label>
                    <p className={hintCls}>
                      That's all we need — a full link, an @handle, or just your handle with no @ all work. We fetch
                      your live public stats, study your top videos, and build your growth report. No login, never a
                      password. Free limit: 10 fresh live analyses per visitor per day; recent results reopen free.
                    </p>
                    <input
                      id="analyzeInput"
                      {...FIELDS.analyzeChannel.channelInput}
                      className={`${inputCls} mt-2`}
                      value={analyzeInput}
                      onChange={(e) => setAnalyzeInput(e.target.value)}
                      placeholder="youtube.com/@yourchannel — or just yourchannel"
                      inputMode="url"
                      autoComplete="off"
                    />
                    {analyzeError ? (
                      <p role="alert" className="mt-3 rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-semibold text-[var(--accent)]">
                        {analyzeError}
                      </p>
                    ) : null}
                    <button
                      type="submit"
                      disabled={analyze.isPending}
                      className="mt-4 w-full rounded-2xl bg-[var(--accent)] px-5 py-4 font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--on-accent)] disabled:opacity-60"
                    >
                      {analyze.isPending ? "Analyzing your channel live…" : "Analyze my channel — live"}
                    </button>
                    {analyze.isPending ? (
                      <div className="mt-4">
                        <ProcessingLoader
                          steps={ANALYSIS_LOADER_STEPS}
                          sub="Fetching live public data for your channel. Please keep this page open."
                        />
                      </div>
                    ) : (
                      <p className="mt-3 text-center text-sm text-[var(--dim)]">
                        Free live analysis of public data. Scores and estimates are guides, not guarantees.
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                <div>
                  <label htmlFor="interest" className={labelCls}>
                    Your interest or skill
                  </label>
                  <p className={hintCls}>
                    For example: cooking, mobile repair, English teaching, football, home science. A few words is
                    enough{interest.length > 150 ? ` (${interest.length}/200 characters)` : ""}.
                  </p>
                  <input
                    id="interest"
                    {...FIELDS.generatePlan.interest}
                    className={`${inputCls} mt-2`}
                    value={interest}
                    onChange={(e) => setInterest(e.target.value)}
                    disabled={suggestForMe}
                    placeholder="What do you enjoy or know well?"
                  />
                  <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-sm font-medium text-[var(--text)]">
                    <input
                      type="checkbox"
                      checked={suggestForMe}
                      onChange={(e) => setSuggestForMe(e.target.checked)}
                      className="h-5 w-5 accent-[var(--accent)]"
                    />
                    I don't know — suggest for me
                  </label>
                </div>

                <div className="grid gap-5 md:grid-cols-2">
                  <div>
                    <label htmlFor="language" className={labelCls}>
                      Language of your videos
                    </label>
                    <input
                      id="language"
                    {...FIELDS.generatePlan.language}
                      className={`${inputCls} mt-2`}
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                      placeholder="For example: Urdu"
                    />
                  </div>
                  <div>
                    <label htmlFor="residenceCountry" className={labelCls}>
                      Which country do you live in?
                    </label>
                    <p className={hintCls}>
                      Your real country of residence — used only for channel country, monetisation, and payment setup
                      guidance.
                    </p>
                    <input
                      id="residenceCountry"
                      {...FIELDS.generatePlan.residenceCountry}
                      className={`${inputCls} mt-2`}
                      value={residenceCountry}
                      onChange={(e) => setResidenceCountry(e.target.value)}
                      placeholder="For example: Saudi Arabia"
                    />
                  </div>
                </div>

                <fieldset>
                  <legend className={labelCls}>Which countries do you want viewers from?</legend>
                  <p className={hintCls}>
                    Pick one or more, up to 10. Your topics, language style, and posting times will be aimed at these
                    viewers — they can be different from where you live.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {["USA", "United Kingdom", "Canada", "Australia", "Saudi Arabia", "UAE", "Pakistan", "India"].map(
                      (c) => {
                        const active = targetCountries.includes(c);
                        return (
                          <button
                            key={c}
                            type="button"
                            aria-pressed={active}
                            aria-label={`Viewers from ${c}`}
                            onClick={() => {
                              if (!active && targetCountries.length >= 10) {
                                setFieldError("Choose at most 10 countries you want viewers from — remove one first to add another.");
                                return;
                              }
                              setFieldError("");
                              setTargetCountries((prev) => (active ? prev.filter((x) => x !== c) : [...prev, c]));
                            }}
                            className={`rounded-full border px-4 py-2 text-sm font-semibold transition-colors ${
                              active
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
                            }`}
                          >
                            {active ? "✓ " : ""}
                            {c}
                          </button>
                        );
                      },
                    )}
                  </div>
                  {targetCountries.filter(
                    (c) => !["USA", "United Kingdom", "Canada", "Australia", "Saudi Arabia", "UAE", "Pakistan", "India"].includes(c),
                  ).length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {targetCountries
                        .filter(
                          (c) =>
                            !["USA", "United Kingdom", "Canada", "Australia", "Saudi Arabia", "UAE", "Pakistan", "India"].includes(c),
                        )
                        .map((c) => (
                          <button
                            key={c}
                            type="button"
                            aria-label={`Remove ${c}`}
                            onClick={() => setTargetCountries((prev) => prev.filter((x) => x !== c))}
                            className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)]"
                          >
                            ✓ {c} ✕
                          </button>
                        ))}
                    </div>
                  ) : null}
                  <div className="mt-3 flex gap-2">
                    <label htmlFor="customTarget" className="sr-only">
                      Another country you want viewers from
                    </label>
                    <input
                      id="customTarget"
                      className={inputCls}
                      value={customTarget}
                      onChange={(e) => setCustomTarget(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const v = customTarget.trim();
                          if (v && targetCountries.length >= 10) {
                            setFieldError("Choose at most 10 countries you want viewers from — remove one first to add another.");
                          } else if (v && !targetCountries.some((c) => c.toLowerCase() === v.toLowerCase())) {
                            setFieldError("");
                            setTargetCountries((prev) => [...prev, v]);
                          }
                          setCustomTarget("");
                        }
                      }}
                      placeholder="Another country? Type it here"
                      maxLength={80}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const v = customTarget.trim();
                        if (v && targetCountries.length >= 10) {
                          setFieldError("Choose at most 10 countries you want viewers from — remove one first to add another.");
                        } else if (v && !targetCountries.some((c) => c.toLowerCase() === v.toLowerCase())) {
                          setFieldError("");
                          setTargetCountries((prev) => [...prev, v]);
                        }
                        setCustomTarget("");
                      }}
                      className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[var(--text)]"
                    >
                      Add
                    </button>
                  </div>
                  {targetCountries.length > 0 ? (
                    <p className="mt-2 text-sm text-[var(--dim)]">
                      Viewers from ({targetCountries.length}/10):{" "}
                      <strong className="text-[var(--text)]">{targetCountries.join(", ")}</strong>
                    </p>
                  ) : null}
                </fieldset>

                <div>
                  <ChoiceGroup
                    legend="How will you appear in videos?"
                    value={presence}
                    onChange={setPresence}
                    options={[
                      { value: "face", label: "Face on camera", sub: "Viewers see and hear you" },
                      { value: "faceless-own", label: "Faceless — my own voice", sub: "No face, you record the narration" },
                      { value: "faceless-ai", label: "Faceless — AI voice", sub: "No face, AI reads your script" },
                    ]}
                  />
                  {presence === "faceless-ai" ? (
                    <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm leading-relaxed text-[var(--text)]">
                      {AI_VOICE_NOTE}
                    </p>
                  ) : null}
                </div>

                <div className="grid gap-5 md:grid-cols-2">
                  <div>
                    <label htmlFor="hours" className={labelCls}>
                      Time you can give each week
                    </label>
                    <select id="hours" className={`${inputCls} mt-2`} value={hoursPerWeek} onChange={(e) => setHoursPerWeek(Number(e.target.value))}>
                      {[1, 2, 3, 5, 7, 10, 15, 20].map((h) => (
                        <option key={h} value={h}>
                          About {h} hour{h > 1 ? "s" : ""} per week
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="videos" className={labelCls}>
                      Videos you can make each week
                    </label>
                    <select id="videos" className={`${inputCls} mt-2`} value={videosPerWeek} onChange={(e) => setVideosPerWeek(Number(e.target.value))}>
                      {[1, 2, 3, 4, 5, 7, 10, 14].map((v) => (
                        <option key={v} value={v}>
                          {v} video{v > 1 ? "s" : ""} per week
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid gap-5 md:grid-cols-2">
                  <div>
                    <label htmlFor="target" className={labelCls}>
                      Your target
                    </label>
                    <input
                      id="target"
                    {...FIELDS.generatePlan.target}
                      className={`${inputCls} mt-2`}
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                      placeholder="For example: monetisation"
                    />
                  </div>
                  <div>
                    <label htmlFor="timeframe" className={labelCls}>
                      In how much time?
                    </label>
                    <select
                      id="timeframe"
                      className={`${inputCls} mt-2`}
                      value={timeframeMonths}
                      onChange={(e) => setTimeframeMonths(Number(e.target.value) as 3 | 6 | 12)}
                    >
                      <option value={3}>3 months</option>
                      <option value={6}>6 months</option>
                      <option value={12}>1 year</option>
                    </select>
                  </div>
                </div>

                {fieldError ? (
                  <p role="alert" className="rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-semibold text-[var(--accent)]">
                    {fieldError}
                  </p>
                ) : null}
                {formError ? (
                  <p role="alert" className="rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-semibold text-[var(--accent)]">
                    {formError}
                  </p>
                ) : null}

                <button
                  type="submit"
                  disabled={generate.isPending}
                  className="w-full rounded-2xl bg-[var(--accent)] px-5 py-4 font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--on-accent)] disabled:opacity-60"
                >
                  {generate.isPending ? "Preparing your plan…" : "Make my channel plan"}
                </button>
                {generate.isPending ? (
                  <ProcessingLoader steps={planLoaderSteps(targetCountries[0] ?? customTarget.trim())} />
                ) : (
                  <p className="text-center text-sm text-[var(--dim)]">
                    Free to use — up to 5 new plans per visitor per day, so it stays free for everyone. We check live
                    trends for your topic in your first target country (recent checks are cached for a day). Your plan
                    is a guide, not a guarantee of views or monetisation.
                  </p>
                )}
                  </>
                )}
              </form>
            </div>

            {/* Honest notes */}
            <section aria-label="Honest notes" className="mt-8 rounded-3xl bg-[var(--ink-panel)] p-6 text-[var(--on-ink)]">
              <h2 className="font-[family-name:var(--font-display)] text-xl font-extrabold">Honest notes, before you start</h2>
              <ul className="mt-3 list-disc space-y-2 pl-5 leading-relaxed opacity-95">
                <li>Existing-channel analysis is live, from public YouTube data only. New-channel plans include a live trend check — real top recent videos for your topic in your first target country, with view counts and links — cached for a day so repeat checks stay free. If the trend check is ever unavailable, your plan says so plainly and is built from your answers.</li>
                <li>No plan can guarantee views, subscribers, or monetisation. Real growth comes from good videos, published consistently, for genuine viewers.</li>
                <li>Genuine viewers only. No fake views, bots, or bought engagement — ever.</li>
                <li>The Muse command is copy-paste into your own Muse. This site cannot create your channel or publish for you; that needs your account and your approval.</li>
              </ul>
            </section>

            {/* FAQ + privacy */}
            <SectionTitle sub="Plain answers before you start. No small print tricks.">Questions people ask</SectionTitle>
            <section aria-label="Frequently asked questions" className="overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)]">
              {[
                [
                  "Is it free?",
                  "Yes — free to use, with no payment and no card. To keep it free for everyone, each visitor can make up to 5 new channel plans and 10 fresh live channel analyses per day. Reopening your saved results is always free, and a channel someone checked recently reopens from the recent result instead of using a fresh check.",
                ],
                [
                  "Do I need an account or a password?",
                  "No. There is no sign-up and no login. Never type a YouTube, Google, or email password here — we will never ask for one. For an existing channel, your public channel link or handle is enough.",
                ],
                [
                  "Is my result private?",
                  "Yes. Your plan or analysis is saved privately for this browser using a private token that only your browser holds, so other visitors cannot see your saved results. Channel stats themselves are public YouTube data that anyone can see. Because access lives in this browser, download your result to keep a copy you can open anywhere — clearing browser storage or switching browsers can lose the saved copy here.",
                ],
                [
                  "Does it guarantee views or monetisation?",
                  "No — and be careful with any tool that promises that. You get a realistic plan, live public data, trend evidence, and honest scores that explain their reasons. Real results come from publishing good videos consistently for genuine viewers. Public views are also not the same as qualified monetisation numbers; YouTube Studio's Earn tab is the real source for those.",
                ],
                [
                  "What is the Muse command?",
                  "A ready-made message you copy and paste as your first message to your own Muse — an AI assistant you chat with. It carries your answers, your plan or channel numbers, and clear rules — genuine viewers only, no guarantees, nothing published without your approval — so your Muse can guide you video by video. It is a copy-paste prompt, not a direct connection, and this website cannot create or publish to your channel. Your downloaded plan or report is useful on its own, even before you use the command.",
                ],
              ].map(([question, answer], i) => (
                <details key={question} className={i > 0 ? "border-t border-[var(--border)]" : ""}>
                  <summary className="cursor-pointer px-5 py-4 font-bold text-[var(--text)]">{question}</summary>
                  <p className="px-5 pb-5 text-sm leading-relaxed text-[var(--dim)]">{answer}</p>
                </details>
              ))}
            </section>

            <section aria-label="Your privacy" className="mt-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6">
              <h2 className="font-[family-name:var(--font-display)] text-xl font-extrabold text-[var(--text)]">Your privacy</h2>
              <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--text)]">
                <li><strong>No login, no passwords, no payment details</strong> — ever. If anyone asks for those in our name, it is not us.</li>
                <li>Your answers are used to make your plan, and your result is saved privately in this browser with a private token. Other visitors cannot open it.</li>
                <li>Existing-channel analysis uses <strong>public YouTube data only</strong> — the same stats anyone can see on the channel page.</li>
                <li>Daily free limits (5 new plans, 10 fresh live analyses per visitor) exist only to keep the service running and free for everyone.</li>
              </ul>
            </section>
          </>
        )}

        {/* Saved plans — only for a visitor who already made one here.
            A fresh visitor sees no saved list at all. */}
        {tokens.length > 0 ? (
        <section aria-label="Saved plans">
          <SectionTitle sub="Plans you made in this browser, saved privately so you can open them again. Other visitors cannot see your plans.">Saved plans</SectionTitle>
          {saved.isPending ? (
            <p className="text-sm text-[var(--dim)]">Loading saved plans…</p>
          ) : saved.error ? (
            <p className="text-sm text-[var(--dim)]">Saved plans could not be loaded right now.</p>
          ) : saved.data.plans.length === 0 ? (
            <p className="rounded-2xl bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
              No saved plans yet. Make your first channel plan above and it will appear here.
            </p>
          ) : (
            <ul className="space-y-2">
              {saved.data.plans.map((r) => (
                <li key={r.id} className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] p-4">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAnalysis(null);
                      setSelected(r);
                      window.scrollTo({ top: 0 });
                    }}
                    className="min-w-0 flex-1 text-left"
                    aria-label={`Open plan: ${r.headline}`}
                  >
                    <span className="block truncate font-semibold text-[var(--text)]">{r.headline}</span>
                    <span className="block text-sm text-[var(--dim)]">
                      {new Date(r.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })} ·{" "}
                      {r.answers.timeframeMonths}-month plan · target: {r.answers.target}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => remove.mutate(r.id)}
                    disabled={remove.isPending}
                    aria-label={`Delete plan: ${r.headline}`}
                    className="shrink-0 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--accent)]"
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        ) : null}

        {/* Saved channel analyses — same rule: hidden until this visitor
            has run one in this browser. */}
        {analysisTokens.length > 0 ? (
        <section aria-label="Saved channel analyses">
          <SectionTitle sub="Live analyses you ran in this browser, saved privately so you can open them again. Other visitors cannot see them.">
            Saved channel analyses
          </SectionTitle>
          {savedAnalyses.isPending ? (
            <p className="text-sm text-[var(--dim)]">Loading saved analyses…</p>
          ) : savedAnalyses.error ? (
            <p className="text-sm text-[var(--dim)]">Saved analyses could not be loaded right now.</p>
          ) : savedAnalyses.data.analyses.length === 0 ? (
            <p className="rounded-2xl bg-[var(--surface)] p-5 text-sm text-[var(--dim)]">
              No saved analyses yet. Choose “Grow my existing channel” above, paste your link, and your live report will
              appear here.
            </p>
          ) : (
            <ul className="space-y-2">
              {savedAnalyses.data.analyses.map((r) => (
                <li key={r.id} className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] p-4">
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(null);
                      setSelectedAnalysis(r);
                      setRefreshError("");
                      window.scrollTo({ top: 0 });
                    }}
                    className="min-w-0 flex-1 text-left"
                    aria-label={`Open analysis: ${r.channelName}`}
                  >
                    <span className="block truncate font-semibold text-[var(--text)]">{r.channelName}</span>
                    <span className="block text-sm text-[var(--dim)]">
                      {fmtCompact(r.subs)} subscribers · {fmtCompact(r.totalViews)} views · Health Score{" "}
                      {computeHealthScore(r).total}/100 · fetched{" "}
                      {new Date(r.fetchedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeAnalysis.mutate(r.id)}
                    disabled={removeAnalysis.isPending}
                    aria-label={`Delete analysis: ${r.channelName}`}
                    className="shrink-0 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--accent)]"
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        ) : null}

        <footer className="mt-12 border-t border-[var(--border)] pt-5 text-sm leading-relaxed text-[var(--dim)]">
          <p className="font-bold text-[var(--text)]">AI Agents — YouTube Channel Planner</p>
          <p className="mt-1">
            Live trend research for new channels and real-time analysis for existing ones. Lead Finder and SEO Quick
            Audit are coming soon.
          </p>
          <p className="mt-2">
            Our guardrails: <strong className="text-[var(--text)]">genuine viewers only</strong> — no fake views, bots,
            or bought engagement. Plans, scores, and milestone estimates are guides,{" "}
            <strong className="text-[var(--text)]">never guarantees</strong> of views, subscribers, income, or
            monetisation. Channel analysis uses <strong className="text-[var(--text)]">public YouTube data only</strong>;
            qualified monetisation numbers live in YouTube Studio's Earn tab. No login, no passwords — if a page ever
            asks for yours, it is not this one.
          </p>
        </footer>
      </main>
    </div>
  );
}
