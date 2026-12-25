// Zod schemas shared by the Edge Functions and the front end.
// Claude's structured output is generated from these and validated again
// against them (plus the sanity checks below) before anything is saved.
import { z } from "zod";
import { estimateSessionSec } from "./logic.ts";

const int = () => z.number().int();
export const Unit = z.enum(["reps", "seconds"]);
export const MealType = z.enum(["breakfast", "lunch", "dinner", "snack"]);

const Variant = z.object({
  name: z.string(),
  sets: int(),
  target: int(),
  unit: Unit,
  cues: z.array(z.string()),
});

export const LadderStep = Variant.extend({
  advance_after_sessions: int(), // consecutive home sessions hitting sets x target
  travel: Variant, // no-equipment version of this step
});

export const Ladder = z.object({
  id: z.string(), // stable slug, e.g. "pull"
  name: z.string(),
  category: z.enum(["pull", "push", "legs", "core"]),
  start_step: int(),
  steps: z.array(LadderStep),
});

export const Plan = z.object({
  summary: z.string(),
  goals: z.object({
    target_weight_kg: z.number(),
    target_date: z.string(), // YYYY-MM-DD
    weekly_change_kg: z.number(),
    skills: z.array(z.object({
      id: z.string(),
      name: z.string(),
      ladder_id: z.string(),
      step_index: int(), // goal reached when ladder is at/after this step
      description: z.string(),
    })),
  }),
  targets: z.object({
    kcal: int(),
    protein_g: int(),
    carbs_g: int(),
    fat_g: int(),
    water_l: z.number(),
  }),
  schedule: z.object({
    training_weekdays: z.array(int()), // 0=Sunday ... 6=Saturday
    session_minutes: int(),
    structure: z.string(),
  }),
  ladders: z.array(Ladder),
  meal_plan: z.object({
    meals: z.array(z.object({
      meal_type: MealType,
      title: z.string(),
      items: z.array(z.object({
        food: z.string(),
        amount: z.string(),
        alternatives: z.array(z.string()),
      })),
      approx_kcal: int(),
      approx_protein_g: int(),
    })),
    guidelines: z.array(z.string()),
  }),
  safety_notes: z.array(z.string()),
});

export const PlanResponse = z.object({
  plan: Plan,
  change_summary: z.string(),
});

export const BlockKind = z.enum(["strength", "stretch", "cardio"]);
/** A strength block, as the AI writes it. */
export const AiDailyBlock = z.object({
  ladder_id: z.string().nullable(),
  name: z.string(),
  sets: int(),
  target: int(),
  unit: Unit,
  rest_sec: int(),
  cues: z.array(z.string()),
  travel: Variant,
});

/** What the AI returns: strength only. The app adds stretching, cardio and the menu (see routine.ts). */
export const AiDailyPlan = z.object({
  session_type: z.enum(["training", "recovery", "rest"]),
  duration_min: int(),
  note: z.string(), // "why today looks like this"
  warmup: z.array(z.string()),
  blocks: z.array(AiDailyBlock),
  cooldown: z.array(z.string()),
  food: z.object({ kcal: int(), protein_g: int(), focus: z.string() }),
  suggest_replan: z.boolean(),
});
export const DailyBlock = AiDailyBlock.extend({ kind: BlockKind.optional() });
export const DailyPlan = AiDailyPlan.extend({
  blocks: z.array(DailyBlock),
  catch_up: z.boolean().optional(), // harder session to make up for a trip
});

export const MealAdvice = z.object({
  seen: z.string(), // what Claude understood from the photo/text
  answer: z.string(),
  suggestion: z.object({
    title: z.string(),
    items: z.array(z.object({ food: z.string(), amount: z.string(), kcal: int(), protein_g: int() })),
    kcal: int(),
    protein_g: int(),
  }),
  remaining_after: z.object({ kcal: int(), protein_g: int() }),
  rest_of_day: z.string(),
});

/** "What's on my plate?": Claude reads a food photo (and/or text) into loggable items. */
export const MealScan = z.object({
  title: z.string(), // short, e.g. "Chicken, rice & salad"
  items: z.array(z.object({ food: z.string(), amount: z.string(), kcal: int(), protein_g: int() })),
  kcal: int(),
  protein_g: int(),
  tip: z.string(), // one short, upbeat sentence
  confident: z.boolean(), // false if the photo is unclear or not food
});

