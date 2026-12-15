import { useMemo, useState } from "react";
import { Icons, Sheet, Spinner, Stepper } from "../components/ui.tsx";
import { useStore } from "../lib/store.tsx";
import type { DailyBlock, Workout, WorkoutEntry } from "../lib/types.ts";
import { fmt, nowIso, prettyDate, uuid } from "../lib/util.ts";
import { PlanReview } from "./PlanReview.tsx";
import { loadSavedSession, SessionPlayer } from "./SessionPlayer.tsx";

type Mode = "home" | "travel";
const TAG: Record<string, string> = { pull: "PULL", push: "PUSH", legs: "LEGS", core: "CORE" };

function variant(b: DailyBlock, mode: Mode) {
  return mode === "home" ? b : { ...b, ...b.travel };
}

export function Today() {
  const { snap, daily, progress, today, save, online, runReview } = useStore();
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem("fit.mode") as Mode) || "home");
  const [logging, setLogging] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [skipOpen, setSkipOpen] = useState(false);
  const [playing, setPlaying] = useState(false);

  const todays = useMemo(() => snap?.workouts.filter((w) => w.date === today && !w.deleted) ?? [], [snap, today]);
  const existing = todays.find((w) => !w.skipped && w.mode === mode) ?? null;
  const skipped = todays.find((w) => w.skipped);
  const eaten = useMemo(() => (snap?.meals ?? []).filter((m) => m.date === today && !m.deleted), [snap, today]);

  if (!snap?.active || !daily) return <Spinner label="Loading today's plan…" />;
  const plan = daily.plan;
  const kcalLeft = plan.food.kcal - eaten.reduce((a, m) => a + (m.kcal ?? 0), 0);
  const protLeft = plan.food.protein_g - eaten.reduce((a, m) => a + (m.protein_g ?? 0), 0);
  const ladders = snap.active.plan.ladders;
  const doneCount = (b: DailyBlock) => existing?.entries.find((e) => e.ladder_id === b.ladder_id && e.name === variant(b, mode).name)?.sets.filter((r) => r >= variant(b, mode).target).length ?? 0;
  const blocksDone = plan.blocks.filter((b) => doneCount(b) >= variant(b, mode).sets).length;

  const pickMode = (m: Mode) => {
    setMode(m);
    try {
      localStorage.setItem("fit.mode", m);
    } catch { /* ignore */ }
  };

  async function skip(reason: string) {
    const w: Workout = { id: uuid(), date: today, mode, skipped: true, effort: null, duration_min: 0, notes: reason || null, entries: [], updated_at: nowIso(), deleted: false };
    await save("workouts", w);
    setSkipOpen(false);
  }

  return (
    <>
      <div className="between">
        <div>
          <div className="small muted">{prettyDate(today)}</div>
          <h1>Today</h1>
        </div>
        <div className="seg" role="group" aria-label="Equipment">
          <button aria-pressed={mode === "home"} onClick={() => pickMode("home")}>Home</button>
          <button aria-pressed={mode === "travel"} onClick={() => pickMode("travel")}>No equipment</button>
        </div>
      </div>

      {snap.proposed && (
        <button className="banner row" style={{ border: 0, textAlign: "left", cursor: "pointer" }} onClick={() => setReviewing(true)}>
          {Icons.spark(16)} <span className="grow">Claude proposed an updated plan. Tap to review.</span>
        </button>
      )}

      <div className="card outline row" style={{ alignItems: "flex-start", gap: 12 }}>
        <span style={{ color: "var(--accent)", marginTop: 2 }}>{Icons.spark(20)}</span>
        <div className="grow">
          <div className="eyebrow">Why today looks like this</div>
          <p style={{ marginTop: 4, fontSize: 14, color: "#DCE3DE" }}>{plan.note}</p>
          <div className="between" style={{ marginTop: 6 }}>
            <span className="tiny muted">{daily.generated_by === "claude" ? "From Claude's daily review" : daily.generated_by === "offline" ? "Standard plan (no review yet)" : "Standard plan (Claude unavailable)"}</span>
            {online && (
              <button className="btn small" style={{ minHeight: 32, fontSize: 12 }} disabled={refreshing} onClick={async () => {
                setRefreshing(true);
                await runReview(true).catch(() => undefined);
                setRefreshing(false);
              }}>{refreshing ? <span className="spinner" /> : "Re-plan today"}</button>
            )}
          </div>
          {plan.suggest_replan && <p className="tiny" style={{ marginTop: 6, color: "var(--warn)" }}>Claude suggests updating your plan: Settings → Re-plan now.</p>}
        </div>
      </div>

      {skipped && !existing ? (
        <div className="card tight small">Marked as skipped{skipped.notes ? `: ${skipped.notes}` : ""}. Tomorrow's plan will adapt.</div>
      ) : null}

      <div className="between">
        <h2>{plan.session_type === "training" ? "Session" : plan.session_type === "recovery" ? "Recovery" : "Rest"} · {plan.duration_min} min</h2>
        {plan.blocks.length > 0 && <span className="small muted">{blocksDone} of {plan.blocks.length} done</span>}
      </div>

      {plan.warmup.length > 0 && <p className="small muted">Warm-up: {plan.warmup.join(" · ")}</p>}

      <div className="stack" style={{ gap: 8 }}>
        {plan.blocks.map((b, i) => {
          const v = variant(b, mode);
          const lp = b.ladder_id ? progress?.[b.ladder_id] : null;
          const ladder = ladders.find((l) => l.id === b.ladder_id);
          const done = doneCount(b) >= v.sets;
          return (
            <button key={i} className={`ex${done ? " done" : ""}`} onClick={() => setLogging(true)}>
              <span className="tag">{done ? Icons.check(20) : TAG[ladder?.category ?? ""] ?? "EX"}</span>
              <span className="grow">
                <span style={{ display: "block", fontWeight: 600 }}>{v.name}</span>
                <span className="small muted" style={{ display: "block", marginTop: 2 }}>
                  {v.sets} × {v.target}{v.unit === "seconds" ? " s" : " reps"}{lp && ladder ? ` · level ${lp.step_index + 1} of ${ladder.steps.length}` : ""}
                </span>
              </span>
              {lp && mode === "home" && !lp.maxed && <span className="tiny" style={{ color: lp.streak ? "var(--accent)" : "var(--muted)", fontWeight: 600 }}>{lp.streak}/{lp.needed} ▲</span>}
            </button>
          );
        })}
        {plan.blocks.length === 0 && <div className="card tight small" style={{ color: "var(--text-2)" }}>{plan.cooldown.map((c, i) => <div key={i}>• {c}</div>)}</div>}
      </div>

      {plan.blocks.length > 0 && plan.cooldown.length > 0 && <p className="small muted">Cool-down: {plan.cooldown.join(" · ")}</p>}

      <div className="row">
        {plan.blocks.length > 0
          ? <button className="btn primary grow" onClick={() => setPlaying(true)}>{loadSavedSession(today) ? "Resume session" : existing ? "Start another session" : "Start timed session"}</button>
          : <button className="btn primary grow" disabled={!!existing} onClick={() => save("workouts", { id: uuid(), date: today, mode, skipped: false, effort: 3, duration_min: plan.duration_min, notes: "Recovery done", entries: [], updated_at: nowIso(), deleted: false })}>{existing ? "Done ✓" : "Mark recovery done"}</button>}
        {!existing && !skipped && <button className="btn" onClick={() => setSkipOpen(true)}>Skip</button>}
      </div>
      {plan.blocks.length > 0 && (
        <button className="btn small" onClick={() => setLogging(true)}>{existing ? "Edit logged sets" : "Log sets without the timer"}</button>
      )}
      {mode === "home" && plan.blocks.length > 0 && <p className="tiny muted">Level up: hit every set at the level's target {ladders[0]?.steps[0]?.advance_after_sessions ?? 2} sessions in a row. No-equipment sessions don't count toward levels.</p>}

      <a href="#/food" className="card tight" style={{ textDecoration: "none", color: "inherit" }}>
        <div className="between small"><span className="muted">Food left today</span><span><b>{fmt(Math.max(0, kcalLeft))}</b> kcal · <b>{fmt(Math.max(0, protLeft))} g</b> protein</span></div>
        <div className="bar" style={{ marginTop: 8 }}><div style={{ width: `${Math.min(100, (1 - kcalLeft / plan.food.kcal) * 100)}%` }} /></div>
        <p className="tiny muted" style={{ marginTop: 8 }}>{plan.food.focus}</p>
      </a>

      {playing && <SessionPlayer plan={plan} mode={mode} onClose={() => setPlaying(false)} />}
      {logging && <Logger blocks={plan.blocks} mode={mode} existing={existing} onClose={() => setLogging(false)} />}
      {reviewing && snap.proposed && <Sheet title="Review plan" onClose={() => setReviewing(false)}><PlanReview row={snap.proposed} onClose={() => setReviewing(false)} /></Sheet>}
      {skipOpen && <SkipSheet onSkip={skip} onClose={() => setSkipOpen(false)} />}
    </>
  );
}

