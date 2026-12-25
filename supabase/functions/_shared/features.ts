import { askJson, type Part } from "./ai.ts";
import { sql } from "./db.ts";
import { HttpError } from "./http.ts";
import { addDays, fallbackDaily, localDate, localTime, sum, weekday } from "./logic.ts";
import { DAILY_SYSTEM, MEAL_SYSTEM, PLAN_SYSTEM, SCAN_SYSTEM } from "./prompts.ts";
import { catchUp, composeDay, dayKind, strengthMinutes, tripOn } from "./routine.ts";
import { AiDailyPlan, checkDaily, checkPlan, type DailyPlan, MealAdvice, MealScan, type MealType, PlanResponse } from "./schemas.ts";
import type { z } from "zod";
import { getDaily, getPlan, getProfile, getRoutine, type PlanRow, progressFor, recentLogs } from "./data.ts";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const text = (t: string): Part => ({ type: "text", text: t });
const j = (v: unknown) => JSON.stringify(v);

async function requireProfile() {
  const p = await getProfile();
  if (!p) throw new HttpError(409, "Finish onboarding first.");
  return p;
}

function compactLogs(logs: Awaited<ReturnType<typeof recentLogs>>) {
  return {
    workouts: logs.workouts.map((w) => ({
      date: w.date, mode: w.mode, skipped: w.skipped, effort: w.effort, duration_min: w.duration_min, notes: w.notes,
      entries: w.entries.map((e) => ({ ladder: e.ladder_id, step: e.step_index, name: e.name, target: e.target, unit: e.unit, sets: e.sets })),
    })),
    weights: logs.weights.map((w) => ({ date: w.date, kg: w.kg })),
    meals: logs.meals.map((m) => ({ date: m.date, type: m.meal_type, what: m.description, kcal: m.kcal, protein_g: m.protein_g })),
  };
}

// ---------- Plan generation / revision ----------
export async function generatePlan(source: "onboarding" | "revision" | "checkin" | "replan", note: string | null): Promise<PlanRow> {
  const profile = await requireProfile();
  const today = localDate(profile.timezone);
  const routine = await getRoutine();
  const active = await getPlan("active");
  const proposed = await getPlan("proposed");
  const base = source === "revision" ? (proposed ?? active) : active;

  const parts = [
    `Today is ${today} (${DAYS[weekday(today)]}).`,
    `Onboarding answers:\n${j(profile.answers)}`,
    `Fixed week: calisthenics on ${routine.training_weekdays.map((d) => DAYS[d]).join(", ")}; rest on ${DAYS[routine.rest_weekday]}; stretching and cardio on the other days (added by the app). Strength part per session: at most ${strengthMinutes(routine)} minutes.`,
  ];
  if (base) {
    const logs = await recentLogs(28, today);
    parts.push(`Current plan (${base.status}):\n${j(base.plan)}`);
    parts.push(`Current ladder levels:\n${j(await progressFor(active, profile.timezone))}`);
    parts.push(`Last 4 weeks of logs:\n${j(compactLogs(logs))}`);
  }
  const ask = {
    onboarding: "Create their first complete plan.",
    revision: `Revise the plan as they ask: "${note ?? ""}".`,
    checkin: "Weekly check-in: review the last weeks and propose an updated plan (keep what works; adjust targets, schedule, and steps if progress or weight trend calls for it).",
    replan: `They asked to re-plan now${note ? `: "${note}"` : ""}. Propose an updated plan based on their progress.`,
  }[source];
  parts.push(ask);

  const res = await askJson({
    kind: "plan",
    system: PLAN_SYSTEM,
    content: [text(parts.join("\n\n"))],
    schema: PlanResponse,
    check: (r) => checkPlan(r.plan, routine.session_minutes),
    effort: "medium",
    maxTokens: 16000,
  });

  return await sql.begin(async (tx) => {
    // Only one pending proposal at a time.
    await tx`update plan_versions set status = 'rejected' where status = 'proposed'`;
    const [row] = await tx`
      insert into plan_versions (status, source, plan, change_summary)
      values ('proposed', ${source}, ${tx.json(res.plan as never)}, ${res.change_summary})
      returning id, status, source, plan, change_summary, baseline, activated_at, created_at`;
    if (source === "checkin" || source === "replan") {
      await tx`insert into checkins (kind, note, plan_version_id) values (${source === "checkin" ? "weekly" : "manual"}, ${note}, ${row.id})`;
    }
    return row as unknown as PlanRow;
  });
}

