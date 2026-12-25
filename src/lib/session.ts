// Timed session engine: pure functions over a serialisable state, driven by timestamps
// (not interval counts), so it stays correct when the phone sleeps or the tab is in the background.
import { COOLDOWN_SEC, MIN_REST_SEC, switchSec, WARMUP_SEC, workSec } from "../../supabase/functions/_shared/logic.ts";
import type { DailyBlock } from "./types.ts";

export type Mode = "home" | "travel";
export type Phase = "warmup" | "work" | "rest" | "cooldown" | "done";

export interface SessionBlock {
  kind?: DailyBlock["kind"];
  ladder_id: string | null;
  name: string;
  unit: "reps" | "seconds";
  target: number;
  sets: number; // planned at start
  rest_sec: number; // the coach's rest for this exercise
  cues: string[];
}

export interface SessionState {
  v: 1;
  date: string;
  mode: Mode;
  allottedSec: number;
  blocks: SessionBlock[];
  hasWarmup: boolean;
  hasCooldown: boolean;
  phase: Phase;
  blockIdx: number;
  setIdx: number; // 0-based set within the block
  phaseStartedAt: number; // ms
  phaseLengthSec: number | null; // countdown length; null = open-ended (rep sets)
  startedAt: number;
  pausedAt: number | null;
  pausedMs: number; // total paused time
  plannedSets: number[]; // can shrink when running behind
  restFactor: number; // 1 = the coach's rests; < 1 when shortened
  logs: number[][]; // reps or seconds per completed set, per block
  notes: string[]; // auto-adjust messages
}

export function blocksFor(dailyBlocks: DailyBlock[], mode: Mode): SessionBlock[] {
  return dailyBlocks.map((b) => {
    const v = mode === "home" ? b : { ...b, ...b.travel };
    return { kind: b.kind, ladder_id: b.ladder_id, name: v.name, unit: v.unit, target: v.target, sets: v.sets, rest_sec: b.rest_sec, cues: v.cues };
  });
}

export function startSession(opts: { date: string; mode: Mode; allottedMin: number; blocks: SessionBlock[]; warmup: boolean; cooldown: boolean; now: number }): SessionState {
  const s: SessionState = {
    v: 1, date: opts.date, mode: opts.mode, allottedSec: opts.allottedMin * 60, blocks: opts.blocks,
    hasWarmup: opts.warmup, hasCooldown: opts.cooldown,
    phase: "warmup", blockIdx: 0, setIdx: 0, phaseStartedAt: opts.now, phaseLengthSec: WARMUP_SEC,
    startedAt: opts.now, pausedAt: null, pausedMs: 0,
    plannedSets: opts.blocks.map((b) => b.sets), restFactor: 1, logs: opts.blocks.map(() => []), notes: [],
  };
  return opts.warmup ? s : enterWork(s, 0, opts.now);
}

export function elapsedSec(s: SessionState, now: number): number {
  return Math.floor(Math.max(0, now - s.startedAt - s.pausedMs - (s.pausedAt ? now - s.pausedAt : 0)) / 1000);
}

/** Seconds into the current phase (pauses excluded). */
export function phaseElapsedSec(s: SessionState, now: number): number {
  const pausedNow = s.pausedAt ? now - s.pausedAt : 0;
  return Math.floor(Math.max(0, now - s.phaseStartedAt - pausedNow) / 1000);
}

/** Seconds left in a countdown phase, or null for open-ended rep sets. */
export function phaseRemainingSec(s: SessionState, now: number): number | null {
  return s.phaseLengthSec == null ? null : Math.max(0, s.phaseLengthSec - phaseElapsedSec(s, now));
}

export function restFor(s: SessionState, blockIdx: number): number {
  const base = s.blocks[blockIdx].rest_sec;
  return base <= MIN_REST_SEC ? base : Math.max(MIN_REST_SEC, Math.round((base * s.restFactor) / 5) * 5);
}

/**
 * Planned seconds from the START of the current work set (phase "work"/"warmup") or the START
 * of the current rest (phase "rest") to the end of the session, with current rests and sets.
 */
