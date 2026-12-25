import { useState } from "react";
import { Sheet, Stepper } from "./ui.tsx";
import { useStore } from "../lib/store.tsx";
import type { DailyBlock, Workout, WorkoutEntry } from "../lib/types.ts";
import { nowIso, uuid } from "../lib/util.ts";

type Mode = "home" | "travel";
function variant(b: DailyBlock, mode: Mode) {
  return mode === "home" ? b : { ...b, ...b.travel };
}

export function SkipSheet({ onSkip, onClose }: { onSkip: (r: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet title="Skip today?" onClose={onClose}>
      <p className="small muted">That's OK. Telling your coach why helps it plan tomorrow.</p>
      <div className="grid2">
        {["No time", "Tired / sore", "Sick", "Pain or injury"].map((r) => <button key={r} className="chip" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}
      </div>
      <input className="input" placeholder="Other reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button className="btn primary block" onClick={() => onSkip(reason)}>Skip today</button>
    </Sheet>
  );
}

export function Logger({ blocks: all, mode, existing, onClose }: { blocks: DailyBlock[]; mode: Mode; existing: Workout | null; onClose: () => void }) {
  const { save, today, progress } = useStore();
  const blocks = all.filter((b) => b.kind !== "stretch");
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
  const [minutes, setMinutes] = useState(existing?.duration_min ?? 60);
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
