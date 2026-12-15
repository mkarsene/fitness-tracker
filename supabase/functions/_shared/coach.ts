// Coach chat: Claude answers questions about the user's progress and can look
// things up in the database with READ-ONLY SQL (run as the coach_reader role).
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { anthropic, CLAUDE_MODEL, countUsage } from "./claude.ts";
import { getDaily, getPlan, getProfile, type PlanRow, progressFor, saveLogs } from "./data.ts";
import type { Progress } from "./logic.ts";
import { BodyWeight, Meal, MealType, Workout } from "./schemas.ts";
import { sql } from "./db.ts";
import { HttpError } from "./http.ts";
import { addDays, localDate, localTime, weekday } from "./logic.ts";

const MAX_TOOL_ROUNDS = 6;
const MAX_ROWS = 200;
const MAX_RESULT_CHARS = 20_000;
const HISTORY_TURNS = 20;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const COACH_SYSTEM = `You are the personal coach inside a calisthenics and nutrition app used by one person. They ask you about their progress, training, food and weight.
You get an overview of their profile, plan and current levels. For anything more specific, look it up with the query_database tool (read-only PostgreSQL SELECT). Check the data before answering questions about what happened; never invent numbers.
Database (PostgreSQL; dates are the user's local dates):
- profile(answers jsonb, timezone): onboarding answers (age, sex, height_cm, weight_kg = starting weight, target_weight_kg, injuries, diet_avoid, fitness test, session_minutes...).
- plan_versions(id, created_at, status 'proposed'|'active'|'archived'|'rejected', source, plan jsonb, change_summary, baseline jsonb {ladder_id: step_index at activation}, activated_at). plan has targets{kcal,protein_g,carbs_g,fat_g,water_l}, goals{target_weight_kg,target_date,skills[]}, schedule{training_weekdays (0=Sun), session_minutes}, ladders[{id,name,category,steps[{name,sets,target,unit,advance_after_sessions,travel{...}}]}], meal_plan.
- daily_plans(date, plan jsonb {session_type, duration_min, note, blocks[{ladder_id,name,sets,target,unit}], food{kcal,protein_g,focus}}, generated_by).
- workouts(id, date, mode 'home'|'travel', skipped bool, effort 1-10, duration_min, notes, entries jsonb [{ladder_id, name, step_index, unit, target, sets: [reps or seconds per set]}], deleted bool). A home session "hits" a level when at least the step's number of sets reach its target; advance_after_sessions hits in a row move up one level. Travel and skipped sessions don't count.
- body_weights(id, date, kg, deleted bool).
- meals(id, date, meal_type, description, kcal, protein_g, deleted bool).
- checkins(id, created_at, kind, note, plan_version_id).
- chat_messages(created_at, role, content).
Always filter "not deleted". Use jsonb_array_elements for entries/sets. Keep queries small and specific.
Logging: when the user tells you what they ate, what they weigh, or what training they did, save it right away with log_meal, log_weight or log_workout (estimate kcal and protein realistically from the description; for workouts use the ladder ids from "Current levels" and give the reps or seconds of each set). Then confirm in one short sentence what you saved, including your estimates, so they can correct you. Log each thing once; if they correct you, log the corrected version and tell them to tap Undo on the wrong one. Dates default to today; only use another date (at most 14 days back) when they say so.
Answer in plain, short, friendly sentences (no markdown tables or headings; **bold** is fine for key numbers). Give concrete next steps when useful. General guidance only, not medical advice: suggest a doctor for pain, illness or anything medical.`;

const TOOLS: Anthropic.Beta.BetaToolUnion[] = [{
  name: "query_database",
  description: "Run ONE read-only PostgreSQL SELECT (or WITH ... SELECT) against the user's fitness data and get the rows back as JSON (max 200 rows). Use it to look up workouts, weights, meals, plans and daily plans.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      sql: { type: "string", description: "A single SELECT statement, no semicolon." },
      purpose: { type: "string", description: "Very short description shown to the user, e.g. 'Checked 6 weeks of weigh-ins'." },
    },
    required: ["sql", "purpose"],
    additionalProperties: false,
  },
}];

