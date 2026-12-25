// The fixed weekly routine: what to eat, buy and prep, how each day is built, trips, and the
// energy balance. Pure functions shared by the server and the phone, so it all works offline.
import { addDays, computeProgress, estimateSessionSec, SWITCH_SEC, switchSec, weekday, workSec } from "./logic.ts";
import type { DailyBlock, DailyPlan, Meal, Onboarding, Plan, Routine, Trip, Workout } from "./schemas.ts";

type Progress = ReturnType<typeof computeProgress>;

export const DEFAULT_ROUTINE: Routine = { training_weekdays: [1, 3, 5], rest_weekday: 0, session_minutes: 60, trips: [] };

// ---------- Menu: the same 4 meals every day at home, about 2,000 kcal ----------
export interface MenuItem { food: string; amount: string; kcal: number; p: number; c: number; f: number }
export interface MenuMeal { id: string; meal_type: Meal["meal_type"]; title: string; items: MenuItem[] }
const it = (food: string, amount: string, kcal: number, p: number, c: number, f: number): MenuItem => ({ food, amount, kcal, p, c, f });

/** Meat, rice and oats are weighed raw/dry. */
export const MENU: MenuMeal[] = [
  { id: "breakfast", meal_type: "breakfast", title: "Eggs, toast, yogurt & banana", items: [
    it("Whole eggs", "3", 216, 19, 1, 14),
    it("Whole-wheat toast", "1 slice", 81, 4, 14, 1),
    it("Greek yogurt 0%", "200 g", 118, 20, 7, 1),
    it("Banana", "1", 105, 1, 27, 0),
  ] },
  { id: "lunch", meal_type: "lunch", title: "Chicken, rice & broccoli", items: [
    it("Chicken breast", "225 g raw (170 g cooked)", 281, 53, 0, 6),
    it("White rice", "55 g dry (150 g cooked)", 197, 4, 43, 0),
    it("Broccoli", "150 g", 53, 4, 11, 1),
    it("Olive oil", "1 tsp", 40, 0, 0, 5),
  ] },
  { id: "dinner", meal_type: "dinner", title: "Lean beef, potatoes & vegetables", items: [
    it("Lean ground beef (max 7% fat)", "150 g raw", 228, 31, 0, 11),
    it("Potatoes", "220 g raw", 169, 4, 38, 0),
    it("Mixed vegetables", "120 g", 78, 3, 16, 0),
  ] },
  { id: "shake", meal_type: "snack", title: "Post-workout shake", items: [
    it("Whey protein", "1 scoop (30 g)", 120, 24, 3, 2),
    it("Whole milk", "200 ml", 124, 6, 10, 7),
    it("Banana", "½", 53, 1, 13, 0),
    it("Oats", "25 g", 95, 3, 17, 2),
    it("Peanut butter", "1 tsp (8 g)", 48, 2, 2, 4),
  ] },
];
const total = (items: MenuItem[], k: "kcal" | "p" | "c" | "f") => items.reduce((a, i) => a + i[k], 0);
export const mealKcal = (m: MenuMeal) => total(m.items, "kcal");
export const mealProtein = (m: MenuMeal) => total(m.items, "p");
const ALL = MENU.flatMap((m) => m.items);
export const MENU_TOTALS = { kcal: total(ALL, "kcal"), protein_g: total(ALL, "p"), carbs_g: total(ALL, "c"), fat_g: total(ALL, "f") };

/** The menu meal a logged meal stands for, if it was ticked off from the menu. */
export const menuIdOf = (m: Meal): string | null => {
  const a = m.advice as { menu_id?: unknown } | null | undefined;
  return typeof a?.menu_id === "string" ? a.menu_id : null;
};

// ---------- Shopping & meal prep ----------
export interface ShoppingItem { id: string; group: string; name: string; amount: string }
const grams = (g: number) => (g >= 1000 ? `${(Math.ceil(g / 50) / 20).toFixed(2).replace(/\.?0+$/, "")} kg` : `${Math.ceil(g / 10) * 10} g`);
const ml = (n: number) => (n >= 1000 ? `${(Math.ceil(n / 100) / 10).toFixed(1).replace(/\.0$/, "")} l` : `${Math.ceil(n / 10) * 10} ml`);