export async function acceptPlan(id: number): Promise<void> {
  const profile = await requireProfile();
  const active = await getPlan("active");
  const progress = await progressFor(active, profile.timezone);
  await sql.begin(async (tx) => {
    const [p] = await tx`select id, plan from plan_versions where id = ${id} and status = 'proposed' for update`;
    if (!p) throw new HttpError(404, "That plan is no longer pending.");
    // Keep earned levels for ladders that still exist; new ladders start at their start_step.
    const baseline: Record<string, number> = {};
    for (const l of (p.plan as PlanRow["plan"]).ladders) {
      const cur = progress?.[l.id]?.step_index;
      baseline[l.id] = Math.min(cur ?? l.start_step, l.steps.length - 1);
    }
    await tx`update plan_versions set status = 'archived' where status = 'active'`;
    await tx`update plan_versions set status = 'active', baseline = ${tx.json(baseline)}, activated_at = now() where id = ${id}`;
    // Today's plan should reflect the new plan.
    await tx`delete from daily_plans where date = ${localDate(profile.timezone)}`;
  });
}

export async function rejectPlan(id: number): Promise<void> {
  await sql`update plan_versions set status = 'rejected' where id = ${id} and status = 'proposed'`;
}

// ---------- Daily review ----------
export async function dailyReview(opts: { force?: boolean; at?: Date } = {}) {
  const profile = await requireProfile();
  const tz = profile.timezone;
  const at = opts.at ?? new Date();
  const today = localDate(tz, at);
  const existing = await getDaily(today);
  if (existing && !opts.force) return existing;

  const active = await getPlan("active");
  if (!active) throw new HttpError(409, "Accept a plan first.");
  const progress = (await progressFor(active, tz))!;
  const routine = await getRoutine();
  const all = await recentLogs(90, today); // far enough back to cover a whole trip
  const since = addDays(today, -14);
  const logs = { workouts: all.workouts.filter((w) => w.date >= since), weights: all.weights.filter((w) => w.date >= since), meals: all.meals.filter((m) => m.date >= since) };
  const kind = dayKind(today, routine);
  const trip = tripOn(routine.trips, today);
  const extra = catchUp(routine.trips, all.meals, all.workouts, today);
  const maxMinutes = strengthMinutes(routine);

  let plan: DailyPlan;
  let by: "claude" | "fallback" = "claude";
  try {
    const yesterday = addDays(today, -1);
    const content = [
      `Today is ${today} (${DAYS[weekday(today)]}), local time ${localTime(tz, at)}. Scheduled training today: ${kind === "training" ? "yes" : `no (${kind === "rest" ? "rest day" : "the app plans stretching and cardio"})`}. Yesterday (${yesterday}) was ${active.plan.schedule.training_weekdays.includes(weekday(yesterday)) ? "a training day" : "a rest day"}.`,
      `Maximum minutes for the strength part: ${maxMinutes}.`,
      trip ? `They are travelling${trip.place ? ` (${trip.place})` : ""} until ${trip.end}: no equipment, and they can't control the food.` : "",
      extra ? `Catch-up after a trip: they ate about ${extra.excess_kcal} kcal above plan. The app adds the extra work itself; mention it kindly in the note, without guilt.` : "",
      `Injuries/health limits: ${profile.answers.injuries || "none"}; ${profile.answers.health_notes || ""}`,
      `Active plan:\n${j({ targets: active.plan.targets, schedule: active.plan.schedule, ladders: active.plan.ladders, goals: active.plan.goals })}`,
      `Current ladder levels (step_index into each ladder's steps, streak = sessions in a row at target):\n${j(progress)}`,
      `Last 14 days of logs:\n${j(compactLogs(logs))}`,
      "Plan today.",
    ].filter(Boolean).join("\n\n");
    plan = await askJson({
      kind: "daily", system: DAILY_SYSTEM, content: [text(content)], schema: AiDailyPlan,
      check: (d) => checkDaily(d, active.plan, maxMinutes, kind === "training"), effort: "low", maxTokens: 8000,
    });
    // Ladder blocks must use the current step; keep Claude's (possibly reduced) volume.
    plan.blocks = plan.blocks.map((b) => {
      const l = b.ladder_id ? active.plan.ladders.find((x) => x.id === b.ladder_id) : null;
      if (!l) return b;
      const s = l.steps[progress[l.id].step_index];
      return { ...b, name: s.name, unit: s.unit, sets: Math.min(b.sets, s.sets), target: Math.min(b.target, s.target), travel: s.travel };
    });
  } catch (err) {
    console.error("daily review fell back:", err);
    plan = fallbackDaily(active.plan, progress, logs.workouts, today, "Your coach was unavailable, so this is your standard plan.", maxMinutes);
    by = "fallback";
  }
  plan = composeDay(plan, { date: today, routine, plan: active.plan, progress, catchUp: extra });
  await sql`
    insert into daily_plans (date, plan, generated_by, plan_version)
    values (${today}, ${sql.json(plan as never)}, ${by}, ${active.id})
    on conflict (date) do update set plan = excluded.plan, generated_by = excluded.generated_by,
      plan_version = excluded.plan_version, created_at = now()`;
  return { date: today, plan, generated_by: by };
}

