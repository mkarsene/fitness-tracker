import { useEffect, useMemo, useRef, useState } from "react";
import { estimateSessionSec } from "../../supabase/functions/_shared/logic.ts";
import { Flame, Icons, Ring, Stepper, toast } from "../components/ui.tsx";
import { streak, XP } from "../lib/gamify.ts";
import { beep, type CuePrefs, keepAwake, loadCuePrefs, saveCuePrefs, say, unlock, vibrate } from "../lib/cues.ts";
import {
  advance, behindBySec, blocksFor, completeSet, elapsedSec, endEarly, fmtClock, type Mode, nudgeRest, pause,
  phaseElapsedSec, phaseRemainingSec, resume, type SessionState, startSession,
} from "../lib/session.ts";
import { useStore } from "../lib/store.tsx";
import type { DailyPlan } from "../lib/types.ts";
import { nowIso, uuid } from "../lib/util.ts";

const STORE_KEY = "fit.session";

export function loadSavedSession(date: string): SessionState | null {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as SessionState | null;
    return s && s.v === 1 && s.date === date && s.phase !== "done" ? s : null;
  } catch {
    return null;
  }
}
function persist(s: SessionState | null) {
  try {
    if (s) localStorage.setItem(STORE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORE_KEY);
  } catch { /* ignore */ }
}

const unitLabel = (u: "reps" | "seconds", n: number) => (u === "seconds" ? `${n} s` : `${n} reps`);

