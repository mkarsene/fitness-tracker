// XP, levels, streaks and daily rings. Pure functions over the synced snapshot.
import { addDays } from "../../supabase/functions/_shared/logic.ts";
import type { Snapshot } from "./types.ts";

export const XP = { workout: 120, meal: 20, weighIn: 30 } as const;
export const XP_PER_LEVEL = 1000;

export function xpTotal(s: Snapshot): number {
  const t = s.totals ?? { workouts: 0, meals: 0, weigh_days: 0 };
  return t.workouts * XP.workout + t.meals * XP.meal + t.weigh_days * XP.weighIn;
}

export function level(xp: number) {
  return { level: Math.floor(xp / XP_PER_LEVEL) + 1, into: xp % XP_PER_LEVEL, of: XP_PER_LEVEL };
}

/** Days in a row with any activity (workout, meal or weigh-in), ending today, or yesterday if today is still empty. */
export function streak(s: Snapshot, today: string): number {
  const days = activeDays(s);
  let d = days.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (days.has(d)) {
    n++;
    d = addDays(d, -1);
  }
  return n;
}

export function activeDays(s: Snapshot): Set<string> {
  return new Set([
    ...s.workouts.filter((w) => !w.deleted && !w.skipped).map((w) => w.date),
    ...s.meals.filter((m) => !m.deleted).map((m) => m.date),
    ...s.weights.filter((w) => !w.deleted).map((w) => w.date),
  ]);
}

/** Per-day activity for the heat grid: w = workout, l = logged food/weight only, t = today, f = future, "" = nothing. */
export function heat(s: Snapshot, today: string, weeks = 4): { date: string; kind: "w" | "l" | "t" | "f" | "" }[] {
  const workoutDays = new Set(s.workouts.filter((w) => !w.deleted && !w.skipped).map((w) => w.date));
  const any = activeDays(s);
  // Start on the Monday `weeks-1` weeks ago so rows are Mon..Sun.
  const dow = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7;
  const start = addDays(today, -dow - (weeks - 1) * 7);
  return Array.from({ length: weeks * 7 }, (_, i) => {
    const date = addDays(start, i);
    const kind = date > today ? "f" : date === today && !any.has(date) ? "t" : workoutDays.has(date) ? "w" : any.has(date) ? "l" : "";
    return { date, kind };
  });
}

export function rings(s: Snapshot, today: string, kcalTarget: number | null, sessionType: string | null) {
  const moved = s.workouts.some((w) => w.date === today && !w.deleted && !w.skipped);
  const kcal = s.meals.filter((m) => m.date === today && !m.deleted).reduce((a, m) => a + (m.kcal ?? 0), 0);
  const weekAgo = addDays(today, -6);
  const weighed = s.weights.some((w) => !w.deleted && w.date >= weekAgo && w.date <= today);
  return {
    move: moved || sessionType === "rest" ? 1 : 0,
    eat: kcalTarget ? Math.min(1, kcal / kcalTarget) : 0,
    eatOver: kcalTarget ? kcal > kcalTarget * 1.1 : false,
    weigh: weighed ? 1 : 0,
    kcal,
  };
}