function SkipSheet({ onSkip, onClose }: { onSkip: (r: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet title="Skip today?" onClose={onClose}>
      <p className="small muted">That's OK. Telling Claude why helps it plan tomorrow.</p>
      <div className="grid2">
        {["No time", "Tired / sore", "Sick", "Pain or injury"].map((r) => <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}
      </div>
      <input className="input" placeholder="Other reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className="btn primary block" onClick={() => onSkip(reason)}>Skip today</button>
    </Sheet>
  );
}

function Logger({ blocks, mode, existing, onClose }: { blocks: DailyBlock[]; mode: Mode; existing: Workout | null; onClose: () => void }) {
  const { save, today, progress } = useStore();
  const [entries, setEntries] = useState<WorkoutEntry[]>(() => blocks.map((b) => {
    const v = variant(b, mode);
    const prev = existing?.entries.find((e) => e.ladder_id === b.ladder_id && e.name === v.name);
    return {
      ladder_id: b.ladder_id,
      name: v.name,
      step_index: b.ladder_id ? progress?.[b.ladder_id]?.step_index ?? null : null,
      unit: v.unit,
      target: v.target,
      sets: prev?.sets ?? Array.from({ length: v.sets }, () => v.target),
    };
  }));
  const [effort, setEffort] = useState(existing?.effort ?? 6);
  const [minutes, setMinutes] = useState(existing?.duration_min ?? 20);
  const [notes, setNotes] = useState(existing?.notes ?? "");

  const setSet = (i: number, j: number, v: number) => setEntries((es) => es.map((e, k) => (k === i ? { ...e, sets: e.sets.map((s, m) => (m === j ? v : s)) } : e)));
  const addSet = (i: number) => setEntries((es) => es.map((e, k) => (k === i ? { ...e, sets: [...e.sets, e.target] } : e)));
  const removeSet = (i: number) => setEntries((es) => es.map((e, k) => (k === i && e.sets.length > 1 ? { ...e, sets: e.sets.slice(0, -1) } : e)));

  async function done() {
    await save("workouts", {
      id: existing?.id ?? uuid(), date: today, mode, skipped: false, effort, duration_min: minutes,
      notes: notes.trim() || null, entries, updated_at: nowIso(), deleted: false,
    });
    onClose();
  }

  return (
    <Sheet title={mode === "home" ? "Log workout" : "Log workout · no equipment"} onClose={onClose}>
      <p className="small muted">Enter what you actually did in each set. Pre-filled with today's target.</p>
      {entries.map((e, i) => {
        const b = blocks[i];
        const cues = variant(b, mode).cues;
        return (
          <div key={i} className="card tight stack" style={{ gap: 8 }}>
            <div className="between">
              <h3>{e.name}</h3>
              <span className="tiny muted">target {e.target}{e.unit === "seconds" ? " s" : ""}</span>
            </div>
            {cues.length > 0 && <p className="tiny muted">{cues.join(" · ")}</p>}
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              {e.sets.map((s, j) => (
                <label key={j} className="field" style={{ width: 64 }}>
                  <span className="tiny">Set {j + 1}</span>
                  <input className="input" style={{ textAlign: "center", padding: 6, borderColor: s >= e.target ? "var(--accent)" : undefined }} inputMode="numeric" value={s}
                    onChange={(ev) => setSet(i, j, Math.min(10000, Number(ev.target.value.replace(/\D/g, "")) || 0))} />
                </label>
              ))}
              <div className="row" style={{ gap: 4, alignSelf: "flex-end" }}>
                <button className="btn small" aria-label={`Remove a set from ${e.name}`} onClick={() => removeSet(i)}>−</button>
                <button className="btn small" aria-label={`Add a set to ${e.name}`} onClick={() => addSet(i)}>+</button>
              </div>
            </div>
          </div>
        );
      })}
      <div className="between"><label htmlFor="effort">How hard did it feel? (1 easy – 10 max)</label><Stepper id="effort" value={effort} min={1} max={10} onChange={setEffort} /></div>
      <div className="between"><label htmlFor="mins">Minutes</label><Stepper id="mins" value={minutes} min={0} max={180} step={5} onChange={setMinutes} /></div>
      <label className="field">Notes (pain, form, anything)<textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      <button className="btn primary block" onClick={done}>Save workout</button>
    </Sheet>
  );
}
