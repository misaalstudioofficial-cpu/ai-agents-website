import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import * as schema from "./schema";

const answersSchema = z.object({
  goalType: z.enum(["new", "grow"]),
  interest: z.string().trim().max(200, "Keep your interest short — a few words is enough (200 characters at most).").default(""),
  suggestForMe: z.boolean().default(false),
  language: z.string().trim().min(1, "Tell us the language of your videos.").max(60, "Keep the language name short, for example: Urdu or English."),
  // Legacy single country (audience) from earlier saved plans.
  country: z.string().trim().max(200).default(""),
  // Where the creator really lives: setup/monetisation/payment guidance only.
  residenceCountry: z.string().trim().max(80, "Keep the country name short, for example: Saudi Arabia.").default(""),
  // Countries the creator wants viewers from: niche, topics, language
  // style, competitor/trend framing, and posting-time guidance.
  targetCountries: z.array(z.string().trim().min(1).max(80, "Keep each country name short.")).max(10, "Choose at most 10 countries you want viewers from — start with your most important ones.").default([]),
  // "voice" and "faceless" are legacy values from earlier saved plans;
  // the form now sends "faceless-own" or "faceless-ai".
  presence: z.enum(["face", "faceless-own", "faceless-ai", "voice", "faceless"]),
  hoursPerWeek: z.number().int().min(1).max(40),
  videosPerWeek: z.number().int().min(1).max(14),
  target: z.string().trim().min(1, "Tell us your target, for example: monetisation.").max(200, "Keep your target short — one line is enough."),
  timeframeMonths: z.union([z.literal(3), z.literal(6), z.literal(12)]),
  channelLink: z.string().trim().max(300).default(""),
});
type Answers = z.infer<typeof answersSchema>;

// Fill the split country fields for plans saved before the split, and keep
// the legacy `country` as the joined target list.
function normalizeAnswers(a: Answers): Answers {
  const targets = a.targetCountries.length > 0 ? a.targetCountries : a.country ? [a.country] : [];
  return { ...a, targetCountries: targets, country: targets.join(", ") };
}
function targetList(a: Answers): string {
  return a.targetCountries.join(" and ");
}

const planContentSchema = z.object({
  summary: z.string().min(1),
  niches: z
    .array(
      z.object({
        name: z.string().min(1),
        whyFits: z.string().min(1),
        firstAngle: z.string().min(1),
        effort: z.string().min(1),
      }),
    )
    .length(3),
  recommendedFormat: z.object({
    type: z.string().min(1),
    why: z.string().min(1),
    postingRhythm: z.string().min(1),
  }),
  monthlyPlan: z
    .array(
      z.object({
        month: z.string().min(1),
        focus: z.string().min(1),
        tasks: z.array(z.string().min(1)).min(2).max(5),
      }),
    )
    .min(3)
    .max(12),
  firstVideos: z
    .array(
      z.object({
        title: z.string().min(1),
        hook: z.string().min(1),
        format: z.string().min(1),
      }),
    )
    .length(10),
  firstWeekChecklist: z.array(z.string().min(1)).min(3).max(7),
});
type PlanContent = z.infer<typeof planContentSchema>;

/* ---------- Live trend evidence (new-channel planner) ---------- */

// Real top recent videos for the visitor's topic, fetched once per plan
// from the owner's Worker (YouTube search quota is precious) and cached in
// the database for 24 hours. Thumbnails are owned blobs, never hotlinked.
const trendVideoSchema = z.object({
  title: z.string(),
  channel: z.string(),
  views: z.number(),
  published: z.string(),
  videoId: z.string(),
  url: z.string(),
  thumbnailBlobKey: z.string().nullable(),
});
const trendEvidenceSchema = z.object({
  status: z.enum(["ok", "unavailable"]),
  query: z.string(),
  region: z.string(),
  regionLabel: z.string(),
  lang: z.string(),
  fromCache: z.boolean(),
  fetchedAt: z.string(),
  videos: z.array(trendVideoSchema),
  takeaways: z.array(z.string()),
});
type TrendEvidence = z.infer<typeof trendEvidenceSchema>;

// Client shape: blob keys resolved to URLs, same pattern as analyses.
const trendRecordSchema = trendEvidenceSchema.extend({
  videos: z.array(
    trendVideoSchema.omit({ thumbnailBlobKey: true }).extend({ thumbnailUrl: z.string().nullable() }),
  ),
});
type TrendRecord = z.infer<typeof trendRecordSchema>;

async function toTrendRecord(ctx: Ctx, trend: TrendEvidence | null): Promise<TrendRecord | null> {
  if (!trend) return null;
  return {
    ...trend,
    videos: await Promise.all(
      trend.videos.map(async ({ thumbnailBlobKey, ...v }) => ({
        ...v,
        thumbnailUrl: thumbnailBlobKey ? await ctx.blobs.getUrl(thumbnailBlobKey) : null,
      })),
    ),
  };
}
function parseTrendJson(json: string): TrendEvidence | null {
  if (!json) return null;
  try {
    const parsed = trendEvidenceSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const planRecordSchema = z.object({
  id: z.number(),
  headline: z.string(),
  answers: answersSchema,
  plan: planContentSchema,
  trend: trendRecordSchema.nullable(),
  museCommand: z.string(),
  usedFallback: z.boolean(),
  createdAt: z.string(),
});

function presenceLabel(p: Answers["presence"]): string {
  switch (p) {
    case "face":
      return "face on camera";
    case "faceless-own":
    case "voice":
      return "faceless with my own voice (no face, I record my own narration)";
    case "faceless-ai":
      return "faceless with AI voice (no face, AI-generated narration)";
    case "faceless":
      return "fully faceless";
  }
}

const AI_VOICE_NOTE =
  "Because you chose AI voice: write original scripts and add your own value, examples, and editing to every video. Reused or low-effort content can be refused monetisation, even with a good AI voice.";

/* ---------- Realistic rhythm (reconciles impossible answers) ---------- */

// A beginner video (idea, script, record, edit, thumbnail) rarely takes
// under an hour. If the answers imply far less, the plan must say so and
// use a rhythm that fits the hours, instead of repeating impossible numbers.
function realisticVideosPerWeek(a: Answers): number {
  return Math.max(1, Math.min(5, Math.floor(a.hoursPerWeek / 1.25)));
}
function isUnrealisticRhythm(a: Answers): boolean {
  return a.hoursPerWeek / Math.max(1, a.videosPerWeek) < 0.75;
}

/* ---------- Quota protection (no login, no paid services) ---------- */

// Per-visitor daily limits on FRESH work only: cached analyses and deduped
// identical plans are free and never counted. A global daily cap is the
// backstop so rotating visitor IDs cannot burn the free quotas either.
// There is no captcha service available in this platform at $0, so these
// server-side limits + cache/dedupe are the protection; no fake captcha.
const PLAN_LIMIT_PER_VISITOR = 5;
const ANALYSIS_LIMIT_PER_VISITOR = 10;
const PLAN_LIMIT_GLOBAL = 60;
const ANALYSIS_LIMIT_GLOBAL = 120;
const ANALYSIS_CACHE_MS = 6 * 60 * 60 * 1000; // serve recent result for 6h
const ANALYSIS_REFRESH_COOLDOWN_MS = 30 * 60 * 1000; // fresh fetch at most every 30m per channel
const PLAN_DEDUPE_MS = 7 * 24 * 60 * 60 * 1000;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function visitorKey(visitorId: string | undefined): Promise<string> {
  const id = (visitorId ?? "").trim();
  return sha256Hex(id.length >= 16 ? `visitor:${id}` : "visitor:anonymous-shared");
}

async function checkQuota(
  ctx: Ctx,
  kind: "plan" | "analysis",
  vKey: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ visitorKey: schema.usageEvents.visitorKey })
    .from(schema.usageEvents)
    .where(and(eq(schema.usageEvents.kind, kind), gt(schema.usageEvents.createdAt, since)));
  const mine = rows.filter((r) => r.visitorKey === vKey).length;
  const perVisitor = kind === "plan" ? PLAN_LIMIT_PER_VISITOR : ANALYSIS_LIMIT_PER_VISITOR;
  const global = kind === "plan" ? PLAN_LIMIT_GLOBAL : ANALYSIS_LIMIT_GLOBAL;
  if (mine >= perVisitor) {
    throw new Error(
      kind === "plan"
        ? `You've made ${perVisitor} new channel plans in the last day — that's our free daily limit per visitor, so the service stays free for everyone. Your saved plans below still open any time. Please come back tomorrow for a new plan.`
        : `You've run ${perVisitor} fresh live channel analyses in the last day — that's our free daily limit per visitor, so the service stays free for everyone. Reopening a saved analysis, or analyzing a channel someone checked recently, is always free. Please come back tomorrow for more fresh analyses.`,
    );
  }
  if (rows.length >= global) {
    throw new Error(
      "Our free daily limit for everyone together is reached for today, so we are pausing new " +
        (kind === "plan" ? "plan generation" : "fresh live analyses") +
        " to keep the service free. Saved results still open. Please try again tomorrow.",
    );
  }
}