export function shoppingList(days: number): ShoppingItem[] {
  if (days <= 0) return [];
  const x = (id: string, group: string, name: string, amount: string) => ({ id, group, name, amount });
  return [
    x("chicken", "Meat & eggs", "Chicken breast", grams(225 * days)),
    x("beef", "Meat & eggs", "Lean ground beef (max 7% fat)", grams(150 * days)),
    x("eggs", "Meat & eggs", "Eggs", String(3 * days)),
    x("yogurt", "Dairy", "Greek yogurt 0%", grams(200 * days)),
    x("milk", "Dairy", "Whole milk", ml(200 * days)),
    x("bananas", "Fruit & vegetables", "Bananas", String(Math.ceil(1.5 * days))),
    x("broccoli", "Fruit & vegetables", "Broccoli (fresh or frozen)", grams(150 * days)),
    x("mixedveg", "Fruit & vegetables", "Mixed vegetables (frozen is easiest)", grams(120 * days)),
    x("potatoes", "Fruit & vegetables", "Potatoes", grams(220 * days)),
    x("bread", "Cupboard (check what you have)", "Whole-wheat bread", `${days} slice${days > 1 ? "s" : ""}`),
    x("rice", "Cupboard (check what you have)", "White rice, dry", grams(55 * days)),
    x("oats", "Cupboard (check what you have)", "Oats", grams(25 * days)),
    x("whey", "Cupboard (check what you have)", "Whey protein", grams(30 * days)),
    x("pb", "Cupboard (check what you have)", "Peanut butter", grams(8 * days)),
    x("oil", "Cupboard (check what you have)", "Olive oil", ml(5 * days)),
  ];
}

export interface PrepStep { id: string; title: string; detail: string }
/** One cooking session a week. Cooked food keeps about 3 days in the fridge, so the rest is frozen. */
export function prepSteps(days: number): PrepStep[] {
  if (days <= 0) return [];
  const fridge = Math.min(3, days), freezer = days - fridge;
  const boxes = (n: number) => `${n} box${n > 1 ? "es" : ""}`;
  return [
    { id: "potatoes", title: "Roast the potatoes", detail: `${grams(220 * days)}, in cubes, 200 °C for 35-40 min. Use a non-stick tray: no extra oil.` },
    { id: "chicken", title: "Cook the chicken", detail: `${grams(225 * days)}, 200 °C for 20-25 min, until 74 °C inside. Slice it.` },
    { id: "rice", title: "Boil the rice", detail: `${grams(55 * days)} dry. Spread it on a tray and get it into the fridge or freezer within 1 hour.` },
    { id: "beef", title: "Brown the beef", detail: `${grams(150 * days)} in a dry pan until no pink is left. Season with spices, not sauce.` },
    { id: "veg", title: "Steam the vegetables", detail: `${grams(150 * days)} broccoli and ${grams(120 * days)} mixed vegetables, 4-5 min.` },
    { id: "lunch", title: `Pack ${boxes(days)} of lunch`, detail: "Each: 170 g cooked chicken, 150 g cooked rice, 150 g broccoli, 1 tsp olive oil." },
    { id: "dinner", title: `Pack ${boxes(days)} of dinner`, detail: `Split the beef, potatoes and mixed vegetables evenly over ${boxes(days)}.` },
    { id: "shake", title: `Pack ${days} shake bag${days > 1 ? "s" : ""}`, detail: "Each: 1 scoop whey and 25 g oats. Add milk, ½ banana and peanut butter on the day." },
    { id: "store", title: "Store", detail: freezer
      ? `Fridge: lunch and dinner for ${fridge} days. Freezer: the other ${freezer} days. Move one day's boxes to the fridge each evening.`
      : `Fridge: lunch and dinner for ${fridge} day${fridge > 1 ? "s" : ""}.` },
    { id: "daily", title: "Fresh each day (5 min)", detail: "3 eggs, 1 slice of toast, 200 g yogurt, 1 banana. Reheat boxes until steaming hot, once only." },
  ];
}

// ---------- Weeks and trips ----------
export const weekStart = (date: string) => addDays(date, -((weekday(date) + 6) % 7));
export const tripOn = (trips: Trip[], date: string): Trip | null => trips.find((t) => t.start <= date && date <= t.end) ?? null;
/** Days of that week you still eat at home (from `from` on). */
export function homeDays(start: string, trips: Trip[], from = start): number {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i)).filter((d) => d >= from && !tripOn(trips, d)).length;
}

export type DayKind = "training" | "mobility" | "rest";
export function dayKind(date: string, r: Routine): DayKind {
  const d = weekday(date);
  return r.training_weekdays.includes(d) ? "training" : d === r.rest_weekday ? "rest" : "mobility";
}

// ---------- Catch-up after a trip ----------
/** Nominal extra burn of one catch-up session (one more set per exercise, or longer cardio). */
export const CATCHUP_KCAL = 90;
export const CATCHUP_MAX_SESSIONS = 24; // about 4 weeks; the daily deficit covers the rest
export interface CatchUp { excess_kcal: number; sessions_left: number; sessions_total: number; trip: Trip }

