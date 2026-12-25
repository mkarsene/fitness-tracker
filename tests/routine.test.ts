import { describe, expect, it } from "vitest";
import { addDays, computeProgress, estimateSessionSec } from "../supabase/functions/_shared/logic.ts";
import { catchUp, composeDay, dayKind, DEFAULT_ROUTINE, homeDays, maintenanceKcal, MENU, MENU_TOTALS, plannedBurn, prepSteps, shoppingList, strengthMinutes, weekStart } from "../supabase/functions/_shared/routine.ts";
import type { DailyPlan, Meal, Plan, Routine, Workout } from "../supabase/functions/_shared/schemas.ts";
import { effortSec, startSession, completeSet } from "../src/lib/session.ts";

const step = { name: "Pull", sets: 3, target: 8, unit: "reps" as const, advance_after_sessions: 2, cues: [], travel: { name: "Table row", sets: 3, target: 8, unit: "reps" as const, cues: [] } };
const ladders = (["pull", "push", "legs", "core"] as const).map((id) => ({ id, name: id, category: id, start_step: 0, steps: [step] }));
const plan = { ladders } as unknown as Plan;
const ai: DailyPlan = {
  session_type: "training", duration_min: 30, note: "", warmup: ["x"], cooldown: ["y"], suggest_replan: false, food: { kcal: 1, protein_g: 1, focus: "" },
  blocks: ladders.map((l) => ({ ladder_id: l.id, name: l.id, sets: 3, target: 8, unit: "reps" as const, rest_sec: 60, cues: [], travel: step.travel })),
};
const progress = computeProgress(plan.ladders, null, []);
const MON = "2026-12-14", SAT = "2026-12-19", SUN = "2026-12-20";
const day = (date: string, routine: Routine = DEFAULT_ROUTINE, cu: Parameters<typeof composeDay>[1]["catchUp"] = null) =>
  composeDay(ai, { date, routine, plan, progress, catchUp: cu });
const meal = (date: string, kcal: number, deleted = false) => ({ id: date + kcal, date, kcal, deleted }) as unknown as Meal;
const workout = (date: string) => ({ id: date, date, deleted: false, skipped: false }) as unknown as Workout;

describe("menu, shopping and prep", () => {
  it("is 4 meals of about 2,000 kcal with plenty of protein", () => {
    expect(MENU).toHaveLength(4);
    expect(Math.abs(MENU_TOTALS.kcal - 2000)).toBeLessThanOrEqual(20);
    expect(MENU_TOTALS.protein_g).toBeGreaterThanOrEqual(150);
  });
  it("is a deficit for an average adult, even without training", () => {
    expect(maintenanceKcal({ sex: "male", height_cm: 180, age: 38, activity: "light" }, 90)).toBeGreaterThan(MENU_TOTALS.kcal);
  });
  it("scales with the days at home", () => {
    expect(shoppingList(7).find((i) => i.id === "eggs")?.amount).toBe("21");
    expect(shoppingList(7).find((i) => i.id === "chicken")?.amount).toBe("1.6 kg");
    expect(shoppingList(0)).toEqual([]);
    expect(prepSteps(7).find((s) => s.id === "store")?.detail).toMatch(/Freezer: the other 4/);
    expect(prepSteps(2).find((s) => s.id === "store")?.detail).not.toMatch(/Freezer/);
  });
  it("skips trip days", () => {
    expect(weekStart(SUN)).toBe(MON);
    expect(homeDays(MON, [{ start: "2026-12-01", end: "2026-12-16", place: "" }])).toBe(4);
    expect(homeDays(MON, [], SAT)).toBe(2);
  });
});

describe("the day", () => {
  it("has 3 calisthenics days, 3 stretch + cardio days and 1 rest day", () => {
    const kinds = Array.from({ length: 7 }, (_, i) => dayKind(addDays(MON, i), DEFAULT_ROUTINE));
    expect(kinds).toEqual(["training", "mobility", "training", "mobility", "training", "mobility", "rest"]);
  });
  it("starts and ends with stretching and fits the hour", () => {
    for (const d of [day(MON), day(SAT)]) {
      expect(d.blocks[0].kind).toBe("stretch");
      expect(d.blocks.at(-1)?.kind).toBe("stretch");
      expect(d.duration_min).toBeLessThanOrEqual(60);
      expect(estimateSessionSec(d)).toBeLessThanOrEqual(3600);
      expect(plannedBurn(d, 85)).toBeGreaterThan(150);
    }
    expect(day(MON).blocks.filter((b) => b.kind === "strength")).toHaveLength(4);
    expect(day(SAT).blocks.some((b) => b.kind === "strength")).toBe(false);
    expect(day(SUN).blocks).toEqual([]);
    expect(strengthMinutes(DEFAULT_ROUTINE)).toBe(35);
  });
});

describe("after a trip", () => {
  const trips = [{ start: "2026-12-07", end: "2026-12-12", place: "" }];
  const meals = [meal("2026-12-08", 2906), meal("2026-12-09", 1500), meal("2026-12-10", 5000, true), meal("2026-12-13", 4000)];
  it("turns what you ate over plan into harder sessions, until they're done", () => {
    const c = catchUp(trips, meals, [], MON)!;
    expect(c.excess_kcal).toBe(2906 - MENU_TOTALS.kcal);
    expect(c.sessions_left).toBe(10);
    expect(catchUp(trips, meals, [workout("2026-12-13")], MON)?.sessions_left).toBe(9);
    expect(catchUp(trips, [], [], MON)).toBeNull();
    expect(catchUp(trips, meals, [], "2026-12-10")).toBeNull(); // still away
    const hard = day(MON, DEFAULT_ROUTINE, c);
    expect(hard.blocks.find((b) => b.kind === "strength")?.sets).toBe(4);
    expect(hard.duration_min).toBeLessThanOrEqual(60);
    expect(plannedBurn(day(SAT, DEFAULT_ROUTINE, c), 85)).toBeGreaterThan(plannedBurn(day(SAT), 85));
  });
});

describe("burn", () => {
  it("counts each kind of work, never more than the time spent", () => {
    const blocks = [{ kind: "cardio" as const, ladder_id: null, name: "Run", unit: "seconds" as const, target: 600, sets: 1, rest_sec: 30, cues: [] }];
    const s = completeSet(startSession({ date: MON, mode: "home", allottedMin: 60, blocks, warmup: false, cooldown: false, now: 0 }), 600, 300_000);
    expect(effortSec(s, 300_000)).toEqual({ strength: 0, cardio: 300, stretch: 0 });
  });
});