// ---------- Logs (what the phone syncs) ----------
export const WorkoutEntry = z.object({
  ladder_id: z.string().nullable(),
  name: z.string(),
  step_index: int().nullable(),
  unit: Unit,
  target: int(),
  sets: z.array(z.number().int().min(0).max(10000)),
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const Workout = z.object({
  id: z.uuid(),
  date: isoDate,
  mode: z.enum(["home", "travel"]),
  skipped: z.boolean(),
  effort: int().min(1).max(10).nullable(),
  duration_min: int().min(0).max(600).nullable(),
  notes: z.string().max(2000).nullable(),
  entries: z.array(WorkoutEntry).max(40),
  kcal: int().min(0).max(5000).nullable().optional(), // estimated burn, on top of a normal day
  updated_at: z.string(),
  deleted: z.boolean().default(false),
});

export const BodyWeight = z.object({
  id: z.uuid(),
  date: isoDate,
  kg: z.number().min(25).max(400),
  updated_at: z.string(),
  deleted: z.boolean().default(false),
});

export const Meal = z.object({
  id: z.uuid(),
  date: isoDate,
  meal_type: MealType,
  description: z.string().min(1).max(2000),
  kcal: int().min(0).max(10000).nullable(),
  protein_g: int().min(0).max(1000).nullable(),
  advice: z.unknown().nullable().optional(),
  updated_at: z.string(),
  deleted: z.boolean().default(false),
});

export const SyncBody = z.object({
  workouts: z.array(Workout).max(500).default([]),
  weights: z.array(BodyWeight).max(500).default([]),
  meals: z.array(Meal).max(500).default([]),
});

// ---------- Routine (fixed week, trips) and AI choice ----------
export const Trip = z.object({ start: isoDate, end: isoDate, place: z.string().trim().max(60) }).refine((t) => t.start <= t.end, "end must be after start");
export const Routine = z.object({
  training_weekdays: z.array(int().min(0).max(6)).min(1).max(6),
  rest_weekday: int().min(0).max(6),
  session_minutes: int().min(45).max(90),
  trips: z.array(Trip).max(50),
}).refine((r) => !r.training_weekdays.includes(r.rest_weekday), "the rest day can't be a training day");
export const AiChoice = z.object({ provider: z.enum(["claude", "openai", "gemini"]), model: z.string().regex(/^[\w.:-]{1,100}$/).nullable() });

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const Reminders = z.object({
  enabled: z.boolean(),
  workout: hhmm.nullable(),
  meals: z.array(hhmm).max(6),
  weigh_in: z.object({ weekday: int().min(0).max(6), time: hhmm }).nullable(),
  review_time: hhmm,
  checkin_weekday: int().min(0).max(6),
});

export const Onboarding = z.object({
  name: z.string().max(60).optional(),
  age: int().min(14).max(100),
  sex: z.enum(["male", "female", "other"]),
  height_cm: z.number().min(120).max(230),
  weight_kg: z.number().min(30).max(300),
  target_weight_kg: z.number().min(30).max(300),
  injuries: z.string().max(1000),
  health_notes: z.string().max(1000),
  activity: z.enum(["sedentary", "light", "moderate", "very_active"]),
  country: z.string().min(2).max(60),
  diet_avoid: z.string().max(1000),
  diet_likes: z.string().max(1000),
  meals_per_day: int().min(1).max(8),
  meal_times: z.string().max(200),
  training_days: int().min(1).max(7),
  preferred_weekdays: z.array(int().min(0).max(6)).max(7),
  session_minutes: int().min(10).max(60),
  equipment: z.string().max(300),
  band_strengths: z.string().max(200),
  fitness: z.object({
    pushups: int().min(0).max(200),
    pullups: int().min(0).max(100),
    dead_hang_sec: int().min(0).max(600),
    squats: int().min(0).max(500),
    plank_sec: int().min(0).max(1200),
  }),
  goals_text: z.string().max(1000),
  timezone: z.string().min(1).max(64),
});

export type Plan = z.infer<typeof Plan>;
export type Ladder = z.infer<typeof Ladder>;
export type LadderStep = z.infer<typeof LadderStep>;
export type DailyPlan = z.infer<typeof DailyPlan>;
export type DailyBlock = z.infer<typeof DailyBlock>;
export type MealAdvice = z.infer<typeof MealAdvice>;
export type MealScan = z.infer<typeof MealScan>;
export type Trip = z.infer<typeof Trip>;
export type Routine = z.infer<typeof Routine>;
export type AiChoice = z.infer<typeof AiChoice>;
export type AiDailyPlan = z.infer<typeof AiDailyPlan>;
export type Workout = z.infer<typeof Workout>;
export type WorkoutEntry = z.infer<typeof WorkoutEntry>;
export type BodyWeight = z.infer<typeof BodyWeight>;
export type Meal = z.infer<typeof Meal>;
export type Reminders = z.infer<typeof Reminders>;
export type Onboarding = z.infer<typeof Onboarding>;

// ---------- Sanity checks beyond the shape (Claude output only) ----------
export function checkPlan(p: Plan, sessionMinutes: number): string | null {
  const errs: string[] = [];
  const t = p.targets;
  if (t.kcal < 1200 || t.kcal > 4500) errs.push(`targets.kcal ${t.kcal} outside 1200-4500`);
  if (t.protein_g < 50 || t.protein_g > 300) errs.push(`targets.protein_g ${t.protein_g} outside 50-300`);
  if (p.ladders.length < 4) errs.push("need at least 4 ladders (pull, push, legs, core)");
  const ids = new Set<string>();
  for (const l of p.ladders) {
    if (ids.has(l.id)) errs.push(`duplicate ladder id ${l.id}`);
    ids.add(l.id);
    if (l.steps.length < 3) errs.push(`ladder ${l.id} needs at least 3 steps`);
    if (l.start_step < 0 || l.start_step >= l.steps.length) errs.push(`ladder ${l.id} start_step out of range`);
    l.steps.forEach((s, i) => {
      if (s.sets < 1 || s.sets > 6 || s.target < 1 || s.target > 300) errs.push(`ladder ${l.id} step ${i} sets/target unrealistic`);
      if (s.advance_after_sessions < 1 || s.advance_after_sessions > 6) errs.push(`ladder ${l.id} step ${i} advance_after_sessions must be 1-6`);
    });
  }
  for (const s of p.goals.skills) {
    const l = p.ladders.find((x) => x.id === s.ladder_id);
    if (!l) errs.push(`skill ${s.id} references unknown ladder ${s.ladder_id}`);
    else if (s.step_index < 0 || s.step_index >= l.steps.length) errs.push(`skill ${s.id} step_index out of range`);
  }
  if (p.schedule.training_weekdays.some((d) => d < 0 || d > 6)) errs.push("training_weekdays must be 0-6");
  if (p.schedule.session_minutes > sessionMinutes + 5) errs.push(`session_minutes must be <= ${sessionMinutes}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.goals.target_date)) errs.push("goals.target_date must be YYYY-MM-DD");
  if (p.meal_plan.meals.length < 1) errs.push("meal_plan.meals is empty");
  return errs.length ? errs.join("; ") : null;
}

export function checkDaily(d: DailyPlan, plan: Plan, maxMinutes: number, training = d.session_type === "training"): string | null {
  const errs: string[] = [];
  if (d.duration_min > maxMinutes) errs.push(`duration_min must be <= ${maxMinutes}`);
  const est = estimateSessionSec(d);
  if (d.blocks.length && est > d.duration_min * 60 + 60) {
    errs.push(`the session takes about ${Math.round(est / 60)} min (warm-up 2.5 min, ~3 s per rep, holds at their seconds, rest_sec between sets, 30 s to switch exercise, cool-down 2 min) but duration_min is ${d.duration_min}: shorten rests or remove sets`);
  }
  for (const b of d.blocks) if (b.rest_sec < 20 || b.rest_sec > 180) errs.push(`block ${b.name} rest_sec must be 20-180`);
  if (training && d.blocks.length === 0) errs.push("today is a training day: it needs blocks");
  for (const b of d.blocks) {
    if (b.ladder_id && !plan.ladders.some((l) => l.id === b.ladder_id)) errs.push(`unknown ladder_id ${b.ladder_id}`);
    if (b.sets < 1 || b.sets > 6) errs.push(`block ${b.name} sets must be 1-6`);
  }
  if (d.food.kcal < 1200 || d.food.kcal > 4500) errs.push("food.kcal outside 1200-4500");
  return errs.length ? errs.join("; ") : null;
}

/** JSON Schema for Claude structured outputs: strict objects, no numeric/string bounds. */
export function toOutputSchema(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { target: "draft-7", io: "output" }) as Record<string, unknown>;
  const DROP = new Set(["$schema", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
    "minLength", "maxLength", "pattern", "format", "minItems", "maxItems"]);
  const walk = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(walk);
    if (n && typeof n === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(n)) if (!DROP.has(k)) out[k] = walk(v);
      if (out.type === "object") out.additionalProperties = false;
      return out;
    }
    return n;
  };
  return walk(js) as Record<string, unknown>;
}
