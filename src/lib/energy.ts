// Calories in and out for one day.
import { maintenanceKcal, MENU_TOTALS, plannedBurn, workoutKcal } from "../../supabase/functions/_shared/routine.ts";
import type { DailyPlan, Snapshot } from "./types.ts";

export function currentKg(s: Snapshot | null): number {
  const last = [...(s?.weights ?? [])].filter((w) => !w.deleted).sort((a, b) => b.date.localeCompare(a.date))[0];
  return last?.kg ?? s?.profile?.answers.weight_kg ?? 80;
}

export interface Energy {
  target: number; eaten: number; left: number;
  workout: number; // burned by today's workouts, or planned if none is done yet
  workoutDone: boolean;
  burn: number; // whole day, workout included
  /** End of the day if you eat the target (or what you already ate, if that is more). Positive = deficit. */
  deficit: number;
}

export function energy(s: Snapshot, plan: DailyPlan, today: string): Energy {
  const kg = currentKg(s);
  const eaten = s.meals.filter((m) => m.date === today && !m.deleted).reduce((a, m) => a + (m.kcal ?? 0), 0);
  const done = s.workouts.filter((w) => w.date === today && !w.deleted && !w.skipped);
  const skipped = s.workouts.some((w) => w.date === today && !w.deleted && w.skipped);
  const workout = done.length ? done.reduce((a, w) => a + workoutKcal(w, kg), 0) : skipped ? 0 : plannedBurn(plan, kg);
  const target = plan.food.kcal || MENU_TOTALS.kcal;
  const burn = (s.profile ? maintenanceKcal(s.profile.answers, kg) : 0) + workout;
  return { target, eaten, left: target - eaten, workout, workoutDone: done.length > 0, burn, deficit: burn - Math.max(target, eaten) };
}
