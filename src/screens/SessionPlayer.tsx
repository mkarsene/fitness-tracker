import { useEffect, useMemo, useRef, useState } from "react";
import { estimateSessionSec } from "../../supabase/functions/_shared/logic.ts";
import { Icons, Stepper } from "../components/ui.tsx";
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
  const { today, save, progress } = useStore();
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
      <div className="player">
        <div className="between">
          <h2>Timed session</h2>
          <button className="btn small" aria-label="Close" onClick={onClose}>{Icons.close(18)}</button>
        </div>
        <div className="card tight stack" style={{ gap: 6 }}>
          <div className="between small"><span className="muted">Planned</span><b>{fmtClock(planned)} of {plan.duration_min}:00</b></div>
          {plan.warmup.length > 0 && <div className="small muted">Warm-up 2:30</div>}
          {blocks.map((b, i) => (
            <div key={i} className="between small">
              <span>{b.name}</span>
              <span className="muted">{b.sets} × {unitLabel(b.unit, b.target)} · rest {b.rest_sec} s</span>
            </div>
          ))}
          {plan.cooldown.length > 0 && <div className="small muted">Cool-down 2:00</div>}
        </div>
        <div className="field">Cues
          <div className="grid3">
            <button className="chip" aria-pressed={prefs.beep} onClick={() => setPref("beep")}>Beeps</button>
            <button className="chip" aria-pressed={prefs.vibrate} onClick={() => setPref("vibrate")}>Vibration</button>
            <button className="chip" aria-pressed={prefs.voice} onClick={() => setPref("voice")}>Voice</button>
          </div>
          <span className="tiny muted">Vibration works on Android only. Keep the phone unmuted for sound. The screen stays on during the session.</span>
        </div>
        <p className="tiny muted">If you fall behind, rests get shorter (never under 30 s) and, if needed, a last set is dropped so you finish on time.</p>
        <button className="btn primary block" style={{ marginTop: "auto", minHeight: 56 }} onClick={start}>Start {mode === "travel" ? "no-equipment " : ""}session</button>
      </div>
    );
  }

  // ---------- Running ----------
  const b = s.blocks[s.blockIdx];
  const used = elapsedSec(s, now);
  const behind = behindBySec(s, now);
  const left = phaseRemainingSec(s, now);
  const nextSame = s.setIdx + 1 < s.plannedSets[s.blockIdx];
  const nb = nextSame ? b : s.blocks[s.blockIdx + 1];
  const paused = !!s.pausedAt;

  return (
    <div className="player" aria-live="polite">
      <div className="stack" style={{ gap: 6 }}>
        <div className="between small">
          <span className="muted">{fmtClock(used)} / {fmtClock(s.allottedSec)}</span>
          {s.phase !== "done" && (
            <span style={{ color: behind > 30 ? "var(--warn)" : "var(--muted)" }}>
              {behind > 30 ? `~${fmtClock(behind)} over` : `${fmtClock(Math.max(0, s.allottedSec - used))} left`}
            </span>
          )}
        </div>
        <div className="bar"><div style={{ width: `${Math.min(100, (used / s.allottedSec) * 100)}%`, background: behind > 30 ? "var(--warn)" : undefined }} /></div>
        {s.notes.length > 0 && s.phase !== "done" && <div className="tiny" style={{ color: "var(--warn)" }}>{s.notes.at(-1)}</div>}
      </div>

      {s.phase === "warmup" && (
        <PhaseCard label="Warm-up" big={fmtClock(left ?? 0)}>
          <ul className="small" style={{ margin: 0, paddingLeft: 18, color: "var(--text-2)" }}>{plan.warmup.map((w, i) => <li key={i}>{w}</li>)}</ul>
          <button className="btn block" onClick={() => setS(advance(s, Date.now()))}>Skip warm-up</button>
        </PhaseCard>
      )}

      {s.phase === "work" && b.unit === "seconds" && (
        <PhaseCard label={`${b.name} · set ${s.setIdx + 1} of ${s.plannedSets[s.blockIdx]}`} big={fmtClock(left ?? 0)} sub={`Hold ${b.target} s`} cues={b.cues}>
          <button className="btn block" onClick={() => setS(completeSet(s, phaseElapsedSec(s, Date.now()), Date.now()))}>Stop early ({phaseElapsedSec(s, now)} s)</button>
        </PhaseCard>
      )}

      {s.phase === "work" && b.unit === "reps" && (
        <PhaseCard label={`${b.name} · set ${s.setIdx + 1} of ${s.plannedSets[s.blockIdx]}`} big={`${b.target}`} sub={`reps · ${fmtClock(phaseElapsedSec(s, now))}`} cues={b.cues}>
          <div className="between"><label htmlFor="reps-done">Reps done</label><Stepper id="reps-done" value={reps} max={500} onChange={setReps} /></div>
          <button className="btn primary block" style={{ minHeight: 56 }} onClick={() => setS(completeSet(s, reps, Date.now()))}>Done ✓</button>
        </PhaseCard>
      )}

      {s.phase === "rest" && (
        <PhaseCard label={nextSame ? "Rest" : "Next exercise"} big={fmtClock(left ?? 0)}
          sub={nb ? `Next: ${nb.name} · set ${nextSame ? s.setIdx + 2 : 1} of ${nextSame ? s.plannedSets[s.blockIdx] : s.plannedSets[s.blockIdx + 1]} · ${unitLabel(nb.unit, nb.target)}` : undefined}>
          <div className="row">
            <button className="btn grow" onClick={() => setS(nudgeRest(s, -15))}>−15 s</button>
            <button className="btn grow" onClick={() => setS(nudgeRest(s, 15))}>+15 s</button>
          </div>
          <button className="btn block" onClick={() => setS(advance(s, Date.now()))}>Skip rest</button>
          <p className="tiny muted center">Last set: {s.logs[s.blockIdx].at(-1) ?? "–"} {b.unit === "seconds" ? "s" : "reps"}</p>
        </PhaseCard>
      )}

      {s.phase === "cooldown" && (
        <PhaseCard label="Cool-down" big={fmtClock(left ?? 0)}>
          <ul className="small" style={{ margin: 0, paddingLeft: 18, color: "var(--text-2)" }}>{plan.cooldown.map((w, i) => <li key={i}>{w}</li>)}</ul>
          <button className="btn block" onClick={() => setS(advance(s, Date.now()))}>Finish</button>
        </PhaseCard>
      )}

      {s.phase === "done" && (
        <div className="stack" style={{ gap: 12 }}>
          <h2>Session done · {fmtClock(used)}</h2>
          <div className="card tight">
            {s.blocks.map((bk, i) => (
              <div key={i} className="list-item">
                <span>{bk.name}</span>
                <span className="muted">{s.logs[i].length ? s.logs[i].join(" / ") + (bk.unit === "seconds" ? " s" : "") : "not done"}</span>
              </div>
            ))}
          </div>
          {s.notes.length > 0 && <p className="tiny muted">{s.notes.join(" ")}</p>}
          <div className="between"><label htmlFor="eff">How hard did it feel? (1–10)</label><Stepper id="eff" value={effort} min={1} max={10} onChange={setEffort} /></div>
          <label className="field">Notes (pain, form, anything)<textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <button className="btn primary block" disabled={saving} onClick={finish}>{saving ? <span className="spinner" /> : "Save workout"}</button>
          <button className="btn small" onClick={discard}>Discard</button>
        </div>
      )}

      {s.phase !== "done" && (
        <div className="row" style={{ marginTop: "auto" }}>
          <button className="btn grow" onClick={() => setS(paused ? resume(s, Date.now()) : pause(s, Date.now()))}>{paused ? "Resume" : "Pause"}</button>
          <button className="btn grow" onClick={() => setS(endEarly(s, Date.now()))}>End session</button>
          <button className="btn" aria-label="Pause and close" onClick={() => {
            persist(pause(s, Date.now()));
            onClose();
          }}>{Icons.close(18)}</button>
        </div>
      )}
    </div>
  );
}

function PhaseCard({ label, big, sub, cues, children }: { label: string; big: string; sub?: string; cues?: string[]; children?: React.ReactNode }) {
  return (
    <section className="stack" style={{ gap: 14, alignItems: "stretch" }}>
      <div className="center">
        <div className="eyebrow">{label}</div>
        <div className="countdown" role="timer">{big}</div>
        {sub && <div className="small muted">{sub}</div>}
        {cues && cues.length > 0 && <div className="tiny muted" style={{ marginTop: 6 }}>{cues.join(" · ")}</div>}
      </div>
      {children}
    </section>
  );
}
