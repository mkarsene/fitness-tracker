import { describe, expect, it } from "vitest";
import { addDays, computeProgress, fallbackDaily, localDate, sessionHits, weekday } from "../supabase/functions/_shared/logic.ts";
import { checkDaily, checkPlan, Plan, toOutputSchema, type Workout } from "../supabase/functions/_shared/schemas.ts";

const step = (name: string, sets: number, target: number) => ({
  name, sets, target, unit: "reps" as const, advance_after_sessions: 2, cues: [],
  travel: { name: name + " (travel)", sets, target, unit: "reps" as const, cues: [] },
});
const ladder = (id: string, category: "pull" | "push" | "legs" | "core") => ({
  id, name: id, category, start_step: 0, steps: [step(id + "1", 3, 5), step(id + "2", 3, 5), step(id + "3", 3, 5)],
});
const plan: Plan = {
  summary: "s",
  goals: { target_weight_kg: 78, target_date: "2027-06-30", weekly_change_kg: -0.4, skills: [{ id: "a", name: "A", ladder_id: "pull", step_index: 2, description: "" }] },
  targets: { kcal: 2100, protein_g: 150, carbs_g: 200, fat_g: 70, water_l: 2.5 },
  schedule: { training_weekdays: [1, 3, 5], session_minutes: 25, structure: "" },
  ladders: [ladder("pull", "pull"), ladder("push", "push"), ladder("legs", "legs"), ladder("core", "core")],
  meal_plan: { meals: [{ meal_type: "lunch", title: "x", items: [], approx_kcal: 500, approx_protein_g: 40 }], guidelines: [] },
  safety_notes: [],
};

let n = 0;
const w = (date: string, sets: number[], o: Partial<Workout> = {}): Workout => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, date, mode: "home", skipped: false, effort: 6, duration_min: 20, notes: null,
  entries: [{ ladder_id: "pull", name: "x", step_index: o.entries?.[0]?.step_index ?? 0, unit: "reps", target: 5, sets }],
  updated_at: date + "T10:00:00Z", deleted: false, ...o,
});

describe("progression", () => {
  it("a session hits when enough sets reach the target", () => {
    expect(sessionHits({ sets: 3, target: 5 }, [5, 5, 5])).toBe(true);
    expect(sessionHits({ sets: 3, target: 5 }, [5, 5, 4])).toBe(false);
    expect(sessionHits({ sets: 3, target: 5 }, [6, 4, 5, 5])).toBe(true);
  });

  it("advances after 2 hits in a row, and a miss resets the streak", () => {
    const p1 = computeProgress(plan.ladders, null, [w("2026-12-01", [5, 5, 5]), w("2026-12-03", [5, 5, 4]), w("2026-12-05", [5, 5, 5])]);
    expect(p1.pull.step_index).toBe(0);
    expect(p1.pull.streak).toBe(1);
    const p2 = computeProgress(plan.ladders, null, [w("2026-12-01", [5, 5, 5]), w("2026-12-03", [5, 5, 5])]);
    expect(p2.pull.step_index).toBe(1);
    expect(p2.pull.history).toEqual([{ date: "2026-12-03", step_index: 1 }]);
  });

  it("ignores travel, skipped, deleted and old-step sessions", () => {
    const p = computeProgress(plan.ladders, null, [
      w("2026-12-01", [5, 5, 5], { mode: "travel" }),
      w("2026-12-02", [5, 5, 5], { skipped: true }),
      w("2026-12-03", [5, 5, 5], { deleted: true }),
    ]);
    expect(p.pull.step_index).toBe(0);
    expect(p.pull.streak).toBe(0);
  });

  it("starts from the baseline and never passes the last step", () => {
    const p = computeProgress(plan.ladders, { pull: 2 }, [w("2026-12-01", [9, 9, 9], { entries: [{ ladder_id: "pull", name: "x", step_index: 2, unit: "reps", target: 5, sets: [9, 9, 9] }] })]);
    expect(p.pull.step_index).toBe(2);
    expect(p.pull.maxed).toBe(true);
  });
});

describe("fallback daily plan", () => {
  it("trains on scheduled days at the current level", () => {
    const mon = "2026-12-14";
    expect(weekday(mon)).toBe(1);
    const d = fallbackDaily(plan, computeProgress(plan.ladders, null, []), [], mon, "Offline.");
    expect(d.session_type).toBe("training");
    expect(d.blocks).toHaveLength(4);
    expect(d.blocks[0].sets).toBe(3);
    expect(checkDaily(d, plan, 25)).toBeNull();
  });
  it("eases back after a missed training day", () => {
    const wed = "2026-12-16"; // Friday done, Monday missed
    const d = fallbackDaily(plan, computeProgress(plan.ladders, null, []), [w("2026-12-11", [5, 5, 5])], wed, "x");
    expect(d.note).toMatch(/missed/);
    expect(d.blocks[0].sets).toBe(2);
  });
  it("adds no strength work on other days", () => {
    expect(fallbackDaily(plan, computeProgress(plan.ladders, null, []), [], "2026-12-15", "x").blocks).toEqual([]);
  });
});

describe("validation", () => {
  it("accepts a sane plan and rejects bad numbers", () => {
    expect(checkPlan(plan, 25)).toBeNull();
    expect(checkPlan({ ...plan, targets: { ...plan.targets, kcal: 800 } }, 25)).toMatch(/kcal/);
    expect(checkPlan({ ...plan, ladders: plan.ladders.slice(0, 2) }, 25)).toMatch(/4 ladders/);
  });
  it("builds a strict JSON schema without bounds keywords", () => {
    const js = JSON.stringify(toOutputSchema(Plan));
    expect(js).not.toMatch(/"minimum"|"maximum"|"\$schema"/);
    expect(js).toMatch(/"additionalProperties":false/);
  });
});

describe("dates", () => {
  it("uses the user's time zone", () => {
    const at = new Date("2026-12-15T23:30:00Z");
    expect(localDate("UTC", at)).toBe("2026-12-15");
    expect(localDate("Europe/Brussels", at)).toBe("2026-12-16");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});