async function recordUsage(ctx: Ctx, kind: "plan" | "analysis", vKey: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.insert(schema.usageEvents).values({ visitorKey: vKey, kind });
}

function buildMuseCommand(a: Answers, plan: PlanContent, trend: TrendEvidence | null = null): string {
  const nicheLines = plan.niches.map((n, i) => `${i + 1}. ${n.name} — ${n.whyFits}`).join("\n");
  const videoLines = plan.firstVideos.map((v, i) => `${i + 1}. "${v.title}" (${v.format}) — opening hook: ${v.hook}`).join("\n");
  const monthLines = plan.monthlyPlan.map((m) => `- ${m.month}: ${m.focus}`).join("\n");
  return `You are my YouTube channel planning and production partner. Help me step by step, in simple language, and ask for my approval before anything is published.

MY ANSWERS
- Goal: ${a.goalType === "new" ? "Start a new channel" : "Grow my existing channel"}
- Interest / skill: ${a.suggestForMe || !a.interest ? "I am not sure yet — please help me choose from the niche options below" : a.interest}
- Video language: ${a.language}
- Country I live in (my real residence): ${a.residenceCountry || "not stated"}
- Countries I want viewers from: ${targetList(a) || a.country}
- On camera: ${presenceLabel(a.presence)}
- Time I can give: about ${a.hoursPerWeek} hour(s) per week
- Videos I said I can make: about ${a.videosPerWeek} per week${isUnrealisticRhythm(a) ? `\n- Honest check: ${a.videosPerWeek} videos in ${a.hoursPerWeek} hour(s) a week is not realistic for a beginner. My plan uses a realistic starting rhythm of about ${realisticVideosPerWeek(a)} video(s) per week — use THAT rhythm, and only increase it when my real numbers and time allow.` : ""}
- My target: ${a.target}
- Timeframe: ${a.timeframeMonths} months
${a.channelLink ? `- My channel link: ${a.channelLink}\n` : ""}
NICHE OPTIONS FROM MY PLAN
${nicheLines}

RECOMMENDED FORMAT
${plan.recommendedFormat.type} — ${plan.recommendedFormat.why}
Posting rhythm: ${plan.recommendedFormat.postingRhythm}

MY MONTH-BY-MONTH PLAN
${monthLines}

MY FIRST 10 VIDEO IDEAS
${videoLines}
${trend && trend.status === "ok" && trend.videos.length > 0 ? `
LIVE TREND EVIDENCE (real top recent videos for "${trend.query}", aimed at ${trend.regionLabel}, checked ${trend.fetchedAt.slice(0, 10)})
${trend.videos.slice(0, 5).map((v, i) => `${i + 1}. "${v.title}" by ${v.channel} — ${fmt(v.views)} views${v.published ? `, published ${v.published}` : ""} (${v.url})`).join("\n")}
Patterns we noticed:
${trend.takeaways.map((t) => `- ${t}`).join("\n")}
Use these as evidence of what viewers in ${trend.regionLabel} are watching now. Learn from their topics, title style, and hooks — never copy a video, and re-check fresh trends with me every week because trends change.
` : trend ? `
LIVE TREND CHECK: unavailable when this plan was made, so it is built from my answers. Please research current trending videos for my topic and target countries with me before we finalize the niche.
` : ""}
WHAT I WANT YOU TO DO
1. Help me pick ONE niche from the options above. Ask me a few short questions first if you need to.
2. Set up my channel with me: channel name options, handle, profile picture and banner ideas, About text, and upload defaults (language, audience, description template, tags). Guide me to set my channel country of residence to ${a.residenceCountry || "the country I really live in"} — my real residence, because monetisation and payment setup depend on it; never suggest a false residence. Aim my topics, language style, examples, and posting times at viewers in ${targetList(a) || a.country}. I will create the channel and press the buttons myself — guide me step by step.
3. For each video, help me with: a strong title, a 3-second opening hook, a simple script or outline in ${a.language}, thumbnail text (3 words or less), description, and tags. Make sure the visuals show what the narration is saying.
4. Build me a simple weekly routine that fits my ${a.hoursPerWeek} hour(s) per week, and a tracker for views, subscribers, watch time, and which titles/thumbnails worked best.
5. Every week, review my real numbers with me, tell me honestly what is working and what is not, and suggest the next videos based on evidence — not guesses.

RULES
${a.presence === "faceless-ai" ? `- AI voice: help me write original scripts with my own value, examples, and editing in every video. Warn me if an idea looks like reused or low-effort content, because that can be refused monetisation.\n` : ""}- Genuine viewers only. No fake views, bots, automated playback, fake accounts, or artificial watch time — ever.
- Never guarantee views, subscribers, or monetisation. This is a plan, and we adjust it from real results.
- Do not publish, upload, or change anything on my channel without my clear approval.
- Keep costs at $0 unless I approve a purchase first.
- If you do not know something (for example current YouTube rules or trends), say so and check a real source instead of guessing.

Start by asking me which niche I like most, then give me my first week's exact steps.`;
}

