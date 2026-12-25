import type { Progress } from "../../supabase/functions/_shared/logic.ts";
import type { BodyWeight, DailyPlan, Meal, Onboarding, Plan, Reminders, Routine, Workout } from "../../supabase/functions/_shared/schemas.ts";

export type * from "../../supabase/functions/_shared/schemas.ts";
export type { Progress, LadderProgress } from "../../supabase/functions/_shared/logic.ts";

export interface PlanRow {
  id: number;
  status: "proposed" | "active" | "archived" | "rejected";
  source: "onboarding" | "revision" | "checkin" | "replan";
  plan: Plan;
  change_summary: string;
  baseline: Record<string, number> | null;
  activated_at: string | null;
  created_at: string;
}

export interface DailyRow {
  date: string;
  plan: DailyPlan;
  generated_by: "claude" | "fallback" | "offline";
}

export interface Snapshot {
  today: string;
  profile: { answers: Onboarding; timezone: string } | null;
  active: PlanRow | null;
  proposed: PlanRow | null;
  progress: Progress | null;
  daily: DailyRow | null;
  reminders: Reminders;
  routine?: Routine; // missing in snapshots cached by an older version
  push: { vapid_public_key: string | null; subscriptions: number };
  totals?: { workouts: number; meals: number; weigh_days: number };
  workouts: Workout[];
  weights: BodyWeight[];
  meals: Meal[];
  server_time: string;
}

export type LogTable = "workouts" | "weights" | "meals";
export type LogRow = Workout | BodyWeight | Meal;