const nullable = (t: Record<string, unknown>) => ({ anyOf: [t, { type: "null" }] });
const DATE = nullable({ type: "string", description: "YYYY-MM-DD; null for today" });
TOOLS.push(
  {
    name: "log_meal",
    description: "Save a meal or snack the user ate to their food log.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        date: DATE,
        meal_type: { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"] },
        description: { type: "string", description: "What they ate, with amounts, e.g. '2 eggs, 60 g wholegrain bread, 1 apple'" },
        kcal: { type: "integer" },
        protein_g: { type: "integer" },
      },
      required: ["date", "meal_type", "description", "kcal", "protein_g"],
      additionalProperties: false,
    },
  },
  {
    name: "log_weight",
    description: "Save a body-weight measurement in kg.",
    strict: true,
    input_schema: {
      type: "object",
      properties: { date: DATE, kg: { type: "number" } },
      required: ["date", "kg"],
      additionalProperties: false,
    },
  },
  {
    name: "log_workout",
    description: "Save a workout (or a skipped session) to the training log. Level progress is computed by the app from home sessions.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        date: DATE,
        mode: { type: "string", enum: ["home", "travel"], description: "home = with bar/bands, travel = no equipment" },
        skipped: { type: "boolean" },
        effort: nullable({ type: "integer", description: "1 easy - 10 max" }),
        duration_min: nullable({ type: "integer" }),
        notes: nullable({ type: "string" }),
        entries: {
          type: "array",
          items: {
            type: "object",
            properties: {
              ladder_id: nullable({ type: "string", description: "pull, push, legs, core... or null for other exercises" }),
              name: { type: "string" },
              unit: { type: "string", enum: ["reps", "seconds"] },
              sets: { type: "array", items: { type: "integer" }, description: "reps (or seconds) done in each set" },
            },
            required: ["ladder_id", "name", "unit", "sets"],
            additionalProperties: false,
          },
        },
      },
      required: ["date", "mode", "skipped", "effort", "duration_min", "notes", "entries"],
      additionalProperties: false,
    },
  },
);

export interface Action { table: "workouts" | "weights" | "meals"; id: string; label: string }

/** Turns a log_* tool call into a validated row (same rules as manual logging) and saves it. */
async function logAction(name: string, input: Record<string, unknown>, ctx: { today: string; active: PlanRow | null; progress: Progress | null }): Promise<Action> {
  const date = typeof input.date === "string" && input.date ? input.date : ctx.today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > ctx.today || date < addDays(ctx.today, -14)) {
    throw new Error(`date must be between ${addDays(ctx.today, -14)} and ${ctx.today}`);
  }
  const base = { id: crypto.randomUUID(), date, updated_at: new Date().toISOString(), deleted: false };
  if (name === "log_meal") {
    const m = Meal.parse({ ...base, meal_type: MealType.parse(input.meal_type), description: input.description, kcal: input.kcal, protein_g: input.protein_g, advice: null });
    await saveLogs({ meals: [m], weights: [], workouts: [] });
    return { table: "meals", id: m.id, label: `${m.meal_type}: ${m.description} (${m.kcal} kcal, ${m.protein_g} g protein)` };
  }
  if (name === "log_weight") {
    const w = BodyWeight.parse({ ...base, kg: Math.round(Number(input.kg) * 10) / 10 });
    await saveLogs({ weights: [w], meals: [], workouts: [] });
    return { table: "weights", id: w.id, label: `weight ${w.kg} kg` };
  }
  if (name === "log_workout") {
    const entries = (Array.isArray(input.entries) ? input.entries : []).map((e: Record<string, unknown>) => {
      const ladder = ctx.active?.plan.ladders.find((l) => l.id === e.ladder_id) ?? null;
      const stepIndex = ladder ? ctx.progress?.[ladder.id]?.step_index ?? ladder.start_step : null;
      const step = ladder && stepIndex != null ? ladder.steps[stepIndex] : null;
      // Ladder exercises are recorded at the current level, so progression counts them correctly.
      return {
        ladder_id: ladder?.id ?? null,
        name: String(e.name ?? step?.name ?? "Exercise"),
        step_index: stepIndex,
        unit: step && input.mode === "home" ? step.unit : e.unit,
        target: step ? (input.mode === "home" ? step.target : step.travel.target) : Math.max(0, ...((e.sets as number[]) ?? [0])),
        sets: e.sets,
      };
    });
    const w = Workout.parse({ ...base, mode: input.mode, skipped: input.skipped === true, effort: input.effort ?? null, duration_min: input.duration_min ?? null, notes: input.notes ?? null, entries });
    await saveLogs({ workouts: [w], weights: [], meals: [] });
    return { table: "workouts", id: w.id, label: w.skipped ? "skipped session" : `${w.mode === "travel" ? "no-equipment " : ""}workout: ${w.entries.map((e) => `${e.name} ${e.sets.join("/")}`).join(", ")}` };
  }
  throw new Error("Unknown tool");
}

