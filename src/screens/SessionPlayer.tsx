import { useEffect, useMemo, useRef, useState } from "react";
import { estimateSessionSec } from "../../supabase/functions/_shared/logic.ts";
import { burnKcal } from "../../supabase/functions/_shared/routine.ts";
import { Icons, Ring, Stepper, toast } from "../components/ui.tsx";
import { beep, type CuePrefs, keepAwake, loadCuePrefs, saveCuePrefs, say, unlock, vibrate } from "../lib/cues.ts";
import {
  advance, behindBySec, blocksFor, completeSet, effortSec, elapsedSec, endEarly, fmtClock, type Mode, nudgeRest, pause,
  phaseElapsedSec, phaseRemainingSec, resume, type SessionBlock, type SessionState, startSession,
} from "../lib/session.ts";
import { useStore } from "../lib/store.tsx";
import type { DailyPlan } from "../lib/types.ts";
import { fmt, nowIso, uuid } from "../lib/util.ts";
import { currentKg } from "../lib/energy.ts";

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

/** Start screen: one line for the stretches before and after, instead of 16. */
function groupBlocks(blocks: SessionBlock[]): { name: string; label: string }[] {
  const out: { name: string; label: string }[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind !== "stretch") {
      out.push({ name: b.name, label: b.kind === "cardio" ? `${Math.round(b.target / 60)} min` : `${b.sets} × ${unitLabel(b.unit, b.target)}` });
      continue;
    }
    let n = 0, sec = 0;
    for (; blocks[i]?.kind === "stretch"; i++) {
      n++;
      sec += blocks[i].target + 8;
    }
    i--;
    out.push({ name: out.length ? "Long stretch" : "Warm-up stretch", label: `${n} moves · ${Math.round(sec / 60)} min` });
  }
  return out;
}