// Deterministic fallback, used only if model generation fails, so the
// site still returns a usable plan built from the visitor's answers.
function fallbackPlan(a: Answers, trend: TrendEvidence | null = null): PlanContent {
  const topic = a.suggestForMe || !a.interest ? "everyday skills people search for" : a.interest;
  const cap = topic.charAt(0).toUpperCase() + topic.slice(1);
  const formatType =
    realisticVideosPerWeek(a) >= 4
      ? "Shorts first, plus one longer video when a Short does well"
      : a.hoursPerWeek >= 6
        ? "Long videos with Shorts cut from them"
        : "Shorts first";
  const monthFocus = [
    "Set up and publish your first videos",
    "Find which titles and topics get clicks",
    "Repeat what worked, drop what did not",
    "Build a simple weekly routine you can keep",
    "Turn your best Shorts into longer videos",
    "Review real numbers and plan the next phase",
    "Double down on your best topic series",
    "Improve thumbnails and opening hooks",
    "Ask viewers what they want next",
    "Make a playlist of your best videos",
    "Prepare for your target milestone",
    "Full review: keep, change, or pivot",
  ];
  return {
    summary: `A starter plan for a ${a.language} channel for viewers in ${targetList(a) || a.country}, built around ${topic}, made ${presenceLabel(a.presence)}, at a realistic starting rhythm of about ${realisticVideosPerWeek(a)} video(s) a week${isUnrealisticRhythm(a) ? ` (you said ${a.videosPerWeek} videos in ${a.hoursPerWeek} hour(s) a week — that does not fit, so this plan starts smaller and grows)` : ""}.${a.residenceCountry ? ` You live in ${a.residenceCountry}, so set that as your channel country of residence for monetisation and payment setup.` : ""} Your target — ${a.target} in ${a.timeframeMonths} months — is a goal to work toward, not a promise.`,
    niches: [
      {
        name: `${cap} — simple beginner guides`,
        whyFits: `Matches your interest and works ${presenceLabel(a.presence)} in ${a.language}. Beginners search for clear, simple answers.${trend && trend.status === "ok" && trend.videos[0] ? ` Live trend check for ${trend.regionLabel}: “${trend.videos[0].title}” by ${trend.videos[0].channel} reached ${fmt(trend.videos[0].views)} views — real proof viewers there watch this topic now.` : ""}`,
        firstAngle: `Start with the 10 questions a complete beginner asks first.`,
        effort: "Low — one idea per video, simple recording.",
      },
      {
        name: `${cap} — common mistakes and fixes`,
        whyFits: `Mistake-and-fix videos are easy to title clearly and easy for viewers in ${targetList(a) || a.country} to share.`,
        firstAngle: `List the mistakes you see people make most often, one fix per video.`,
        effort: "Low — your own experience is the material.",
      },
      {
        name: `${cap} — quick tips in under a minute`,
        whyFits: `Fits your ${a.hoursPerWeek} hour(s) a week and tests many topics quickly before you commit.`,
        firstAngle: `One useful tip per Short, with the result shown in the first 3 seconds.`,
        effort: "Very low — batch-record several in one sitting.",
      },
    ],
    recommendedFormat: {
      type: formatType,
      why: `With about ${a.hoursPerWeek} hour(s) and ${a.videosPerWeek} video(s) a week, this format lets you publish consistently — consistency beats one perfect video.`,
      postingRhythm: `${realisticVideosPerWeek(a)} video(s) per week to start${isUnrealisticRhythm(a) ? ` — not ${a.videosPerWeek}, because ${a.videosPerWeek} videos do not fit in ${a.hoursPerWeek} hour(s) a week` : ""}, on the same days each week, at a time your viewers in ${targetList(a) || a.country} are awake and free. Increase only when you can keep the quality up.`,
    },
    monthlyPlan: monthFocus.slice(0, a.timeframeMonths).map((focus, i) => ({
      month: `Month ${i + 1}`,
      focus,
      tasks: [
        `Publish about ${realisticVideosPerWeek(a) * 4} videos this month, on schedule.`,
        "Write down views, subscribers gained, and watch time for each video.",
        i === 0
          ? "Set up channel name, picture, banner, and About text."
          : "Make more of what viewers watched longest; stop what they skipped.",
      ],
    })),
    firstVideos: [
      `Start Here: ${cap} for Complete Beginners`,
      `5 Mistakes Beginners Make in ${cap} (and How to Fix Them)`,
      `The First Thing to Learn in ${cap}`,
      `${cap} in 60 Seconds: One Tip That Changes Everything`,
      `I Tried ${cap} for 7 Days — Honest Result`,
      `Stop Doing This in ${cap}`,
      `3 Simple Tools Every Beginner Needs for ${cap}`,
      `Why Most People Quit ${cap} (and How to Continue)`,
      `${cap} Questions Beginners Always Ask — Answered`,
      `Your First Week Plan for ${cap}, Step by Step`,
    ].map((title, i) => ({
      title,
      hook: i % 2 === 0 ? "Show the end result first, then explain how." : "Name the mistake in the first 3 seconds.",
      format: i % 3 === 2 ? "Long video" : "Short",
    })),
    firstWeekChecklist: [
      ...(a.presence === "faceless-ai" ? [AI_VOICE_NOTE] : []),
      "Pick ONE niche from the three options above.",
      "Choose a channel name and handle; write a 2-line About text.",
      ...(a.residenceCountry
        ? [`Set your channel country of residence to ${a.residenceCountry} — your real residence — for monetisation and payment setup.`]
        : []),
      "Record your first 3 videos in one sitting.",
      "Make simple thumbnails: one clear image, 3 words or less.",
      "Publish on your chosen days and note the numbers after 48 hours.",
    ],
  };
}

async function generateContent(ctx: Ctx, a: Answers, trend: TrendEvidence | null = null): Promise<PlanContent> {
  const trendBlock =
    trend && trend.status === "ok" && trend.videos.length > 0
      ? `
LIVE TREND EVIDENCE — real top recent YouTube videos for the search "${trend.query}", aimed at viewers in ${trend.regionLabel} (region ${trend.region}, language ${trend.lang}), fetched ${trend.fetchedAt}:
${trend.videos.map((v, i) => `${i + 1}. "${v.title}" by ${v.channel} — ${fmt(v.views)} views${v.published ? `, published ${v.published}` : ""}`).join("\n")}
Patterns from this evidence: ${trend.takeaways.join(" ")}

Use this evidence: at least 2 of the 3 niches and several first video ideas must be shaped by the actual topics, title patterns, and formats winning above, and cite the real evidence in whyFits/firstAngle (for example: '“<exact title>” reached <exact views> views, so viewers in ${trend.regionLabel} clearly want this'). Only use view counts, titles, channels, and dates listed above — never invent or round-trip other trend numbers, and never claim a video is viral beyond its listed views. Learn patterns; never suggest copying a video.
`
      : `
LIVE TREND CHECK: unavailable this time, so build the plan from the person's answers only and do not claim any trend or viral evidence.
`;
  const prompt = `Create a realistic YouTube channel starter plan for one person, from their answers below. Write in plain, simple English a first-time visitor understands. Video titles may be in the person's video language if that language is not English, with the rest in simple English.

Answers:
- Goal: ${a.goalType === "new" ? "start a new channel" : "grow an existing channel"}
- Interest/skill: ${a.suggestForMe || !a.interest ? "not sure — suggest niches that suit a beginner with their time and camera comfort" : a.interest}
- Video language: ${a.language}
- Country they live in (real residence): ${a.residenceCountry || "not stated"}
- Countries they want viewers from (target audience): ${targetList(a) || a.country}
- On camera: ${presenceLabel(a.presence)}
- Time available: about ${a.hoursPerWeek} hours per week
- Videos they can make: about ${a.videosPerWeek} per week
- Target: ${a.target}
- Timeframe: ${a.timeframeMonths} months
${a.channelLink ? `- Existing channel link (do not claim to have visited it): ${a.channelLink}` : ""}
${trendBlock}
Country rules (important): use the TARGET countries (${targetList(a) || a.country}) for niche choice, topics, examples, language style, competitor/trend framing, and posting-time guidance (times when viewers there are awake and free). Use the RESIDENCE country (${a.residenceCountry || "not stated"}) only for channel setup guidance: setting the channel country of residence to their real residence, and monetisation/payment setup. Never suggest setting a false residence or aiming content at the residence country unless it is also a target.

Requirements:
- Exactly 3 niche options. Each: a specific niche name (not a broad category), why it fits THIS person (their interest, language, target audience countries, camera comfort, and time), a concrete first angle to start with, and an honest effort note.
- One recommended format (Shorts, long videos, or both) with why it fits their time, and a posting rhythm they can actually keep, timed for viewers in ${targetList(a) || a.country}.
- A month-by-month plan with exactly ${a.timeframeMonths} entries labelled Month 1 to Month ${a.timeframeMonths}. Each month: one focus and 2-4 concrete tasks. Early months = setup (including setting channel country of residence to ${a.residenceCountry || "their real residence"}) and first videos; later months = learning from real numbers, repeating what worked, and preparing for their target. Realistic for a beginner — no overnight success.
- Exactly 10 first video ideas with specific, clickable-but-honest titles, a 3-second opening hook for each, and format (Short or Long video).
- A short first-week checklist (3-7 steps).
- A 2-3 sentence summary.

${a.presence === "faceless-ai" ? "This person chose faceless videos with an AI voice. Tailor the format, monthly tasks, and first-week checklist to that workflow (original scripts, AI narration, strong visuals and editing), and include this honest point in the summary or checklist: original scripts and added value matter for monetisation, because reused or low-effort content can be refused.\n" : a.presence === "faceless-own" || a.presence === "voice" ? "This person chose faceless videos with their own recorded voice. Tailor the format, monthly tasks, and checklist to recording clear narration on a phone and showing strong visuals.\n" : ""}${isUnrealisticRhythm(a) ? `IMPORTANT realism check: ${a.videosPerWeek} videos per week in ${a.hoursPerWeek} hour(s) per week is not realistic for a beginner. Say this plainly and kindly in the summary, and build the whole plan (format, posting rhythm, monthly tasks) around a realistic starting rhythm of about ${realisticVideosPerWeek(a)} video(s) per week. Never present ${a.videosPerWeek} videos a week as the plan.\n` : ""}Hard rules: never guarantee or predict views, subscribers, income, or monetisation. Do not invent statistics, viral videos, channel names, or research findings beyond the live trend evidence listed above (if any). Genuine viewers only; never suggest fake views, bots, or buying engagement. Keep every suggestion possible at $0 cost with a phone.`;
  return ctx.inference.complete(prompt, { schema: planContentSchema, timeout_secs: 120 });
}