export async function undoAction(table: Action["table"], id: string): Promise<void> {
  const t = { workouts: "workouts", weights: "body_weights", meals: "meals" }[table];
  await sql`update ${sql(t)} set deleted = true, updated_at = now() where id = ${id}`;
}

/** Runs Claude's SQL safely: one statement, read-only transaction, restricted role, timeout, row cap. */
export async function runReadOnlyQuery(query: string): Promise<{ rows: unknown[]; truncated: boolean }> {
  const q = query.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(q)) throw new Error("Only SELECT queries are allowed.");
  if (q.includes(";")) throw new Error("Only one statement is allowed.");
  if (q.length > 4000) throw new Error("Query too long.");
  return await sql.begin(async (tx) => {
    await tx`set transaction read only`;
    await tx`set local statement_timeout = '5s'`;
    await tx`set local role coach_reader`;
    const rows = await tx.unsafe(`select * from (${q}) as coach_query limit ${MAX_ROWS + 1}`);
    return { rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
  });
}

async function overview(): Promise<string> {
  const profile = await getProfile();
  if (!profile) return "The user has not finished onboarding yet.";
  const tz = profile.timezone;
  const today = localDate(tz);
  const active = await getPlan("active");
  const [progress, daily] = await Promise.all([progressFor(active, tz), getDaily(today)]);
  const levels = active && progress
    ? active.plan.ladders.map((l) => {
      const p = progress[l.id];
      const s = l.steps[p.step_index];
      return `${l.name}: level ${p.step_index + 1}/${l.steps.length} "${s.name}" (${s.sets}x${s.target}${s.unit === "seconds" ? "s" : ""}), streak ${p.streak}/${p.needed}${p.history.length ? `, levelled up on ${p.history.map((h) => h.date).join(", ")}` : ""}`;
    }).join("\n")
    : "no active plan";
  return [
    `Now: ${today} (${DAYS[weekday(today)]}) ${localTime(tz)}, time zone ${tz}.`,
    `Profile: ${JSON.stringify(profile.answers)}`,
    active ? `Active plan (since ${active.activated_at}): targets ${JSON.stringify(active.plan.targets)}; goals ${JSON.stringify(active.plan.goals)}; schedule ${JSON.stringify(active.plan.schedule)}` : "",
    `Current levels:\n${levels}`,
    daily ? `Today's plan: ${daily.plan.session_type}, ${daily.plan.duration_min} min, food ${JSON.stringify(daily.plan.food)}. Note: ${daily.plan.note}` : "",
  ].filter(Boolean).join("\n");
}

export async function chatHistory(limit = 50) {
  const rows = await sql`select id, created_at, role, content, meta from chat_messages order by id desc limit ${limit}`;
  return rows.reverse();
}

export async function clearChat() {
  await sql`delete from chat_messages`;
}