export function SessionPlayer({ plan, mode, onClose }: { plan: DailyPlan; mode: Mode; onClose: () => void }) {
  const { snap, today, save, progress } = useStore();
  const kg = currentKg(snap);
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
  const fresh = useRef(false); // started now, not restored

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
    if (first && (s.phase !== "warmup" && !fresh.current)) return; // restored session: stay quiet
    const b = s.blocks[s.blockIdx];
    if (s.phase === "work") {
      setReps(b.target);
      beep(prefs, "go");
      vibrate(prefs, 300);
      const sets = s.plannedSets[s.blockIdx];
      const amount = b.kind === "cardio" ? `${Math.round(b.target / 60)} minutes` : b.unit === "seconds" ? `${b.target} seconds` : `${b.target} reps`;
      // Stretches were already announced during the short switch.
      if (b.kind !== "stretch" || s.blockIdx === 0) say(prefs, `${b.name}. ${sets > 1 ? `Set ${s.setIdx + 1} of ${sets}. ` : ""}${amount}.`);
    } else if (s.phase === "rest") {
      beep(prefs, "end");
      vibrate(prefs, [100, 60, 100]);
      const nextSame = s.setIdx + 1 < s.plannedSets[s.blockIdx];
      const nb = nextSame ? b : s.blocks[s.blockIdx + 1];
      say(prefs, `${nb?.kind === "stretch" ? "" : `Rest ${s.phaseLengthSec} seconds. `}Next: ${nb?.name ?? "cool down"}.`);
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
    if (s) unlock(p);
    saveCuePrefs(p);
  };

  function start() {
    unlock(prefs);
    fresh.current = true;
    const t = Date.now();
    setS(startSession({ date: today, mode, allottedMin: plan.duration_min, blocks, warmup: plan.warmup.length > 0, cooldown: plan.cooldown.length > 0, now: t }));
    setNow(t);
  }

  const burned = s ? burnKcal(kg, effortSec(s, s.phase === "done" ? s.phaseStartedAt : now)) : 0;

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
    })).filter((e, i) => e.sets.length > 0 && s.blocks[i].kind !== "stretch");
    await save("workouts", {
      id: uuid(), date: s.date, mode: s.mode, skipped: false, effort,
      duration_min: Math.max(1, Math.round(elapsedSec(s, s.phaseStartedAt) / 60)),
      notes: [notes.trim(), ...s.notes].filter(Boolean).join(" ").slice(0, 2000) || null,
      entries, kcal: burned, updated_at: nowIso(), deleted: false,
    });
    persist(null);
    setSaving(false);
    toast("Workout saved");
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
          {groupBlocks(blocks).map((b, i) => (
            <div key={i} className="between">
              <b>{b.name}</b>
              <span className="pill" style={{ minHeight: 30, display: "inline-flex", alignItems: "center" }}>{b.label}</span>
            </div>
          ))}
          <div className="tiny muted">Rests included · about {Math.round(planned / 60)} min</div>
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
  const used = elapsedSec(s, s.phase === "done" ? s.phaseStartedAt : now);
  const stretchCount = s.blocks.filter((x) => x.kind === "stretch").length;
  const behind = behindBySec(s, now);
  const left = phaseRemainingSec(s, now);
  const nextSame = s.setIdx + 1 < s.plannedSets[s.blockIdx];
  const nb = nextSame ? b : s.blocks[s.blockIdx + 1];
  const paused = !!s.pausedAt;

  // ---------- Summary ----------
  if (s.phase === "done") {
    return (
      <div className="player start">
        <h1 style={{ fontSize: 30 }}>Workout done · {fmtClock(used)}</h1>
        <div className="card">
          <div className="list-item"><span>Burned (estimate)</span><b>{fmt(burned)} kcal</b></div>
          {stretchCount > 0 && <div className="list-item"><span>Stretches</span><span className="muted">{s.blocks.filter((bk, i) => bk.kind === "stretch" && s.logs[i].length).length} of {stretchCount}</span></div>}
          {s.blocks.map((bk, i) => bk.kind === "stretch" ? null : (
            <div key={i} className="list-item">
              <span>{bk.name}</span>
              <span className="muted">{bk.kind === "cardio" && s.logs[i].length ? fmtClock(s.logs[i][0]) + " min" : s.logs[i].length ? s.logs[i].join(" / ") + (bk.unit === "seconds" ? " s" : "") : "not done"}</span>
            </div>
          ))}
        </div>
        {s.notes.length > 0 && <p className="tiny muted">{s.notes.join(" ")}</p>}
        <div style={{ fontWeight: 700 }}>How did it feel?</div>
        <div className="effort" role="group" aria-label="How did it feel">
          {([["Easy", 4], ["Good", 6], ["Hard", 9]] as const).map(([l, v]) => <button key={l} style={{ background: effort === v ? undefined : "var(--surface)", boxShadow: "0 1px 0 #F0E6DA" }} aria-pressed={effort === v} onClick={() => setEffort(v)}>{l}</button>)}
        </div>
        <label className="field">Note (optional)<textarea className="input" rows={2} placeholder="pain, form, anything" value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        <button className="btn primary block" style={{ marginTop: "auto" }} disabled={saving} onClick={finish}>{saving ? <span className="spinner" /> : "Save workout"}</button>
        <button className="btn ghost" onClick={discard}>Discard</button>
      </div>
    );
  }

  // ---------- Running ----------
  const cls = s.phase === "rest" ? "rest" : s.phase === "warmup" ? "warm" : s.phase === "cooldown" ? "cool" : "";
  const total = s.phaseLengthSec ?? 0;
  const ringVal = s.phaseLengthSec ? (left ?? 0) / total : 1;
  const label = s.phase === "warmup" ? "WARM-UP" : s.phase === "cooldown" ? "COOL-DOWN" : s.phase === "rest" ? (nextSame ? "REST" : "NEXT UP") : b.kind === "stretch" ? "STRETCH" : b.kind === "cardio" ? "CARDIO" : `SET ${s.setIdx + 1} OF ${s.plannedSets[s.blockIdx]}`;
  const heading = s.phase === "warmup" ? "Warm up" : s.phase === "cooldown" ? "Cool down" : s.phase === "rest" ? (nb?.name ?? "Cool down") : b.name;

  return (
    <div className={`player ${cls}`} aria-live="polite">
      <div className="row">
        <button className="round" aria-label="Pause and close" onClick={() => {
          persist(pause(s, Date.now()));
          onClose();
        }}>{Icons.close(18)}</button>
        <div className="segs" style={{ gridTemplateColumns: `repeat(${s.blocks.length}, minmax(0, 1fr))`, gap: s.blocks.length > 8 ? 2 : undefined }} aria-label={`Exercise ${s.blockIdx + 1} of ${s.blocks.length}`}>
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
          : s.phase === "rest" && nb ? `${nb.sets > 1 ? `Set ${nextSame ? s.setIdx + 2 : 1} · ` : ""}${nb.kind === "cardio" ? `${Math.round(nb.target / 60)} min` : unitLabel(nb.unit, nb.target)}`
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