function plannedRemaining(s: SessionState): number {
  let t = s.hasCooldown ? COOLDOWN_SEC : 0;
  for (let i = s.blockIdx; i < s.blocks.length; i++) {
    const w = workSec(s.blocks[i]), r = restFor(s, i);
    if (i === s.blockIdx && s.phase === "rest") {
      const n = s.plannedSets[i] - (s.setIdx + 1); // sets still to do; the current rest precedes each
      t += n * (w + r);
    } else {
      const n = i === s.blockIdx ? s.plannedSets[i] - s.setIdx : s.plannedSets[i];
      t += n * w + Math.max(0, n - 1) * r + (i > s.blockIdx ? switchSec(s.blocks[i]) : 0);
    }
  }
  return t;
}

/**
 * Keeps the session inside the allotted time. Called at each set boundary.
 * 1) shorten rests (never below 30 s); 2) if still over, drop the last set of the exercise with
 * the most sets left (never below 1 set). Restores the coach's rests when back on time.
 */
export function adjustToTime(s: SessionState, now: number): SessionState {
  const left = s.allottedSec - elapsedSec(s, now);
  const next = { ...s, plannedSets: [...s.plannedSets], notes: [...s.notes] };
  const remaining = plannedRemaining;

  next.restFactor = 1;
  let over = remaining(next) - left;
  if (over <= 0) {
    if (s.restFactor < 1) next.notes.push("Back on time: normal rests again.");
    return next;
  }
  // Shrink rests proportionally (binary search on the factor; rests floor at 30 s).
  let lo = 0, hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    next.restFactor = mid;
    if (remaining(next) - left > 0) hi = mid;
    else lo = mid;
  }
  next.restFactor = Math.round(lo * 100) / 100;
  over = remaining(next) - left;
  if (next.restFactor < s.restFactor - 0.04) next.notes.push(`Running behind: rests shortened to about ${Math.round(next.restFactor * 100)}% to finish on time.`);

  // Still over at minimum rests: drop sets.
  let guard = 20;
  while (over > 0 && guard-- > 0) {
    let pick = -1, most = 1;
    for (let i = s.blockIdx; i < s.blocks.length; i++) {
      const done = i === s.blockIdx ? s.setIdx + 1 : 0; // never drop the current or a finished set
      const todo = next.plannedSets[i] - done;
      if (next.plannedSets[i] > 1 && todo > 0 && next.plannedSets[i] >= most) {
        most = next.plannedSets[i];
        pick = i;
      }
    }
    if (pick < 0) break;
    next.plannedSets[pick]--;
    next.notes.push(`Running behind: dropped the last set of ${s.blocks[pick].name} (${next.plannedSets[pick]} sets now).`);
    over = remaining(next) - left;
  }
  return next;
}

function enterWork(s: SessionState, blockIdx: number, now: number, setIdx = 0): SessionState {
  if (blockIdx >= s.blocks.length) return enterCooldown(s, now);
  const b = s.blocks[blockIdx];
  return { ...s, phase: "work", blockIdx, setIdx, phaseStartedAt: now, phaseLengthSec: b.unit === "seconds" ? b.target : null };
}

function enterCooldown(s: SessionState, now: number): SessionState {
  return s.hasCooldown
    ? { ...s, phase: "cooldown", phaseStartedAt: now, phaseLengthSec: COOLDOWN_SEC }
    : { ...s, phase: "done", phaseStartedAt: now, phaseLengthSec: null };
}

/** Finish the current work set with the reps/seconds actually done, then rest (or move on). */
export function completeSet(s0: SessionState, amount: number, now: number): SessionState {
  if (s0.phase !== "work") return s0;
  const logs = s0.logs.map((l, i) => (i === s0.blockIdx ? [...l, Math.max(0, Math.round(amount))] : l));
  let s: SessionState = { ...s0, logs };
  const lastSetOfBlock = s.setIdx + 1 >= s.plannedSets[s.blockIdx];
  const lastBlock = s.blockIdx + 1 >= s.blocks.length;
  if (lastSetOfBlock && lastBlock) return enterCooldown(s, now);
  s = { ...s, phase: "rest", phaseStartedAt: now };
  s = adjustToTime(s, now);
  // Re-check after adjusting: the current block may now have fewer sets.
  const nowLast = s.setIdx + 1 >= s.plannedSets[s.blockIdx];
  const rest = nowLast ? switchSec(s.blocks[s.blockIdx + 1]) : restFor(s, s.blockIdx);
  return { ...s, phaseLengthSec: rest };
}