export async function chat(message: string) {
  await countUsage("chat");
  const history = await sql<{ role: "user" | "assistant"; content: string }[]>`
    select role, content from (select id, role, content from chat_messages order by id desc limit ${HISTORY_TURNS}) h order by id`;
  await sql`insert into chat_messages (role, content) values ('user', ${message})`;

  // History as plain text turns; the overview rides with the new question so the system prompt stays cacheable.
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  for (const h of history) {
    const last = messages.at(-1);
    if (last && last.role === h.role) last.content = `${last.content}\n\n${h.content}`;
    else messages.push({ role: h.role, content: h.content });
  }
  if (messages[0]?.role === "assistant") messages.shift();
  const question = `<app_overview>\n${await overview()}\n</app_overview>\n\n${message}`;
  if (messages.at(-1)?.role === "user") messages.push({ role: "assistant", content: "(no answer)" });
  messages.push({ role: "user", content: question });

  const purposes: string[] = [];
  const actions: Action[] = [];
  const profile = await getProfile();
  const today = localDate(profile?.timezone ?? "UTC");
  const active = await getPlan("active");
  const progress = await progressFor(active, profile?.timezone ?? "UTC");
  let answer = "";
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await anthropic().beta.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: 8000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: COACH_SYSTEM, cache_control: { type: "ephemeral" } }],
        tools: TOOLS,
        tool_choice: { type: "auto" },
        output_config: { effort: "medium" },
        messages,
      });
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) throw new HttpError(503, "Claude is busy right now. Try again in a minute.");
      if (err instanceof Anthropic.AuthenticationError) throw new HttpError(503, "The server's Anthropic API key is invalid.");
      if (err instanceof Anthropic.APIConnectionError) throw new HttpError(503, "Could not reach Claude. Try again.");
      if (err instanceof Anthropic.APIError) throw new HttpError(502, `Claude API error (${err.status}).`);
      throw err;
    }
    if (res.stop_reason === "refusal") {
      answer = "Sorry, I can't help with that one. Try asking in a different way.";
      break;
    }
    messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || calls.length === 0) {
      answer = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
      break;
    }
    // Run every tool call, return all results in ONE user message.
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = await Promise.all(calls.map(async (c) => {
      if (c.name.startsWith("log_")) {
        try {
          const a = await logAction(c.name, c.input as Record<string, unknown>, { today, active, progress });
          actions.push(a);
          return { type: "tool_result" as const, tool_use_id: c.id, content: `Saved ${a.label}.` };
        } catch (e) {
          const msg = e instanceof z.ZodError ? e.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (e as Error).message;
          return { type: "tool_result" as const, tool_use_id: c.id, is_error: true, content: `Not saved: ${msg}` };
        }
      }
      const input = c.input as { sql?: unknown; purpose?: unknown };
      if (c.name !== "query_database" || typeof input.sql !== "string") {
        return { type: "tool_result" as const, tool_use_id: c.id, is_error: true, content: "Unknown tool or missing sql." };
      }
      if (typeof input.purpose === "string" && input.purpose) purposes.push(input.purpose.slice(0, 80));
      try {
        const r = await runReadOnlyQuery(input.sql);
        let text = JSON.stringify(r.rows);
        if (text.length > MAX_RESULT_CHARS) text = text.slice(0, MAX_RESULT_CHARS) + " …(cut; query fewer columns or rows)";
        return { type: "tool_result" as const, tool_use_id: c.id, content: `${r.rows.length} row(s)${r.truncated ? " (more exist, limited to 200)" : ""}: ${text}` };
      } catch (e) {
        return { type: "tool_result" as const, tool_use_id: c.id, is_error: true, content: `Query failed: ${(e as Error).message}` };
      }
    }));
    messages.push({ role: "user", content: results });
  }
  if (!answer) answer = "I couldn't put an answer together this time. Try asking again, a bit more specifically.";

  const meta = purposes.length || actions.length
    ? { queries: purposes.length, summary: purposes.join(" · "), actions }
    : null;
  const [row] = await sql`insert into chat_messages (role, content, meta) values ('assistant', ${answer}, ${meta ? sql.json(meta as never) : null})
                          returning id, created_at, role, content, meta`;
  return row;
}
