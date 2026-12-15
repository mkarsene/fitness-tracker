import { useMemo, useState } from "react";
import { useStore } from "../lib/store.tsx";
import type { BodyWeight, Workout } from "../lib/types.ts";
import { fmt, nowIso, shortDate, uuid } from "../lib/util.ts";

export function Log() {
  const { snap, today, save } = useStore();
  const [kg, setKg] = useState("");
  const [date, setDate] = useState(today);
  const [saved, setSaved] = useState(false);

  const weights = useMemo(() => [...(snap?.weights ?? [])].filter((w) => !w.deleted).sort((a, b) => b.date.localeCompare(a.date)), [snap]);
  const workouts = useMemo(() => [...(snap?.workouts ?? [])].filter((w) => !w.deleted).sort((a, b) => b.date.localeCompare(a.date) || b.updated_at.localeCompare(a.updated_at)), [snap]);
  const value = Number(kg.replace(",", "."));
  const valid = value >= 25 && value <= 400 && date <= today;

  async function addWeight() {
    const existing = weights.find((w) => w.date === date);
    const row: BodyWeight = { id: existing?.id ?? uuid(), date, kg: Math.round(value * 10) / 10, updated_at: nowIso(), deleted: false };
    await save("weights", row);
    setKg("");
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <>
      <h1>Log</h1>

      <section className="card stack" aria-label="Body weight">
        <h2>Body weight</h2>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <label className="field grow">kg<input className="input" inputMode="decimal" placeholder={weights[0] ? String(weights[0].kg) : "e.g. 86.4"} value={kg} onChange={(e) => setKg(e.target.value)} /></label>
          <label className="field" style={{ width: 150 }}>Date<input className="input" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        <button className="btn primary" disabled={!valid} onClick={addWeight}>{saved ? "Saved ✓" : "Save weight"}</button>
        <p className="tiny muted">Weigh yourself in the morning, before breakfast, for a fair trend.</p>
      </section>

      <section className="stack" aria-label="Weight history">
        <h2>Weights</h2>
        <div className="card tight">
          {weights.length === 0 && <p className="small muted">No weights yet.</p>}
          {weights.slice(0, 30).map((w) => (
            <div key={w.id} className="list-item">
              <span>{shortDate(w.date)}</span>
              <span className="row"><b>{fmt(w.kg, 1)} kg</b>
                <button className="btn small" style={{ minHeight: 32 }} aria-label={`Delete weight of ${shortDate(w.date)}`} onClick={() => save("weights", { ...w, deleted: true, updated_at: nowIso() })}>✕</button>
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="stack" aria-label="Workout history">
        <h2>Workouts</h2>
        <div className="card tight">
          {workouts.length === 0 && <p className="small muted">No workouts yet. Start one from Today.</p>}
          {workouts.slice(0, 40).map((w) => <WorkoutRow key={w.id} w={w} onDelete={() => save("workouts", { ...w, deleted: true, updated_at: nowIso() })} />)}
        </div>
      </section>
    </>
  );
}

function WorkoutRow({ w, onDelete }: { w: Workout; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="list-item" style={{ flexDirection: "column", gap: 6 }}>
      <div className="between">
        <button style={{ background: "none", border: 0, color: "inherit", padding: 0, textAlign: "left", cursor: "pointer" }} aria-expanded={open} onClick={() => setOpen(!open)}>
          <b>{shortDate(w.date)}</b>{" "}
          <span className="muted">· {w.skipped ? `Skipped${w.notes ? `: ${w.notes}` : ""}` : `${w.mode === "travel" ? "No equipment" : "Home"} · ${w.entries.length} exercises${w.effort ? ` · effort ${w.effort}/10` : ""}`}</span>
        </button>
        <button className="btn small" style={{ minHeight: 32 }} aria-label={`Delete workout of ${shortDate(w.date)}`} onClick={onDelete}>✕</button>
      </div>
      {open && !w.skipped && (
        <div className="tiny muted">
          {w.entries.map((e, i) => <div key={i}>{e.name}: {e.sets.join(" / ")}{e.unit === "seconds" ? " s" : ""} (target {e.target})</div>)}
          {w.notes && <div>Notes: {w.notes}</div>}
        </div>
      )}
    </div>
  );
}