/** Move past the current countdown (timer ran out, or the user tapped Skip/Next). */
export function advance(s: SessionState, now: number): SessionState {
  switch (s.phase) {
    case "warmup":
      return adjustToTime(enterWork(s, 0, now), now);
    case "rest": {
      const nextSet = s.setIdx + 1;
      return nextSet < s.plannedSets[s.blockIdx] ? enterWork(s, s.blockIdx, now, nextSet) : enterWork(s, s.blockIdx + 1, now);
    }
    case "work": // a hold that ran its full time
      return completeSet(s, s.blocks[s.blockIdx].target, now);
    case "cooldown":
      return { ...s, phase: "done", phaseStartedAt: now, phaseLengthSec: null };
    default:
      return s;
  }
}

/** +/- seconds on the current rest. */
export function nudgeRest(s: SessionState, deltaSec: number): SessionState {
  if (s.phase !== "rest" || s.phaseLengthSec == null) return s;
  return { ...s, phaseLengthSec: Math.max(5, s.phaseLengthSec + deltaSec) };
}

export function pause(s: SessionState, now: number): SessionState {
  return s.pausedAt ? s : { ...s, pausedAt: now };
}
export function resume(s: SessionState, now: number): SessionState {
  if (!s.pausedAt) return s;
  const d = now - s.pausedAt;
  // Shift the phase start so the countdown continues where it stopped.
  return { ...s, pausedAt: null, pausedMs: s.pausedMs + d, phaseStartedAt: s.phaseStartedAt + d };
}

export function endEarly(s: SessionState, now: number): SessionState {
  return { ...s, phase: "done", phaseStartedAt: now, phaseLengthSec: null, pausedAt: null };
}

/** Seconds the session is projected to run past the allotted time (positive = behind). */
export function behindBySec(s: SessionState, now: number): number {
  if (s.phase === "done") return 0;
  const used = elapsedSec(s, now);
  if (s.phase === "cooldown") return used + (phaseRemainingSec(s, now) ?? 0) - s.allottedSec;
  if (s.phase === "warmup") {
    return used + (phaseRemainingSec(s, now) ?? 0) + plannedRemaining({ ...s, phase: "work", blockIdx: 0, setIdx: 0 }) - s.allottedSec;
  }
  return used + Math.max(0, plannedRemaining(s) - phaseElapsedSec(s, now)) - s.allottedSec;
}

/** Seconds actually spent per kind of work, to estimate the calories burned. */
export function effortSec(s: SessionState, now: number): { strength: number; cardio: number; stretch: number } {
  const out = { strength: 0, cardio: 0, stretch: 0 };
  s.blocks.forEach((b, i) => {
    if (b.kind === "cardio" || b.kind === "stretch") out[b.kind] += s.logs[i].reduce((a, x) => a + x, 0);
    else out.strength += s.logs[i].reduce((a, x) => a + (b.unit === "seconds" ? x : workSec({ target: x, unit: "reps" })) + b.rest_sec, 0);
  });
  const el = elapsedSec(s, now), sum = out.strength + out.cardio + out.stretch;
  // Never count more time than the session really took.
  const f = sum > el && sum > 0 ? el / sum : 1;
  return { strength: out.strength * f, cardio: out.cardio * f, stretch: out.stretch * f };
}

export const fmtClock = (sec: number) => {
  const sgn = sec < 0 ? "-" : "";
  const a = Math.abs(sec);
  return `${sgn}${Math.floor(a / 60)}:${String(a % 60).padStart(2, "0")}`;
};
