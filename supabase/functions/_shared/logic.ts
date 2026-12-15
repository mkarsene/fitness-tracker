// Pure, deterministic logic shared by the server and the phone (offline).
import type { DailyPlan, Ladder, Plan, Workout } from "./schemas.ts";

// ---------- Dates in the user's time zone ----------
export function localDate(tz: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
export function localTime(tz: string, at: Date = new Date()): string {
  const s = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return s; // "HH:MM"
}
export function weekday(isoDate: string): number {
  return new Date(isoDate + "T12:00:00Z").getUTCDay();
}
export function addDays(isoDate: string, n: number): string {
  const d = new Date(isoDate + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

// ---------- Progression ----------
export interface LadderProgress {
  ladder_id: string;
  step_index: number;
  streak: number; // consecutive qualifying sessions at the current step
  needed: number; // sessions needed to advance from current step
  maxed: boolean;
  history: { date: string; step_index: number }[]; // level-ups
}
export type Progress = Record<string, LadderProgress>;

/** A set "hits" when it reaches the step target; a session hits when at least `sets` sets hit. */
export function sessionHits(step: { sets: number; target: number }, reps: number[]): boolean {
  return reps.filter((r) => r >= step.target).length >= step.sets;
}

/**
 * Replays home workouts (in date order) since the plan was activated.
 * Advance one step after `advance_after_sessions` hits in a row at the current step.
 * Travel and skipped sessions never change progression.
 */
export function computeProgress(
  ladders: Ladder[],
  baseline: Record<string, number> | null,
  workouts: Workout[],
  since?: string | null,
): Progress {
  const out: Progress = {};
  for (const l of ladders) {
    const start = Math.min(Math.max(baseline?.[l.id] ?? l.start_step, 0), l.steps.length - 1);
    out[l.id] = { ladder_id: l.id, step_index: start, streak: 0, needed: l.steps[start].advance_after_sessions, maxed: start === l.steps.length - 1, history: [] };
  }
  const list = workouts
    .filter((w) => !w.deleted && !w.skipped && w.mode === "home" && (!since || w.date >= since))
    .sort((a, b) => (a.date === b.date ? a.updated_at.localeCompare(b.updated_at) : a.date.localeCompare(b.date)));
  for (const w of list) {
    for (const l of ladders) {
      const p = out[l.id];
      const e = w.entries.find((x) => x.ladder_id === l.id && x.step_index === p.step_index);
      if (!e) continue;
      const step = l.steps[p.step_index];
      if (sessionHits(step, e.sets)) {
        p.streak++;
        if (p.streak >= step.advance_after_sessions && p.step_index < l.steps.length - 1) {
          p.step_index++;
          p.streak = 0;
          p.history.push({ date: w.date, step_index: p.step_index });
        }
      } else {
        p.streak = 0;
      }
      p.needed = l.steps[p.step_index].advance_after_sessions;
      p.maxed = p.step_index === l.steps.length - 1;
    }
  }
  return out;
}

// ---------- Session timing (shared by the server checks, the fallback plan and the phone's timer) ----------
export const SEC_PER_REP = 3; // rough time per rep, used for planning
export const WARMUP_SEC = 150;
export const COOLDOWN_SEC = 120;
export const SWITCH_SEC = 30; // moving from one exercise to the next
export const MIN_REST_SEC = 30;

type TimedBlock = { sets: number; target: number; unit: "reps" | "seconds"; rest_sec: number };
export const workSec = (b: { target: number; unit: "reps" | "seconds" }) => (b.unit === "seconds" ? b.target : b.target * SEC_PER_REP);

/** Planned length of a session in seconds: warm-up + sets + rests between sets + switches + cool-down. */
export function estimateSessionSec(d: { warmup: string[]; cooldown: string[]; blocks: TimedBlock[] }): number {
  let t = (d.warmup.length ? WARMUP_SEC : 0) + (d.cooldown.length ? COOLDOWN_SEC : 0);
  d.blocks.forEach((b, i) => {
    t += b.sets * workSec(b) + Math.max(0, b.sets - 1) * b.rest_sec + (i > 0 ? SWITCH_SEC : 0);
  });
  return t;
}

/** Picks one rest time (30-120 s) so the blocks fit the budget. */
export function fitRestSec(blocks: { sets: number; target: number; unit: "reps" | "seconds" }[], budgetSec: number, withWarmCool = true): number {
  const fixed = (withWarmCool ? WARMUP_SEC + COOLDOWN_SEC : 0) + blocks.reduce((a, b, i) => a + b.sets * workSec(b) + (i > 0 ? SWITCH_SEC : 0), 0);
  const gaps = blocks.reduce((a, b) => a + Math.max(0, b.sets - 1), 0);
  if (!gaps) return 60;
  return Math.max(MIN_REST_SEC, Math.min(120, Math.floor((budgetSec - fixed) / gaps / 5) * 5));
}

// ---------- Fallback daily plan (offline, or if Claude is unavailable) ----------
export function fallbackDaily(
  plan: Plan,
  progress: Progress,
  workouts: Workout[],
  date: string,
  reason: string,
): DailyPlan {
  const isTraining = plan.schedule.training_weekdays.includes(weekday(date));
  const yesterday = addDays(date, -1);
  const missedYesterday = plan.schedule.training_weekdays.includes(weekday(yesterday)) &&
    !workouts.some((w) => w.date === yesterday && !w.deleted && !w.skipped);
  const food = { kcal: plan.targets.kcal, protein_g: plan.targets.protein_g, focus: "Stick to your meal plan; hit protein first." };

  if (!isTraining) {
    return {
      session_type: missedYesterday ? "training" : "recovery",
      duration_min: missedYesterday ? Math.min(plan.schedule.session_minutes, 20) : 10,
      note: missedYesterday
        ? `${reason} You missed yesterday's session, so here is a short, easy catch-up.`
        : `${reason} Rest day: an easy 10-minute mobility routine keeps you moving.`,
      warmup: [],
      blocks: missedYesterday ? blocksFor(plan, progress, -1, Math.min(plan.schedule.session_minutes, 20)) : [],
      cooldown: missedYesterday ? ["2 min easy stretching"] : ["Neck & shoulder circles, 1 min", "Hip flexor stretch, 1 min/side", "Cat-cow, 1 min", "Deep squat hold, 1 min", "10-20 min walk if you can"],
      food,
      suggest_replan: false,
    };
  }
  return {
    session_type: "training",
    duration_min: plan.schedule.session_minutes,
    note: missedYesterday
      ? `${reason} Yesterday was missed, so today is one set lighter to ease back in.`
      : `${reason} Standard session at your current levels.`,
    warmup: ["Arm circles + shoulder rolls, 1 min", "Bodyweight squats x10", "Scap pull-ups or band pull-aparts x10", "Plank 20 s"],
    blocks: blocksFor(plan, progress, missedYesterday ? -1 : 0),
    cooldown: ["Chest/doorway stretch, 30 s", "Hamstring stretch, 30 s/side", "Dead hang or child's pose, 30 s"],
    food,
    suggest_replan: false,
  };
}

function blocksFor(plan: Plan, progress: Progress, setDelta: number, minutes = plan.schedule.session_minutes) {
  const blocks = plan.ladders.map((l) => {
    const idx = progress[l.id]?.step_index ?? l.start_step;
    const s = l.steps[idx];
    return {
      ladder_id: l.id,
      name: s.name,
      sets: Math.max(1, s.sets + setDelta),
      target: s.target,
      unit: s.unit,
      rest_sec: 60,
      cues: s.cues,
      travel: s.travel,
    };
  });
  const rest = fitRestSec(blocks, minutes * 60);
  return blocks.map((b) => ({ ...b, rest_sec: rest }));
}

// ---------- Small helpers ----------
export function sum<T>(xs: T[], f: (x: T) => number | null | undefined): number {
  return xs.reduce((a, x) => a + (f(x) ?? 0), 0);
}