/* ---------- Live channel analysis (Grow my existing channel) ---------- */

// The owner's existing live backend. The YouTube API key stays server-side
// inside that Worker; this site never asks for or embeds keys or passwords.
const ANALYZER_URL = "https://channel-analyzer.misaalstudioofficial.workers.dev/analyze";

const workerDataSchema = z.object({
  channel: z.string().min(1),
  subs: z.number().catch(0),
  total_views: z.number().catch(0),
  video_count: z.number().catch(0),
  median_views: z.number().catch(0),
  top_videos: z
    .array(
      z.object({
        title: z.string().catch(""),
        views: z.number().catch(0),
        published: z.string().catch(""),
        thumbnail: z.string().catch(""),
        likes: z.number().catch(0),
      }),
    )
    .catch([]),
  competitors: z
    .array(
      z.object({
        channel: z.string().catch(""),
        subs: z.number().catch(0),
        total_views: z.number().catch(0),
        video_count: z.number().catch(0),
        avg_views_per_video: z.number().catch(0),
      }),
    )
    .catch([]),
  next_100k: z
    .object({
      gap: z.number().catch(0),
      videos_at_median: z.number().catch(0),
      videos_if_3x_median: z.number().catch(0),
    })
    .catch({ gap: 0, videos_at_median: 0, videos_if_3x_median: 0 }),
});
type WorkerData = z.infer<typeof workerDataSchema>;

// Stored shape: thumbnails are owned blobs, never remote URLs.
const storedAnalysisSchema = z.object({
  channel: z.string(),
  subs: z.number(),
  totalViews: z.number(),
  videoCount: z.number(),
  medianViews: z.number(),
  topVideos: z.array(
    z.object({
      title: z.string(),
      views: z.number(),
      published: z.string(),
      likes: z.number(),
      thumbnailBlobKey: z.string().nullable(),
    }),
  ),
  competitors: z.array(
    z.object({
      channel: z.string(),
      subs: z.number(),
      totalViews: z.number(),
      videoCount: z.number(),
      avgViewsPerVideo: z.number(),
    }),
  ),
  next100k: z.object({
    gap: z.number(),
    videosAtMedian: z.number(),
    videosIf3xMedian: z.number(),
  }),
});
type StoredAnalysis = z.infer<typeof storedAnalysisSchema>;

const insightsSchema = z.object({
  summary: z.string().min(1),
  whatsWorking: z.array(z.string().min(1)).min(3).max(5),
  nextVideos: z
    .array(
      z.object({
        title: z.string().min(1),
        why: z.string().min(1),
        format: z.string().min(1),
      }),
    )
    .length(5),
});
type Insights = z.infer<typeof insightsSchema>;

const analysisRecordSchema = z.object({
  id: z.number(),
  channelName: z.string(),
  input: z.string(),
  subs: z.number(),
  totalViews: z.number(),
  videoCount: z.number(),
  medianViews: z.number(),
  topVideos: z.array(
    z.object({
      title: z.string(),
      views: z.number(),
      published: z.string(),
      likes: z.number(),
      thumbnailUrl: z.string().nullable(),
    }),
  ),
  competitors: storedAnalysisSchema.shape.competitors,
  next100k: storedAnalysisSchema.shape.next100k,
  insights: insightsSchema,
  museCommand: z.string(),
  usedFallback: z.boolean(),
  fromCache: z.boolean(),
  cacheNotice: z.string(),
  fetchedAt: z.string(),
  createdAt: z.string(),
});
type AnalysisRecord = z.infer<typeof analysisRecordSchema>;

function fmt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "are", "i", "you", "my", "your",
  "this", "that", "it", "how", "why", "what", "when", "vs", "part", "video", "new", "best", "top",
]);