export function SessionPlayer({ plan, mode, onClose }: { plan: DailyPlan; mode: Mode; onClose: () => void }) {
  const { today, save, progress, snap } = useStore();
  const [streakBefore] = useState(() => (snap ? streak(snap, today) : 0));
  const [activeToday] = useState(() => !!snap && [...snap.workouts.filter((w) => !w.skipped && !w.deleted), ...snap.meals.filter((m) => !m.deleted), ...snap.weights.filter((w) => !w.deleted)].some((x) => x.date === today));
  const [s, setS] = useState<SessionState | null>(() => loadSavedSession(today));
  const [now, setNow] = useState(Date.now());
  const [prefs, setPrefs] = useState<CuePrefs>(loadCuePrefs);
  const [reps, setReps] = useState(0);
  const [effort, setEffort] = useState(6);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const lastTick = useRef("");
  const lastPhase = useRef("");
  const lastNote = useRef(0);

  const blocks = useMemo(() => blocksFor(plan.blocks, mode), [plan.blocks, mode]);
  const planned = useMemo(() => estimateSessionSec({ warmup: plan.warmup, cooldown: plan.cooldown, blocks: blocks }), [plan, blocks]);

  // Save progress so a reload or a phone call doesn't lose the session.
  useEffect(() => persist(s), [s]);

  // Clock + screen on while running.
  const running = !!s && s.phase !== "done";
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    const release = keepAwake();
    return () => {
      clearInterval(id);
      release();
    };
  }, [running]);

  // Countdown finished -> next phase. Last 3 seconds beep.
  useEffect(() => {
    if (!s || s.pausedAt || s.phase === "done") return;
    const left = phaseRemainingSec(s, now);
    if (left == null) return;
    if (left === 0) {
      setS((cur) => (cur && cur.phaseStartedAt === s.phaseStartedAt ? advance(cur, Date.now()) : cur));
      return;
    }
    const key = `${s.phaseStartedAt}:${left}`;
    if (left <= 3 && lastTick.current !== key) {
      lastTick.current = key;
      beep(prefs, "tick");
    }
  }, [now, s, prefs]);

  // Cues when a phase starts.
  useEffect(() => {
    if (!s) return;
    const key = `${s.phase}:${s.blockIdx}:${s.setIdx}:${s.phaseStartedAt}`;
    if (lastPhase.current === key) return;
    const first = lastPhase.current === "";
    lastPhase.current = key;
    if (first && s.phase !== "warmup") return; // restored session: stay quiet
    const b = s.blocks[s.blockIdx];
    if (s.phase === "work") {
      setReps(b.target);
      beep(prefs, "go");
      vibrate(prefs, 300);
      say(prefs, `${b.name}. Set ${s.setIdx + 1} of ${s.plannedSets[s.blockIdx]}. ${b.unit === "seconds" ? `Hold ${b.target} seconds` : `${b.target} reps`}.`);
    } else if (s.phase === "rest") {
      beep(prefs, "end");
      vibrate(prefs, [100, 60, 100]);
      const nextSame = s.setIdx + 1 < s.plannedSets[s.blockIdx];
      const nb = nextSame ? b : s.blocks[s.blockIdx + 1];
      say(prefs, `Rest ${s.phaseLengthSec} seconds. Next: ${nb?.name ?? "cool down"}.`);
    } else if (s.phase === "cooldown") {
      beep(prefs, "end");
      say(prefs, "Great work. Cool down.");
    } else if (s.phase === "done") {
      beep(prefs, "end");
      vibrate(prefs, [200, 100, 200]);
      say(prefs, "Session complete.");
    } else if (s.phase === "warmup") {
      say(prefs, "Warm up.");
    }
    if (s.notes.length > lastNote.current) {
      lastNote.current = s.notes.length;
      if (!first) say(prefs, s.notes.at(-1)!.replace("Running behind: ", ""));
    }
  }, [s, prefs]);

  const setPref = (k: keyof CuePrefs) => {
    const p = { ...prefs, [k]: !prefs[k] };
    setPrefs(p);
    saveCuePrefs(p);
  };

  function start() {
    unlock();
    const t = Date.now();
    setS(startSession({ date: today, mode, allottedMin: plan.duration_min, blocks, warmup: plan.warmup.length > 0, cooldown: plan.cooldown.length > 0, now: t }));
    setNow(t);
  }

  async function finish() {
    if (!s) return;
    setSaving(true);
    const entries = s.blocks.map((b, i) => ({
      ladder_id: b.ladder_id,
      name: b.name,
      step_index: b.ladder_id ? progress?.[b.ladder_id]?.step_index ?? null : null,
      unit: b.unit,
      target: b.target,
      sets: s.logs[i],
    })).filter((e) => e.sets.length > 0);
    await save("workouts", {
      id: uuid(), date: s.date, mode: s.mode, skipped: false, effort,
      duration_min: Math.max(1, Math.round(elapsedSec(s, Date.now()) / 60)),
      notes: [notes.trim(), ...s.notes].filter(Boolean).join(" ").slice(0, 2000) || null,
      entries, updated_at: nowIso(), deleted: false,
    });
    persist(null);
    setSaving(false);
    toast(`+${XP.workout} XP`);
    onClose();
  }

  function discard() {
    if (s && s.logs.some((l) => l.length) && !confirm("Discard this session without saving?")) return;
    persist(null);
    onClose();
  }

  // ---------- Start screen ----------
  if (!s) {
    return (
      <div className="player start">
        <div className="between">
          <h2 style={{ fontSize: 26 }}>{plan.duration_min} min{mode === "travel" ? " · no equipment" : ""}</h2>
          <button className="round" aria-label="Close" onClick={onClose}>{Icons.close(18)}</button>
        </div>
        <div className="card stack" style={{ gap: 10 }}>
          {blocks.map((b, i) => (
            <div key={i} className="between">
              <b>{b.name}</b>
              <span className="pill" style={{ minHeight: 30, display: "inline-flex", alignItems: "center" }}>{b.sets} × {unitLabel(b.unit, b.target)}</span>
            </div>
          ))}
          <div className="tiny muted">Warm-up, rests and cool-down included · about {Math.round(planned / 60)} min</div>
        </div>
        <div className="grid3">
          <button className="chip" aria-pressed={prefs.beep} onClick={() => setPref("beep")}>Beeps</button>
          <button className="chip" aria-pressed={prefs.vibrate} onClick={() => setPref("vibrate")}>Buzz</button>
          <button className="chip" aria-pressed={prefs.voice} onClick={() => setPref("voice")}>Voice</button>
        </div>
        <button className="btn violet block" style={{ marginTop: "auto", minHeight: 64, fontSize: 21 }} onClick={start}>Let's go</button>
      </div>
    );
  }

  const b = s.blocks[s.blockIdx];
  const used = elapsedSec(s, now);
  const behind = behindBySec(s, now);
  const left = phaseRemainingSec(s, now);
  const nextSame = s.setIdx + 1 < s.plannedSets[s.blockIdx];
  const nb = nextSame ? b : s.blocks[s.blockIdx + 1];
  const paused = !!s.pausedAt;

  // ---------- Celebration ----------
  if (s.phase === "done") {
    const newStreak = activeToday ? streakBefore : streakBefore + 1;
    const near = s.blocks.map((bk) => (bk.ladder_id && progress?.[bk.ladder_id] ? { name: bk.name, p: progress[bk.ladder_id], id: bk.ladder_id } : null))
      .filter(Boolean).sort((x, y) => (x!.p.needed - x!.p.streak) - (y!.p.needed - y!.p.streak))[0];
    const steps = near ? snap?.active?.plan.ladders.find((l) => l.id === near.id)?.steps.length ?? 0 : 0;
    return (
      <div className="player celebrate">
        <div className="confetti" aria-hidden="true">
          <i style={{ left: 40, top: 70, width: 14, height: 26, background: "var(--violet)", transform: "rotate(-25deg)" }} />
          <i style={{ right: 50, top: 60, width: 18, height: 18, borderRadius: 99, background: "var(--coral)" }} />
          <i style={{ right: 40, top: 190, width: 12, height: 24, background: "var(--text)", transform: "rotate(30deg)" }} />
          <i style={{ left: 24, top: 230, width: 16, height: 16, borderRadius: 99, background: "#fff" }} />
        </div>
        <div className="badge-big"><Flame size={80} /></div>
        <h1 style={{ fontSize: 44, textAlign: "center", lineHeight: 1 }}>{newStreak}-day streak!</h1>
        <div className="row">
          <span style={{ background: "var(--text)", color: "var(--lime)", borderRadius: 999, padding: "8px 14px", font: "800 16px var(--display)" }}>+{XP.workout} XP</span>
          <span style={{ background: "#fff", borderRadius: 999, padding: "8px 14px", fontWeight: 700 }}>{fmtClock(used)}</span>
        </div>
        {near && s.mode === "home" && (
          <div className="card stack" style={{ width: "100%", gap: 10 }}>
            <div className="between" style={{ fontWeight: 700 }}>
              <span>{near.name}</span>
              <span style={{ color: "var(--violet)" }}>{near.p.maxed ? "Top level!" : `${Math.max(1, near.p.needed - near.p.streak)} more to level up`}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(1, steps)}, minmax(0, 1fr))`, gap: 6 }}>
              {Array.from({ length: steps }, (_, i) => (
                <i key={i} style={{ height: 12, borderRadius: 99, background: i < near.p.step_index ? "var(--violet)" : i === near.p.step_index ? `linear-gradient(90deg, var(--violet) ${(near.p.streak / Math.max(1, near.p.needed)) * 100}%, var(--violet-2) 0)` : "var(--violet-2)" }} />
              ))}
            </div>
          </div>
        )}
        <div style={{ fontWeight: 800, marginTop: 4 }}>How did it feel?</div>
        <div className="effort" role="group" aria-label="How did it feel">
          {([["Easy", 4], ["Good", 6], ["Hard", 9]] as const).map(([l, v]) => <button key={l} aria-pressed={effort === v} onClick={() => setEffort(v)}>{l}</button>)}
        </div>
        <details style={{ width: "100%" }}>
          <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}>Add a note</summary>
          <textarea className="input" rows={2} style={{ marginTop: 8 }} placeholder="pain, form, anything" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </details>
        <button className="btn primary block" style={{ marginTop: "auto" }} disabled={saving} onClick={finish}>{saving ? <span className="spinner" /> : "Nice!"}</button>
        <button className="btn ghost" onClick={discard}>Discard</button>
      </div>
    );
  }

  // ---------- Running ----------
  const cls = s.phase === "rest" ? "rest" : s.phase === "warmup" ? "warm" : s.phase === "cooldown" ? "cool" : "";
  const total = s.phaseLengthSec ?? 0;
  const ringVal = s.phaseLengthSec ? (left ?? 0) / total : 1;
  const label = s.phase === "warmup" ? "WARM-UP" : s.phase === "cooldown" ? "COOL-DOWN" : s.phase === "rest" ? (nextSame ? "REST" : "NEXT UP") : `SET ${s.setIdx + 1} OF ${s.plannedSets[s.blockIdx]}`;
  const heading = s.phase === "warmup" ? "Warm up" : s.phase === "cooldown" ? "Cool down" : s.phase === "rest" ? (nb?.name ?? "Cool down") : b.name;

  return (
    <div className={`player ${cls}`} aria-live="polite">
      <div className="row">
        <button className="round" aria-label="Pause and close" onClick={() => {
          persist(pause(s, Date.now()));
          onClose();
        }}>{Icons.close(18)}</button>
        <div className="segs" style={{ gridTemplateColumns: `repeat(${s.blocks.length}, minmax(0, 1fr))` }} aria-label={`Exercise ${s.blockIdx + 1} of ${s.blocks.length}`}>
          {s.blocks.map((_, i) => <i key={i} className={i <= s.blockIdx && s.phase !== "warmup" ? "on" : ""} />)}
        </div>
        <span style={{ fontWeight: 700, fontVariantNumeric: "tabular-nums", color: behind > 30 ? "var(--sun)" : undefined }}>{fmtClock(Math.max(0, s.allottedSec - used))}</span>
      </div>
      {s.notes.length > 0 && behind > 0 && <div className="tiny center" style={{ color: "var(--sun)" }}>{s.notes.at(-1)}</div>}

      <div className="center">
        <div className="sub" style={{ fontSize: 14, fontWeight: 800, letterSpacing: ".08em" }}>{label}</div>
        <h1 style={{ fontSize: 34, marginTop: 6 }}>{heading}</h1>
      </div>

      <div className="ring-timer">
        <Ring value={ringVal} color="var(--lime)" track="rgba(255,255,255,.2)" size={260} stroke={20} label={left != null ? `${left} seconds left` : `${b.target} reps`} />
        <div className="num">
          <div>
            {s.phase === "work" && b.unit === "reps"
              ? <><div className="countdown">{b.target}</div><div className="sub" style={{ fontWeight: 600 }}>reps</div></>
              : <><div className="countdown">{left != null && left >= 60 ? fmtClock(left) : left}</div>{left != null && left < 60 && <div className="sub" style={{ fontWeight: 600 }}>seconds</div>}</>}
          </div>
        </div>
      </div>

      <div className="center sub small">
        {s.phase === "work" ? b.cues.slice(0, 2).join(" · ")
          : s.phase === "rest" && nb ? `${nextSame ? `Set ${s.setIdx + 2}` : "Set 1"} · ${unitLabel(nb.unit, nb.target)}`
          : s.phase === "warmup" ? plan.warmup.join(" · ")
          : s.phase === "cooldown" ? plan.cooldown.join(" · ") : ""}
      </div>

      {s.phase === "work" && b.unit === "reps" && (
        <div className="row" style={{ justifyContent: "center" }}><label htmlFor="reps-done" className="sub small">Reps done</label><Stepper id="reps-done" value={reps} max={500} onChange={setReps} /></div>
      )}
      {s.phase === "rest" && (
        <div className="row" style={{ justifyContent: "center" }}>
          <button className="soft" onClick={() => setS(nudgeRest(s, -15))}>−15 s</button>
          <button className="soft" onClick={() => setS(nudgeRest(s, 15))}>+15 s</button>
        </div>
      )}

      <div className="row" style={{ marginTop: "auto", gap: 12 }}>
        <button className="round" style={{ width: 66, height: 66 }} aria-label={paused ? "Resume" : "Pause"} onClick={() => setS(paused ? resume(s, Date.now()) : pause(s, Date.now()))}>
          {paused
            ? <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="currentColor" /></svg>
            : <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1.5" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1.5" fill="currentColor" /></svg>}
        </button>
        {s.phase === "work" && b.unit === "reps" && <button className="go" onClick={() => setS(completeSet(s, reps, Date.now()))}>Done</button>}
        {s.phase === "work" && b.unit === "seconds" && <button className="go" onClick={() => setS(completeSet(s, phaseElapsedSec(s, Date.now()), Date.now()))}>Done early</button>}
        {s.phase === "rest" && <button className="go" onClick={() => setS(advance(s, Date.now()))}>Skip rest</button>}
        {s.phase === "warmup" && <button className="go" onClick={() => setS(advance(s, Date.now()))}>Skip warm-up</button>}
        {s.phase === "cooldown" && <button className="go" onClick={() => setS(advance(s, Date.now()))}>Finish</button>}
      </div>
      <button className="btn ghost small" style={{ color: "inherit", opacity: .8 }} onClick={() => setS(endEarly(s, Date.now()))}>End session</button>
    </div>
  );
}
