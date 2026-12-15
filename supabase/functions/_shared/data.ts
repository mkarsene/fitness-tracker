import { sql } from "./db.ts";
import { computeProgress, localDate, type Progress } from "./logic.ts";
import type { BodyWeight, DailyPlan, Meal, Onboarding, Plan, Reminders, Workout } from "./schemas.ts";

export interface PlanRow {
  id: number;
  status: "proposed" | "active" | "archived" | "rejected";
  source: string;
  plan: Plan;
  change_summary: string;
  baseline: Record<string, number> | null;
  activated_at: string | null;
  created_at: string;
}

export async function getProfile(): Promise<{ answers: Onboarding; timezone: string } | null> {
  const [row] = await sql`select answers, timezone from profile where id = 1`;
  return (row as { answers: Onboarding; timezone: string } | undefined) ?? null;
}

export async function getPlan(status: "active" | "proposed"): Promise<PlanRow | null> {
  const [row] = await sql<PlanRow[]>`
    select id, status, source, plan, change_summary, baseline, activated_at, created_at
    from plan_versions where status = ${status} order by id desc limit 1`;
  return row ?? null;
}

export async function getSettings(): Promise<{ reminders: Reminders; sent: Record<string, string> }> {
  const [row] = await sql`select reminders, sent from settings where id = 1`;
  return row as { reminders: Reminders; sent: Record<string, string> };
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d));

export async function recentLogs(days: number, today: string) {
  const since = new Date(Date.parse(today + "T00:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);
  const [workouts, weights, meals] = await Promise.all([
    sql`select id, date, mode, skipped, effort, duration_min, notes, entries, updated_at, deleted
        from workouts where date >= ${since} and not deleted order by date`,
    sql`select id, date, kg, updated_at, deleted from body_weights where date >= ${since} and not deleted order by date`,
    sql`select id, date, meal_type, description, kcal, protein_g, advice, updated_at, deleted
        from meals where date >= ${since} and not deleted order by date, created_at`,
  ]);
  return {
    workouts: workouts.map((w) => ({ ...w, updated_at: iso(w.updated_at) })) as unknown as Workout[],
    weights: weights.map((w) => ({ ...w, updated_at: iso(w.updated_at) })) as unknown as BodyWeight[],
    meals: meals.map((m) => ({ ...m, updated_at: iso(m.updated_at) })) as unknown as Meal[],
  };
}

export async function workoutsSince(since: string | null): Promise<Workout[]> {
  const rows = since
    ? await sql`select id, date, mode, skipped, effort, duration_min, notes, entries, updated_at, deleted
                from workouts where not deleted and date >= ${since}`
    : await sql`select id, date, mode, skipped, effort, duration_min, notes, entries, updated_at, deleted
                from workouts where not deleted`;
  return rows.map((w) => ({ ...w, updated_at: iso(w.updated_at) })) as unknown as Workout[];
}

export function activationDate(active: PlanRow, tz: string): string | null {
  return active.activated_at ? localDate(tz, new Date(active.activated_at)) : null;
}

export async function progressFor(active: PlanRow | null, tz: string): Promise<Progress | null> {
  if (!active) return null;
  const since = activationDate(active, tz);
  return computeProgress(active.plan.ladders, active.baseline, await workoutsSince(since), since);
}

export async function getDaily(date: string): Promise<{ date: string; plan: DailyPlan; generated_by: string } | null> {
  const [row] = await sql`select date, plan, generated_by from daily_plans where date = ${date}`;
  return (row as { date: string; plan: DailyPlan; generated_by: string } | undefined) ?? null;
}

/** Everything the phone needs, in one response. */
export async function bootstrap() {
  const profile = await getProfile();
  const tz = profile?.timezone ?? "UTC";
  const today = localDate(tz);
  const [active, proposed, settings, logs, daily, subs] = await Promise.all([
    getPlan("active"),
    getPlan("proposed"),
    getSettings(),
    recentLogs(120, today),
    getDaily(today),
    sql`select count(*)::int as n from push_subscriptions`,
  ]);
  return {
    today,
    profile,
    active,
    proposed,
    progress: await progressFor(active, tz),
    daily,
    reminders: settings.reminders,
    push: { vapid_public_key: Deno.env.get("VAPID_PUBLIC_KEY") ?? null, subscriptions: subs[0].n },
    ...logs,
    server_time: new Date().toISOString(),
  };
}