/** What was eaten above the daily target on the last trip, turned into a limited number of harder sessions. */
export function catchUp(trips: Trip[], meals: Meal[], workouts: Workout[], today: string): CatchUp | null {
  const trip = trips.filter((t) => t.end < today && t.end >= addDays(today, -45)).sort((a, b) => b.end.localeCompare(a.end))[0];
  if (!trip || tripOn(trips, today)) return null;
  const excess = tripExcess(trip, meals);
  const planned = Math.min(CATCHUP_MAX_SESSIONS, Math.ceil(excess / CATCHUP_KCAL));
  const done = new Set(workouts.filter((w) => !w.deleted && !w.skipped && w.date > trip.end && w.date < today).map((w) => w.date)).size;
  return planned > done ? { excess_kcal: excess, sessions_left: planned - done, sessions_total: planned, trip } : null;
}
export function tripExcess(trip: Trip, meals: Meal[]): number {
  const byDay = new Map<string, number>();
  for (const m of meals) if (!m.deleted && m.date >= trip.start && m.date <= trip.end) byDay.set(m.date, (byDay.get(m.date) ?? 0) + (m.kcal ?? 0));
  return [...byDay.values()].reduce((a, k) => a + Math.max(0, k - MENU_TOTALS.kcal), 0);
}

// ---------- Energy ----------
const NET_MET = { strength: 4, cardio: 6, stretch: 1.3 }; // on top of resting burn, which maintenance already counts
export type EffortSec = { strength: number; cardio: number; stretch: number };
export const burnKcal = (kg: number, s: EffortSec) =>
  Math.round((kg / 3600) * (s.strength * NET_MET.strength + s.cardio * NET_MET.cardio + s.stretch * NET_MET.stretch));

/** Burn of a normal day without the workout (Mifflin-St Jeor x daily activity). */
export function maintenanceKcal(a: Pick<Onboarding, "sex" | "height_cm" | "age" | "activity">, kg: number): number {
  const sex = a.sex === "male" ? 5 : a.sex === "female" ? -161 : -78;
  const factor = { sedentary: 1.2, light: 1.3, moderate: 1.45, very_active: 1.6 }[a.activity];
  return Math.round((10 * kg + 6.25 * a.height_cm - 5 * a.age + sex) * factor);
}
export const workoutKcal = (w: Workout, kg: number) =>
  w.deleted || w.skipped ? 0 : w.kcal ?? burnKcal(kg, { strength: (w.duration_min ?? 0) * 60, cardio: 0, stretch: 0 });

export function plannedBurn(d: DailyPlan, kg: number): number {
  const s: EffortSec = { strength: 0, cardio: 0, stretch: 0 };
  d.blocks.forEach((b, i) => {
    s[b.kind ?? "strength"] += b.sets * workSec(b) + Math.max(0, b.sets - 1) * b.rest_sec + (i ? switchSec(b) : 0);
  });
  return burnKcal(kg, s);
}

// ---------- The day's session ----------
const STRETCH_CUE = "Breathe slowly. Pull, never pain.";
const START_MOVES: [string, string][] = [
  ["Arm circles", "Small to big, both directions"], ["Cat-cow", "Move with your breath"], ["Leg swings, left", "Hold a wall"],
  ["Leg swings, right", "Hold a wall"], ["Lunge with twist", "Switch sides each time"], ["Shoulder rolls and wrist circles", "Get your grip ready"],
];
const LONG_STRETCHES: [string, string][] = [
  ["Hip flexor stretch, left", STRETCH_CUE], ["Hip flexor stretch, right", STRETCH_CUE],
  ["Hamstring stretch, left", STRETCH_CUE], ["Hamstring stretch, right", STRETCH_CUE],
  ["Chest stretch on a wall, left", STRETCH_CUE], ["Chest stretch on a wall, right", STRETCH_CUE],
  ["Lat stretch, kneeling", "Arms long on the floor, sink your chest"], ["Deep squat hold", "Heels down; hold on to something"],
  ["Lying twist, left", STRETCH_CUE], ["Lying twist, right", STRETCH_CUE],
  // Only on full stretching days:
  ["Pigeon stretch, left", STRETCH_CUE], ["Pigeon stretch, right", STRETCH_CUE],
  ["Calf stretch, left", STRETCH_CUE], ["Calf stretch, right", STRETCH_CUE],
  ["Cobra", "Hips stay down"], ["Child's pose", STRETCH_CUE],
];
const block = (kind: "stretch" | "cardio", name: string, sec: number, cues: string[], travelName = name): DailyBlock => ({
  ladder_id: null, kind, name, sets: 1, target: sec, unit: "seconds", rest_sec: 30, cues,
  travel: { name: travelName, sets: 1, target: sec, unit: "seconds", cues },
});
const cardio = (sec: number) => block("cardio", "Easy run or brisk walk", Math.round(sec / 60) * 60,
  ["You can still talk", "Walk if anything hurts"], "Brisk walk, stairs or jog on the spot");
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Minutes the coach may fill with strength work; stretching and cardio take the rest of the hour. */
export const strengthMinutes = (r: Routine) => Math.max(15, r.session_minutes - 25);