function topKeywords(titles: string[]): string[] {
  const counts = new Map<string, number>();
  for (const title of titles) {
    for (const raw of title.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)) {
      if (raw.length < 3 || STOPWORDS.has(raw) || /^\d+$/.test(raw)) continue;
      counts.set(raw, (counts.get(raw) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([w]) => w);
}

// Deterministic fallback, used only if model generation fails. Built purely
// from the channel's own live public numbers and top titles.
function fallbackInsights(d: WorkerData): Insights {
  const best = d.top_videos[0];
  const keywords = topKeywords(d.top_videos.map((v) => v.title));
  const topic = keywords[0] ?? "your main topic";
  const capTopic = topic.charAt(0).toUpperCase() + topic.slice(1);
  const multiple = d.median_views > 0 && best ? best.views / d.median_views : 0;
  const whatsWorking: string[] = [];
  if (best) {
    whatsWorking.push(
      `Your best video, “${best.title}”, reached ${fmt(best.views)} views${multiple >= 1.5 ? ` — about ${multiple.toFixed(1)}× your typical (median) video` : ""}. Topics and titles like this are your proven winners.`,
    );
  }
  if (keywords.length > 0) {
    whatsWorking.push(`Words that repeat in your top titles: ${keywords.join(", ")}. Viewers clearly respond to this topic area — stay close to it.`);
  }
  if (d.median_views > 0) {
    whatsWorking.push(
      `A typical video on your channel gets about ${fmt(d.median_views)} views (the median). Judge every new video against that number, not against your best video.`,
    );
  }
  whatsWorking.push(
    d.video_count >= 20
      ? `You have ${fmt(d.video_count)} public videos — a real library. Your next growth comes from repeating your winners, not from changing topic.`
      : `You have ${fmt(d.video_count)} public video(s) so far. This is early — publish consistently and let the numbers show which topics win.`,
  );
  const bestShort = best ? best.title.replace(/\s+/g, " ").trim().slice(0, 70) : capTopic;
  return {
    summary: `${d.channel} has ${fmt(d.subs)} subscribers, ${fmt(d.total_views)} total public views across ${fmt(d.video_count)} videos, and a typical (median) video gets about ${fmt(d.median_views)} views. The fastest honest growth path is more videos like your proven winners.`,
    whatsWorking: whatsWorking.slice(0, 5),
    nextVideos: [
      {
        title: `${bestShort} — Part 2`,
        why: "A follow-up to your best-performing video. Viewers who loved the first one are the easiest audience for the second.",
        format: "Same format as your best video",
      },
      {
        title: `5 Mistakes Beginners Make With ${capTopic}`,
        why: "Mistake-and-fix titles are clear, searchable, and easy to make from your own experience.",
        format: "Short or long video",
      },
      {
        title: `${capTopic} for Complete Beginners — Start Here`,
        why: "A start-here video turns new viewers into subscribers and gives every future video a video to point to.",
        format: "Long video",
      },
      {
        title: `I Tried ${capTopic} for 7 Days — Honest Result`,
        why: "A simple challenge with an honest result gives viewers a reason to watch to the end.",
        format: "Long video, with Shorts cut from it",
      },
      {
        title: `Stop Doing This in ${capTopic}`,
        why: "A clear warning title creates curiosity while staying honest — show the fix in the video.",
        format: "Short",
      },
    ],
  };
}

async function generateInsights(ctx: Ctx, d: WorkerData): Promise<Insights> {
  const topLines = d.top_videos
    .map((v, i) => `${i + 1}. "${v.title}" — ${fmt(v.views)} views, ${fmt(v.likes)} likes, published ${v.published || "date unknown"}`)
    .join("\n");
  const prompt = `Analyse one real YouTube channel from its live public data below and give honest, practical growth advice in plain, simple English a first-time visitor understands.

Channel: ${d.channel}
Subscribers: ${fmt(d.subs)}
Total public views: ${fmt(d.total_views)}
Public videos: ${fmt(d.video_count)}
Median (typical) views per video: ${fmt(d.median_views)}
Top videos:
${topLines || "(no public videos yet)"}

Write:
- A 2-3 sentence summary of where this channel stands today, using only the numbers above.
- 3-5 "what's working" points: real patterns from their own top titles and numbers (topics, title style, best vs typical video, library size). Every point must be grounded in the data above — name the actual titles/numbers.
- Exactly 5 next video ideas based on their top-performing topics: specific clickable-but-honest titles in the same style/language as their top titles, why each should work for THIS channel, and format (Short or Long video). At least one should be a follow-up/Part 2 style idea building on their best video.

${d.video_count < 5 ? "This channel has very few public videos. Say plainly that the data is limited, focus on consistency and testing topics, and base ideas on whatever titles exist.\n" : ""}Hard rules: never guarantee or predict views, subscribers, income, or monetisation. Do not invent statistics, competitors, or videos not listed above. Public views are not qualified monetisation metrics. Genuine viewers only; never suggest fake views, bots, or buying engagement.`;
  return ctx.inference.complete(prompt, { schema: insightsSchema, timeout_secs: 120 });
}

function buildGrowthCommand(input: string, d: WorkerData, insights: Insights): string {
  const topLines = d.top_videos
    .map((v, i) => `${i + 1}. "${v.title}" — ${fmt(v.views)} views (published ${v.published || "date unknown"})`)
    .join("\n");
  const ideaLines = insights.nextVideos.map((v, i) => `${i + 1}. "${v.title}" (${v.format}) — ${v.why}`).join("\n");
  return `You are my YouTube channel growth partner. Help me step by step, in simple language, and ask for my approval before anything is published or changed.

MY CHANNEL (live public data when this was prepared)
- Channel: ${d.channel}
- Link / handle I gave: ${input}
- Subscribers: ${fmt(d.subs)}
- Total public views: ${fmt(d.total_views)}
- Public videos: ${fmt(d.video_count)}
- Typical (median) views per video: ${fmt(d.median_views)}

MY TOP VIDEOS
${topLines || "(no public videos yet)"}

WHAT IS WORKING ON MY CHANNEL
${insights.whatsWorking.map((w) => `- ${w}`).join("\n")}

MY NEXT 5 VIDEO IDEAS
${ideaLines}

WHAT I WANT YOU TO DO
1. Help me make these 5 videos one by one: strong title, 3-second opening hook, simple script or outline, thumbnail text (3 words or less, not repeating the title), description, and tags. Make sure the visuals show what the narration is saying.
2. Set a "beat my best video" challenge with me: my current best is ${d.top_videos[0] ? `${fmt(d.top_videos[0].views)} views ("${d.top_videos[0].title}")` : "not set yet"}. Plan how a follow-up video can honestly try to beat it.
3. Build a simple weekly routine and a tracker for views, subscribers, watch time, and which titles/thumbnails worked best. Judge new videos against my median of ${fmt(d.median_views)} views, not only against my best.
4. Every week, review my real numbers with me, tell me honestly what is working and what is not, and suggest the next videos based on evidence — repeat winners, drop what viewers skip.
5. Watch my milestones with me: 1,000 subscribers and my next 100,000 total views. Remember public views are not the same as qualified monetisation metrics — YouTube Studio's Earn tab is the real source for monetisation.

RULES
- Genuine viewers only. No fake views, bots, automated playback, fake accounts, or artificial watch time — ever.
- Never guarantee views, subscribers, or monetisation. This is a plan, and we adjust it from real results.
- Do not publish, upload, or change anything on my channel without my clear approval.
- Keep costs at $0 unless I approve a purchase first.
- If you do not know something (for example current YouTube rules or trends), say so and check a real source instead of guessing.

Start by asking me which of the 5 video ideas I want to make first, then give me this week's exact steps.`;
}

/* Accept a full channel link, an @handle, or a bare handle with no @
   (for example "yourchannel"). Reject video links plainly. */
function normalizeChannelInput(raw: string): string {
  const input = raw.trim();
  if (/(youtube\.com\/(watch|shorts\/|live\/)|youtu\.be\/)/i.test(input)) {
    throw new Error(
      "That looks like a link to one video, not a channel. Paste your channel link (for example youtube.com/@yourchannel) or just your handle, with or without the @.",
    );
  }
  if (/^[A-Za-z0-9._-]{3,30}$/.test(input)) return `@${input}`;
  return input;
}

// Cache identity for an input: the @handle when we can see one, else the
// whole normalized input. After a fetch we also store the channel name key.
function channelKeyForInput(input: string): string {
  const handle = input.match(/@([A-Za-z0-9._-]{3,30})/);
  if (handle?.[1]) return `@${handle[1].toLowerCase()}`;
  const id = input.match(/channel\/(UC[A-Za-z0-9_-]{10,})/);
  if (id?.[1]) return id[1].toLowerCase();
  return input.trim().toLowerCase().replace(/\/$/, "");
}

async function toAnalysisRecord(
  ctx: Ctx,
  row: typeof schema.analyses.$inferSelect,
  cache: { fromCache: boolean; cacheNotice: string } = { fromCache: false, cacheNotice: "" },
): Promise<AnalysisRecord | null> {
  const data = storedAnalysisSchema.safeParse(JSON.parse(row.dataJson));
  const insights = insightsSchema.safeParse(JSON.parse(row.insightsJson));
  if (!data.success || !insights.success) return null;
  const topVideos = await Promise.all(
    data.data.topVideos.map(async (v) => ({
      title: v.title,
      views: v.views,
      published: v.published,
      likes: v.likes,
      thumbnailUrl: v.thumbnailBlobKey ? await ctx.blobs.getUrl(v.thumbnailBlobKey) : null,
    })),
  );
  return {
    id: row.id,
    channelName: row.channelName,
    input: row.input,
    subs: data.data.subs,
    totalViews: data.data.totalViews,
    videoCount: data.data.videoCount,
    medianViews: data.data.medianViews,
    topVideos,
    competitors: data.data.competitors,
    next100k: data.data.next100k,
    insights: insights.data,
    museCommand: row.museCommand,
    usedFallback: row.usedFallback === 1,
    fromCache: cache.fromCache,
    cacheNotice: cache.cacheNotice,
    fetchedAt: row.fetchedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/* ---------- Live trend fetch (once per plan, cached 24h) ---------- */

const TRENDS_URL = "https://channel-analyzer.misaalstudioofficial.workers.dev/trends";
const TREND_CACHE_MS = 24 * 60 * 60 * 1000;

const COUNTRY_CODES: Record<string, string> = {
  usa: "US", "united states": "US", "united states of america": "US", america: "US",
  uk: "GB", "united kingdom": "GB", england: "GB", scotland: "GB", wales: "GB", britain: "GB", "great britain": "GB",
  canada: "CA", australia: "AU", "new zealand": "NZ", ireland: "IE",
  "saudi arabia": "SA", uae: "AE", "united arab emirates": "AE", dubai: "AE", qatar: "QA", kuwait: "KW",
  oman: "OM", bahrain: "BH", pakistan: "PK", india: "IN", bangladesh: "BD", "sri lanka": "LK", nepal: "NP",
  egypt: "EG", jordan: "JO", lebanon: "LB", iraq: "IQ", morocco: "MA", algeria: "DZ", tunisia: "TN",
  germany: "DE", france: "FR", spain: "ES", italy: "IT", netherlands: "NL", belgium: "BE", sweden: "SE",
  norway: "NO", denmark: "DK", finland: "FI", poland: "PL", portugal: "PT", greece: "GR", turkey: "TR",
  russia: "RU", ukraine: "UA", romania: "RO", hungary: "HU", austria: "AT", switzerland: "CH",
  brazil: "BR", mexico: "MX", argentina: "AR", colombia: "CO", chile: "CL", peru: "PE", venezuela: "VE",
  "south africa": "ZA", nigeria: "NG", kenya: "KE", ghana: "GH", ethiopia: "ET",
  indonesia: "ID", malaysia: "MY", singapore: "SG", philippines: "PH", thailand: "TH", vietnam: "VN",
  japan: "JP", "south korea": "KR", korea: "KR", china: "CN", "hong kong": "HK", taiwan: "TW",
  afghanistan: "AF", iran: "IR", israel: "IL", yemen: "YE", sudan: "SD", libya: "LY",
};
function regionCodeFor(country: string): string {
  const key = country.trim().toLowerCase().replace(/^the\s+/, "");
  if (/^[a-z]{2}$/.test(key)) return key.toUpperCase();
  return COUNTRY_CODES[key] ?? "US";
}

const LANGUAGE_CODES: Record<string, string> = {
  english: "en", urdu: "ur", arabic: "ar", hindi: "hi", spanish: "es", french: "fr", german: "de",
  portuguese: "pt", italian: "it", dutch: "nl", russian: "ru", turkish: "tr", persian: "fa", farsi: "fa",
  pashto: "ps", punjabi: "pa", bengali: "bn", bangla: "bn", tamil: "ta", telugu: "te", marathi: "mr",
  gujarati: "gu", kannada: "kn", malayalam: "ml", sinhala: "si", nepali: "ne", indonesian: "id",
  malay: "ms", tagalog: "tl", filipino: "fil", thai: "th", vietnamese: "vi", japanese: "ja",
  korean: "ko", chinese: "zh", mandarin: "zh", swahili: "sw", hausa: "ha", yoruba: "yo", amharic: "am",
  polish: "pl", ukrainian: "uk", romanian: "ro", greek: "el", czech: "cs", hungarian: "hu", swedish: "sv",
};
function languageCodeFor(language: string): string {
  const key = language.trim().toLowerCase();
  if (/^[a-z]{2,3}$/.test(key)) return key;
  return LANGUAGE_CODES[key] ?? "en";
}

// Broad beginner-friendly search phrases for suggest-for-me, in-language
// where we know the language; the lang parameter does the rest.
const BEGINNER_QUERIES: Record<string, string> = {
  en: "beginner tips and ideas",
  ur: "ابتدائی افراد کے لیے آسان ٹپس",
  ar: "نصائح سهلة للمبتدئين",
  hi: "शुरुआती लोगों के लिए आसान टिप्स",
  es: "consejos fáciles para principiantes",
  fr: "conseils faciles pour débutants",
  de: "einfache Tipps für Anfänger",
  pt: "dicas fáceis para iniciantes",
  tr: "yeni başlayanlar için kolay ipuçları",
  id: "tips mudah untuk pemula",
  bn: "নতুনদের জন্য সহজ টিপস",
};

const workerTrendsSchema = z.object({
  query: z.string().catch(""),
  region: z.string().catch(""),
  lang: z.string().catch(""),
  fetchedAt: z.string().catch(""),
  videos: z
    .array(
      z.object({
        title: z.string().catch(""),
        channel: z.string().catch(""),
        views: z.number().catch(0),
        published: z.string().catch(""),
        thumbnail: z.string().catch(""),
        videoId: z.string().catch(""),
        url: z.string().catch(""),
      }),
    )
    .catch([]),
});

// Plain-English pattern takeaways computed only from the returned videos —
// deterministic, so no invented trend claims can slip in.
function trendTakeaways(videos: TrendEvidence["videos"], regionLabel: string): string[] {
  const takeaways: string[] = [];
  const top = videos[0];
  if (!top) return takeaways;
  takeaways.push(
    `The strongest recent video in this topic for ${regionLabel} is “${top.title}” by ${top.channel} with ${fmt(top.views)} views — proof that viewers there are watching this topic right now.`,
  );
  const sorted = [...videos].map((v) => v.views).sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  if (videos.length >= 3 && median > 0) {
    takeaways.push(
      `It is not just one hit: a typical video in this top list reached about ${fmt(median)} views, so there is real audience demand to aim at.`,
    );
  }
  const keywords = topKeywords(videos.map((v) => v.title)).slice(0, 4);
  if (keywords.length >= 2) {
    takeaways.push(
      `Words that keep appearing in these winning titles: ${keywords.join(", ")}. Use clear words like these in your own titles — learn the pattern, do not copy the video.`,
    );
  }
  const now = Date.now();
  const recent = videos.filter((v) => {
    const t = Date.parse(v.published);
    return !Number.isNaN(t) && now - t < 90 * 24 * 60 * 60 * 1000;
  }).length;
  if (recent >= 2 && takeaways.length < 3) {
    takeaways.push(
      `${recent} of these top videos were published in the last 3 months, so this topic is active now — not old news.`,
    );
  }
  const channels = new Set(videos.map((v) => v.channel).filter(Boolean)).size;
  if (channels >= 3 && takeaways.length < 3) {
    takeaways.push(
      `These wins come from ${channels} different channels, which means viewers follow the topic, not only one famous creator — a new channel can join in.`,
    );
  }
  return takeaways.slice(0, 3);
}

/* Fetch live trend evidence for a plan. Never throws: any failure returns
   status "unavailable" so the plan is still generated from the answers.
   Cache hits (24h, keyed by normalized query+region+lang) never call the
   Worker and never count against daily limits. */
async function fetchTrendEvidence(ctx: Ctx, a: Answers): Promise<TrendEvidence> {
  const regionLabel = a.targetCountries[0] ?? a.country;
  const region = regionCodeFor(regionLabel);
  const lang = languageCodeFor(a.language);
  const query =
    a.suggestForMe || !a.interest.trim()
      ? (BEGINNER_QUERIES[lang] ?? BEGINNER_QUERIES.en ?? "beginner tips and ideas")
      : a.interest.trim();
  const unavailable: TrendEvidence = {
    status: "unavailable",
    query,
    region,
    regionLabel,
    lang,
    fromCache: false,
    fetchedAt: new Date().toISOString(),
    videos: [],
    takeaways: [],
  };
  try {
    const db = ctx.db<typeof schema>();
    const cacheKey = `${query.toLowerCase().replace(/\s+/g, " ")}|${region}|${lang}`;
    const [cached] = await db
      .select()
      .from(schema.trendCache)
      .where(eq(schema.trendCache.cacheKey, cacheKey))
      .limit(1);
    if (cached && Date.now() - cached.fetchedAt.getTime() < TREND_CACHE_MS) {
      const parsed = parseTrendJson(cached.dataJson);
      if (parsed && parsed.status === "ok") {
        // Region label follows this visitor's target country wording.
        return { ...parsed, regionLabel, fromCache: true };
      }
    }
    const res = await fetch(
      `${TRENDS_URL}?q=${encodeURIComponent(query)}&region=${encodeURIComponent(region)}&lang=${encodeURIComponent(lang)}`,
      { signal: AbortSignal.timeout(25000) },
    );
    if (!res.ok) return unavailable;
    const parsed = workerTrendsSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return unavailable;
    const rawVideos = parsed.data.videos.filter((v) => v.title).slice(0, 8);
    if (rawVideos.length === 0) return unavailable;

    // Own the thumbnail bytes, same rule as channel analyses.
    const keyHash = (await sha256Hex(cacheKey)).slice(0, 16);
    const videos: TrendEvidence["videos"] = await Promise.all(
      rawVideos.map(async (v, i) => {
        let thumbnailBlobKey: string | null = null;
        let hostOk = false;
        try {
          const host = new URL(v.thumbnail).hostname;
          hostOk = host === "i.ytimg.com" || host.endsWith(".ytimg.com") || host.endsWith(".ggpht.com");
        } catch {
          hostOk = false;
        }
        if (v.thumbnail && hostOk) {
          try {
            const img = await fetch(v.thumbnail, { signal: AbortSignal.timeout(15000) });
            const type = img.headers.get("content-type") ?? "";
            if (img.ok && type.startsWith("image/")) {
              const key = `trend-thumb-${keyHash}-${i}.jpg`;
              await ctx.blobs.put(key, new Uint8Array(await img.arrayBuffer()), { contentType: type });
              thumbnailBlobKey = key;
            }
          } catch {
            thumbnailBlobKey = null;
          }
        }
        return {
          title: v.title,
          channel: v.channel,
          views: v.views,
          published: v.published,
          videoId: v.videoId,
          // Only ever link to YouTube watch pages.
          url:
            /^https:\/\/(www\.)?youtube\.com\/watch\?/.test(v.url) || /^https:\/\/youtu\.be\//.test(v.url)
              ? v.url
              : v.videoId
                ? `https://www.youtube.com/watch?v=${encodeURIComponent(v.videoId)}`
                : "",
          thumbnailBlobKey,
        };
      }),
    );

    const fetchedAt = parsed.data.fetchedAt && !Number.isNaN(Date.parse(parsed.data.fetchedAt))
      ? new Date(parsed.data.fetchedAt).toISOString()
      : new Date().toISOString();
    const evidence: TrendEvidence = {
      status: "ok",
      query,
      region,
      regionLabel,
      lang,
      fromCache: false,
      fetchedAt,
      videos,
      takeaways: trendTakeaways(videos, regionLabel),
    };
    await db
      .insert(schema.trendCache)
      .values({ cacheKey, query, region, lang, dataJson: JSON.stringify(evidence), fetchedAt: new Date(fetchedAt) })
      .onConflictDoUpdate({
        target: schema.trendCache.cacheKey,
        set: { dataJson: JSON.stringify(evidence), fetchedAt: new Date(fetchedAt) },
      });
    return evidence;
  } catch {
    return unavailable;
  }
}

export const Actions = {
  generatePlan: defineAction({
    description:
      "Generates a YouTube channel starter plan from a visitor's answers plus live trend evidence (real top recent videos for their topic in their first target country, cached 24h): 3 niches, format, month-by-month plan, first 10 videos, copy-paste Muse command. Saves it so it can be reopened.",
    request: answersSchema.extend({
      visitorId: z.string().trim().max(100).default(""),
    }),
    response: z.object({ plan: planRecordSchema, accessToken: z.string(), deduped: z.boolean() }),
    async handler(ctx, rawArgs) {
      const { visitorId, ...answerFields } = rawArgs;
      const args = normalizeAnswers(answerFields);
      if (!args.residenceCountry) throw new Error("Tell us which country you live in.");
      if (args.targetCountries.length === 0)
        throw new Error("Tell us which countries you want viewers from.");
      const db = ctx.db<typeof schema>();
      // Dedupe: identical answers recently already produced a plan — clone
      // it under a fresh private token instead of spending quota again.
      const answersHash = await sha256Hex(JSON.stringify(args));
      const [existing] = await db
        .select()
        .from(schema.plans)
        .where(
          and(
            eq(schema.plans.answersHash, answersHash),
            gt(schema.plans.createdAt, new Date(Date.now() - PLAN_DEDUPE_MS)),
          ),
        )
        .orderBy(desc(schema.plans.id))
        .limit(1);
      if (existing) {
        const accessToken = crypto.randomUUID() + crypto.randomUUID();
        const [clone] = await db
          .insert(schema.plans)
          .values({
            headline: existing.headline,
            answersJson: existing.answersJson,
            planJson: existing.planJson,
            museCommand: existing.museCommand,
            accessToken,
            answersHash,
            trendJson: existing.trendJson,
            usedFallback: existing.usedFallback,
          })
          .returning();
        if (!clone) throw new Error("Could not save your plan. Please try again.");
        ctx.invalidateQueries();
        return {
          plan: {
            id: clone.id,
            headline: clone.headline,
            answers: args,
            plan: planContentSchema.parse(JSON.parse(clone.planJson)),
            trend: await toTrendRecord(ctx, parseTrendJson(clone.trendJson)),
            museCommand: clone.museCommand,
            usedFallback: clone.usedFallback === 1,
            createdAt: clone.createdAt.toISOString(),
          },
          accessToken,
          deduped: true,
        };
      }
      const vKey = await visitorKey(visitorId);
      await checkQuota(ctx, "plan", vKey);
      await recordUsage(ctx, "plan", vKey);
      // One live trend check per fresh plan (24h cache inside). It never
      // blocks the plan: failure returns "unavailable" evidence instead.
      const trend = await fetchTrendEvidence(ctx, args);
      let content: PlanContent;
      let usedFallback = false;
      try {
        content = await generateContent(ctx, args, trend);
        // Guard the month count: trim or extend from the fallback if needed.
        if (content.monthlyPlan.length !== args.timeframeMonths) {
          const fb = fallbackPlan(args, trend);
          content = {
            ...content,
            monthlyPlan:
              content.monthlyPlan.length > args.timeframeMonths
                ? content.monthlyPlan.slice(0, args.timeframeMonths)
                : [...content.monthlyPlan, ...fb.monthlyPlan.slice(content.monthlyPlan.length)],
          };
        }
      } catch {
        content = fallbackPlan(args, trend);
        usedFallback = true;
      }
      const museCommand = buildMuseCommand(args, content, trend);
      const headline =
        args.suggestForMe || !args.interest
          ? `${args.language} channel plan for ${args.country}`
          : `${args.interest} — ${args.language} channel plan`;
      const accessToken = crypto.randomUUID() + crypto.randomUUID();
      const [row] = await db
        .insert(schema.plans)
        .values({
          headline,
          answersJson: JSON.stringify(args),
          planJson: JSON.stringify(content),
          museCommand,
          accessToken,
          answersHash,
          trendJson: JSON.stringify(trend),
          usedFallback: usedFallback ? 1 : 0,
        })
        .returning();
      if (!row) throw new Error("Could not save your plan. Please try again.");
      ctx.invalidateQueries();
      return {
        plan: {
          id: row.id,
          headline: row.headline,
          answers: args,
          plan: content,
          trend: await toTrendRecord(ctx, trend),
          museCommand,
          usedFallback,
          createdAt: row.createdAt.toISOString(),
        },
        accessToken,
        deduped: false,
      };
    },
  }),

  listPlans: defineAction({
    description:
      "Lists only the saved YouTube channel plans whose private access tokens the caller presents (tokens are issued at generation and kept in the visitor's browser), newest first.",
    request: z.object({
      tokens: z.array(z.string().min(20).max(100)).max(50).default([]),
      limit: z.number().int().positive().max(50).default(20),
    }),
    response: z.object({ plans: z.array(planRecordSchema) }),
    async handler(ctx, args) {
      if (args.tokens.length === 0) return { plans: [] };
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.plans)
        .where(inArray(schema.plans.accessToken, args.tokens))
        .orderBy(desc(schema.plans.id))
        .limit(args.limit);
      const plans: z.infer<typeof planRecordSchema>[] = [];
      for (const row of rows) {
        const answers = answersSchema.safeParse(JSON.parse(row.answersJson));
        const plan = planContentSchema.safeParse(JSON.parse(row.planJson));
        if (!answers.success || !plan.success) continue;
        plans.push({
          id: row.id,
          headline: row.headline,
          answers: normalizeAnswers(answers.data),
          plan: plan.data,
          trend: await toTrendRecord(ctx, parseTrendJson(row.trendJson)),
          museCommand: row.museCommand,
          usedFallback: row.usedFallback === 1,
          createdAt: row.createdAt.toISOString(),
        });
      }
      return { plans };
    },
  }),

  deletePlan: defineAction({
    description: "Deletes one saved YouTube channel plan when the caller presents that plan's private access token.",
    request: z.object({ id: z.number().int().positive(), token: z.string().min(20).max(100) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.plans).where(and(eq(schema.plans.id, args.id), eq(schema.plans.accessToken, args.token)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  analyzeChannel: defineAction({
    description:
      "Runs a real-time analysis of an existing YouTube channel from just its public link or @handle: live public stats, top videos, what's working, next 5 video ideas, and a copy-paste Muse growth command. Saves it privately for the caller.",
    request: z.object({
      channelInput: z
        .string()
        .trim()
        .min(1, "Paste your channel link or handle — with or without the @.")
        .max(300, "That link looks too long. Paste your channel link or just your handle."),
      visitorId: z.string().trim().max(100).default(""),
      forceRefresh: z.boolean().default(false),
    }),
    response: z.object({ analysis: analysisRecordSchema, accessToken: z.string() }),
    async handler(ctx, args) {
      const input = normalizeChannelInput(args.channelInput);
      const db = ctx.db<typeof schema>();
      const channelKey = channelKeyForInput(input);
      // Cache: a recent result for this same channel is served again
      // (cloned under a fresh private token) instead of re-fetching.
      // A forced refresh inside the cooldown also gets the cached result,
      // with a plain notice — fresh fetches are at most every 30 minutes
      // per channel, and normal repeats reuse data for up to 6 hours.
      const [cached] = await db
        .select()
        .from(schema.analyses)
        .where(eq(schema.analyses.channelKey, channelKey))
        .orderBy(desc(schema.analyses.fetchedAt))
        .limit(1);
      if (cached) {
        const ageMs = Date.now() - cached.fetchedAt.getTime();
        const withinCache = ageMs < ANALYSIS_CACHE_MS;
        const withinCooldown = ageMs < ANALYSIS_REFRESH_COOLDOWN_MS;
        if ((withinCache && !args.forceRefresh) || (args.forceRefresh && withinCooldown)) {
          const accessToken = crypto.randomUUID() + crypto.randomUUID();
          const [clone] = await db
            .insert(schema.analyses)
            .values({
              channelName: cached.channelName,
              input,
              dataJson: cached.dataJson,
              insightsJson: cached.insightsJson,
              museCommand: cached.museCommand,
              accessToken,
              channelKey,
              usedFallback: cached.usedFallback,
              fetchedAt: cached.fetchedAt,
            })
            .returning();
          if (!clone) throw new Error("Could not save your analysis. Please try again.");
          ctx.invalidateQueries();
          const fetchedLabel = cached.fetchedAt.toLocaleString("en-GB", {
            day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
          });
          const analysis = await toAnalysisRecord(ctx, clone, {
            fromCache: true,
            cacheNotice: args.forceRefresh
              ? `This channel was fetched recently (${fetchedLabel}), so we are showing that result to protect our free quota. Fresh refresh opens about 30 minutes after the last fetch.`
              : `Showing the recent saved result for this channel, fetched ${fetchedLabel}. Use “Refresh live data” for a fresh fetch (available 30 minutes after the last one).`,
          });
          if (!analysis) throw new Error("Could not read back your analysis. Please try again.");
          return { analysis, accessToken };
        }
      }
      const vKey = await visitorKey(args.visitorId);
      await checkQuota(ctx, "analysis", vKey);
      let res: Response;
      try {
        res = await fetch(`${ANALYZER_URL}?channel=${encodeURIComponent(input)}`, {
          signal: AbortSignal.timeout(45000),
        });
      } catch {
        throw new Error("Live analysis could not connect just now. Please check the link and try again in a minute.");
      }
      if (!res.ok) {
        if (res.status === 400) {
          throw new Error(
            "That doesn't look like a channel link or handle. Paste your full channel link (for example youtube.com/@yourchannel) or just your handle, with or without the @.",
          );
        }
        if (res.status === 404) {
          throw new Error("We couldn't find that channel. Check the link or handle spelling and try again.");
        }
        throw new Error("Live analysis is busy right now. Please try again in a minute.");
      }
      const parsed = workerDataSchema.safeParse(await res.json().catch(() => null));
      if (!parsed.success) {
        throw new Error("Live analysis returned something we could not read. Please try again in a minute.");
      }
      const d = parsed.data;
      await recordUsage(ctx, "analysis", vKey);
      const fetchedAt = new Date();
      const accessToken = crypto.randomUUID() + crypto.randomUUID();

      let insights: Insights;
      let usedFallback = false;
      try {
        insights = await generateInsights(ctx, d);
      } catch {
        insights = fallbackInsights(d);
        usedFallback = true;
      }
      const museCommand = buildGrowthCommand(input, d, insights);

      // Own the thumbnail bytes: copy them into blob storage so the report
      // never depends on a remote image URL. Missing thumbnails stay null.
      const topVideos: StoredAnalysis["topVideos"] = await Promise.all(
        d.top_videos.slice(0, 5).map(async (v, i) => {
          let thumbnailBlobKey: string | null = null;
          // Only ever fetch thumbnails from YouTube's own image hosts.
          let thumbnailHostOk = false;
          try {
            const host = new URL(v.thumbnail).hostname;
            thumbnailHostOk = host === "i.ytimg.com" || host.endsWith(".ytimg.com") || host.endsWith(".ggpht.com");
          } catch {
            thumbnailHostOk = false;
          }
          if (v.thumbnail && thumbnailHostOk) {
            try {
              const img = await fetch(v.thumbnail, { signal: AbortSignal.timeout(15000) });
              const type = img.headers.get("content-type") ?? "";
              if (img.ok && type.startsWith("image/")) {
                const key = `analysis-thumb-${accessToken.slice(0, 12)}-${i}.jpg`;
                await ctx.blobs.put(key, new Uint8Array(await img.arrayBuffer()), { contentType: type });
                thumbnailBlobKey = key;
              }
            } catch {
              thumbnailBlobKey = null;
            }
          }
          return { title: v.title, views: v.views, published: v.published, likes: v.likes, thumbnailBlobKey };
        }),
      );

      const stored: StoredAnalysis = {
        channel: d.channel,
        subs: d.subs,
        totalViews: d.total_views,
        videoCount: d.video_count,
        medianViews: d.median_views,
        topVideos,
        competitors: d.competitors.slice(0, 3).map((c) => ({
          channel: c.channel,
          subs: c.subs,
          totalViews: c.total_views,
          videoCount: c.video_count,
          avgViewsPerVideo: c.avg_views_per_video,
        })),
        next100k: {
          gap: d.next_100k.gap,
          videosAtMedian: d.next_100k.videos_at_median,
          videosIf3xMedian: d.next_100k.videos_if_3x_median,
        },
      };

      const [row] = await db
        .insert(schema.analyses)
        .values({
          channelName: d.channel,
          input,
          dataJson: JSON.stringify(stored),
          insightsJson: JSON.stringify(insights),
          museCommand,
          accessToken,
          channelKey,
          usedFallback: usedFallback ? 1 : 0,
          fetchedAt,
        })
        .returning();
      if (!row) throw new Error("Could not save your analysis. Please try again.");
      ctx.invalidateQueries();
      const analysis = await toAnalysisRecord(ctx, row);
      if (!analysis) throw new Error("Could not read back your analysis. Please try again.");
      return { analysis, accessToken };
    },
  }),

  listAnalyses: defineAction({
    description:
      "Lists only the saved channel analyses whose private access tokens the caller presents (tokens are issued at analysis time and kept in the visitor's browser), newest first.",
    request: z.object({
      tokens: z.array(z.string().min(20).max(100)).max(50).default([]),
      limit: z.number().int().positive().max(50).default(20),
    }),
    response: z.object({ analyses: z.array(analysisRecordSchema) }),
    async handler(ctx, args) {
      if (args.tokens.length === 0) return { analyses: [] };
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.analyses)
        .where(inArray(schema.analyses.accessToken, args.tokens))
        .orderBy(desc(schema.analyses.id))
        .limit(args.limit);
      const analyses: AnalysisRecord[] = [];
      for (const row of rows) {
        const record = await toAnalysisRecord(ctx, row);
        if (record) analyses.push(record);
      }
      return { analyses };
    },
  }),

  deleteAnalysis: defineAction({
    description: "Deletes one saved channel analysis when the caller presents that analysis's private access token.",
    request: z.object({ id: z.number().int().positive(), token: z.string().min(20).max(100) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.analyses)
        .where(and(eq(schema.analyses.id, args.id), eq(schema.analyses.accessToken, args.token)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