// ---------- Meal advice ----------
export async function mealAdvice(input: { meal_type: z.infer<typeof MealType>; text: string; image?: { data: string; media_type: string } | null }) {
  const profile = await requireProfile();
  const tz = profile.timezone;
  const today = localDate(tz);
  const active = await getPlan("active");
  const daily = await getDaily(today);
  const logs = await recentLogs(7, today);
  const todayMeals = logs.meals.filter((m) => m.date === today);
  const targets = daily?.plan.food ?? (active ? { kcal: active.plan.targets.kcal, protein_g: active.plan.targets.protein_g } : null);

  const byDay: Record<string, { kcal: number; protein_g: number }> = {};
  for (const m of logs.meals) {
    byDay[m.date] ??= { kcal: 0, protein_g: 0 };
    byDay[m.date].kcal += m.kcal ?? 0;
    byDay[m.date].protein_g += m.protein_g ?? 0;
  }
  const content: Part[] = [];
  if (input.image) {
    content.push({ type: "image", media_type: input.image.media_type, data: input.image.data });
  }
  content.push(text([
    `Meal: ${input.meal_type}. Local time ${localTime(tz)} on ${today}.`,
    `What they have / say: ${input.text || "(see photo)"}`,
    `Food preferences: avoids ${profile.answers.diet_avoid || "nothing"}; likes ${profile.answers.diet_likes || "anything"}. Country: ${profile.answers.country}. Usual meals per day: ${profile.answers.meals_per_day}.`,
    `Today's targets: ${j(targets)}`,
    `Eaten so far today (${sum(todayMeals, (m) => m.kcal)} kcal, ${sum(todayMeals, (m) => m.protein_g)} g protein):\n${j(todayMeals.map((m) => ({ type: m.meal_type, what: m.description, kcal: m.kcal, protein_g: m.protein_g })))}`,
    `Intake per day, last 7 days: ${j(byDay)}`,
    `Weights, last 7 days: ${j(logs.weights.map((w) => ({ date: w.date, kg: w.kg })))}`,
    `Today's training: ${daily ? `${daily.plan.session_type}, ${daily.plan.duration_min} min` : "not planned yet"}; done today: ${logs.workouts.some((w) => w.date === today && !w.skipped) ? "yes" : "not yet"}.`,
    active ? `Meal plan templates:\n${j(active.plan.meal_plan)}` : "",
    "What should I eat now?",
  ].join("\n\n")));

  return await askJson({ kind: "meal", system: MEAL_SYSTEM, content, schema: MealAdvice, effort: "low", maxTokens: 6000 });
}

// ---------- Plate scan ----------
export async function mealScan(input: { meal_type: z.infer<typeof MealType>; text: string; image?: { data: string; media_type: string } | null }) {
  const profile = await requireProfile();
  const today = localDate(profile.timezone);
  const [active, daily, logs, routine] = await Promise.all([getPlan("active"), getDaily(today), recentLogs(1, today), getRoutine()]);
  const trip = tripOn(routine.trips, today);
  const targets = daily?.plan.food ?? (active ? { kcal: active.plan.targets.kcal, protein_g: active.plan.targets.protein_g } : null);
  const eaten = logs.meals.filter((m) => m.date === today);
  const content: Part[] = [];
  if (input.image) {
    content.push({ type: "image", media_type: input.image.media_type, data: input.image.data });
  }
  content.push(text([
    `Meal: ${input.meal_type}. ${input.text ? `They say: ${input.text}` : "(photo only)"}`,
    `Home country: ${profile.answers.country}.${trip ? ` Travelling now${trip.place ? ` in ${trip.place}` : ""}, probably eating out: count oil, sauces and drinks.` : ""}`,
    `Today's targets: ${j(targets)}. Already eaten today: ${sum(eaten, (m) => m.kcal)} kcal, ${sum(eaten, (m) => m.protein_g)} g protein.`,
    "Read this meal.",
  ].join("\n")));
  return await askJson({ kind: "meal", system: SCAN_SYSTEM, content, schema: MealScan, effort: "low", maxTokens: 4000 });
}