/**
 * Builds the full day around the coach's strength blocks: short stretch → strength → cardio → long stretch
 * on training days, stretch + cardio on the others, nothing on the rest day. Never longer than the hour.
 */
export function composeDay(d: DailyPlan, ctx: { date: string; routine: Routine; plan: Plan; progress: Progress | null; catchUp: CatchUp | null }): DailyPlan {
  const { routine: r } = ctx;
  const kind = dayKind(ctx.date, r);
  const away = tripOn(r.trips, ctx.date);
  const extra = !!ctx.catchUp && kind !== "rest";
  const food = {
    kcal: MENU_TOTALS.kcal, protein_g: MENU_TOTALS.protein_g,
    focus: away ? "You're away: snap a photo of everything you eat, and start each plate with protein." : "Only your 4 meals today.",
  };
  const base = { ...d, warmup: [], cooldown: [], food, catch_up: extra };
  if (kind === "rest") return { ...base, session_type: "rest", duration_min: 0, blocks: [] };

  const budget = r.session_minutes * 60;
  const start = START_MOVES.map(([n, c]) => block("stretch", n, 40, [c]));
  let main: DailyBlock[] = [];
  if (kind === "training") {
    main = d.blocks.map((b) => {
      const l = b.ladder_id ? ctx.plan.ladders.find((x) => x.id === b.ladder_id) : null;
      const step = l ? l.steps[ctx.progress?.[l.id]?.step_index ?? l.start_step] : null;
      // Catch-up adds one set, unless the coach already lowered the volume today (tired, sore, coming back).
      const more = extra && step && b.sets >= step.sets && b.sets < 5 ? 1 : 0;
      return { ...b, kind: "strength" as const, sets: b.sets + more, travel: { ...b.travel, sets: Math.min(5, b.travel.sets + more) } };
    });
  }
  const stretches = kind === "training" ? LONG_STRETCHES.slice(0, 10) : LONG_STRETCHES;
  const minHold = 40, maxHold = 90;
  const used = (blocks: DailyBlock[]) => estimateSessionSec({ warmup: [], cooldown: [], blocks });
  const left = budget - used([...start, ...main]) - SWITCH_SEC;
  const wanted = kind === "training" ? (extra ? 1200 : 900) : (extra ? 2100 : 1500);
  const cardioSec = Math.floor(clamp(left - stretches.length * (minHold + switchSec({ kind: "stretch" })), 0, wanted) / 60) * 60;
  const hold = clamp(Math.floor((left - cardioSec) / stretches.length - switchSec({ kind: "stretch" })), minHold, maxHold);
  const blocks = [
    ...start, ...main,
    ...(cardioSec >= 180 ? [cardio(cardioSec)] : []),
    ...stretches.map(([n, c]) => block("stretch", n, hold, [c])),
  ];
  return { ...base, session_type: kind === "training" ? "training" : "recovery", duration_min: Math.ceil(used(blocks) / 60), blocks };
}

/** The plan as the app uses it: the coach's exercises and goals, with your fixed menu and week. */
export function applyRoutine(plan: Plan, r: Routine): Plan {
  return {
    ...plan,
    targets: { ...plan.targets, ...MENU_TOTALS },
    schedule: {
      training_weekdays: r.training_weekdays, session_minutes: r.session_minutes,
      structure: "Training days: short stretch, strength, cardio, long stretch. Other days: stretching and cardio. One rest day.",
    },
    meal_plan: {
      meals: MENU.map((m) => ({
        meal_type: m.meal_type, title: m.title, approx_kcal: mealKcal(m), approx_protein_g: mealProtein(m),
        items: m.items.map((i) => ({ food: i.food, amount: i.amount, alternatives: [] })),
      })),
      guidelines: ["Only these 4 meals at home", "Weigh meat, rice and oats before cooking", "Water, black coffee and tea are free"],
    },
  };
}
