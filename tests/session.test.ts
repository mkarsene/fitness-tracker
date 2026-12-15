import { describe, expect, it } from "vitest";
import { estimateSessionSec, fitRestSec } from "../supabase/functions/_shared/logic.ts";
import { adjustToTime, advance, behindBySec, completeSet, elapsedSec, nudgeRest, pause, phaseRemainingSec, resume, type SessionBlock, startSession } from "../src/lib/session.ts";

const B = (name: string, sets: number, target: number, unit: "reps" | "seconds", rest = 60): SessionBlock =>
  ({ ladder_id: name, name, unit, target, sets, rest_sec: rest, cues: [] });
const blocks = [B("hang", 3, 20, "seconds", 60), B("push", 3, 10, "reps", 60)];
const t0 = 1_000_000;
const S = (sec: number) => t0 + sec * 1000;

describe("session timing", () => {
  it("estimates a session and fits rests into the budget", () => {
    const d = { warmup: ["x"], cooldown: ["y"], blocks: blocks };
    // 150 + 120 + hang(3*20 + 2*60) + switch 30 + push(3*30 + 2*60) = 690
    expect(estimateSessionSec(d)).toBe(690);
    const rest = fitRestSec(blocks, 10 * 60);
    expect(rest).toBeGreaterThanOrEqual(30);
    expect(estimateSessionSec({ ...d, blocks: blocks.map((b) => ({ ...b, rest_sec: rest })) })).toBeLessThanOrEqual(600);
  });

  it("runs warm-up → hold countdown → rest → … → cool-down → done", () => {
    let s = startSession({ date: "2026-12-15", mode: "home", allottedMin: 25, blocks, warmup: true, cooldown: true, now: t0 });
    expect(s.phase).toBe("warmup");
    expect(phaseRemainingSec(s, S(10))).toBe(140);
    s = advance(s, S(150));
    expect([s.phase, s.phaseLengthSec]).toEqual(["work", 20]); // hold = countdown
    s = advance(s, S(170)); // hold finished: logged at target, rest starts
    expect(s.logs[0]).toEqual([20]);
    expect([s.phase, s.phaseLengthSec]).toEqual(["rest", 60]);
    s = advance(s, S(230));
    expect([s.phase, s.setIdx]).toEqual(["work", 1]);
    s = completeSet(s, 15, S(245)); // stopped early
    s = advance(s, S(305));
    s = advance(s, S(325));
    expect([s.phase, s.phaseLengthSec]).toEqual(["rest", 30]); // switch to the next exercise
    s = advance(s, S(355));
    expect([s.phase, s.blockIdx, s.phaseLengthSec]).toEqual(["work", 1, null]); // reps = open-ended
    for (let i = 0; i < 3; i++) {
      s = completeSet(s, 10 - i, S(400 + i * 100));
      if (i < 2) s = advance(s, S(460 + i * 100));
    }
    expect(s.phase).toBe("cooldown");
    expect(s.logs).toEqual([[20, 15, 20], [10, 9, 8]]);
    s = advance(s, S(800));
    expect(s.phase).toBe("done");
  });

  it("pauses the clock and the countdown", () => {
    let s = startSession({ date: "d", mode: "home", allottedMin: 25, blocks, warmup: true, cooldown: true, now: t0 });
    s = pause(s, S(10));
    expect(phaseRemainingSec(s, S(100))).toBe(140);
    s = resume(s, S(100));
    expect(phaseRemainingSec(s, S(110))).toBe(130);
    expect(elapsedSec(s, S(110))).toBe(20);
  });

  it("shortens rests, then drops sets, to finish on time", () => {
    // 9 min allotted for ~11.5 min of plan: running behind from the start.
    let s = startSession({ date: "d", mode: "home", allottedMin: 9, blocks, warmup: true, cooldown: true, now: t0 });
    s = advance(s, S(150));
    expect(s.restFactor).toBeLessThan(1);
    expect(s.notes.join(" ")).toMatch(/rests shortened/);
    // Very slow set: way behind -> sets get dropped, never below 1, never the current one.
    s = completeSet(s, 20, S(400));
    expect(s.plannedSets.reduce((a, b) => a + b, 0)).toBeLessThan(6);
    expect(s.plannedSets.every((n) => n >= 1)).toBe(true);
    expect(s.notes.join(" ")).toMatch(/dropped the last set/);
    expect(behindBySec(s, S(400))).toBeLessThanOrEqual(60);
  });

  it("keeps Claude's rests when on time, and +/- adjusts a rest", () => {
    let s = startSession({ date: "d", mode: "home", allottedMin: 25, blocks, warmup: false, cooldown: true, now: t0 });
    expect(s.phase).toBe("work");
    s = completeSet(s, 20, S(20));
    expect(s.restFactor).toBe(1);
    expect(s.phaseLengthSec).toBe(60);
    expect(nudgeRest(s, 15).phaseLengthSec).toBe(75);
    expect(nudgeRest(s, -15).phaseLengthSec).toBe(45);
    expect(adjustToTime(s, S(20)).notes).toEqual([]);
  });
});
