import { useState } from "react";
import { Icons, Spinner } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { PlanRow, Snapshot } from "../lib/types.ts";
import { fmt, WEEKDAYS } from "../lib/util.ts";

const SOURCE_LABEL: Record<PlanRow["source"], string> = {
  onboarding: "Your first plan", revision: "Revised plan", checkin: "Weekly check-in", replan: "Re-plan",
};

export function PlanDetails({ row, highlightFrom }: { row: PlanRow; highlightFrom?: PlanRow | null }) {
  const p = row.plan;
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="grid2">
        <div className="card tight"><div className="tiny muted">Daily target</div><div className="big">{fmt(p.targets.kcal)} kcal</div><div className="tiny muted">{p.targets.protein_g} g protein · {p.targets.water_l} L water</div></div>
        <div className="card tight"><div className="tiny muted">Goal</div><div className="big">{fmt(p.goals.target_weight_kg, 1)} kg</div><div className="tiny muted">by {new Date(p.goals.target_date).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</div></div>
      </div>

      <div className="card tight stack" style={{ gap: 8 }}>
        <h3>Training · {p.schedule.training_weekdays.map((d) => WEEKDAYS[d]).join(", ")} · {p.schedule.session_minutes} min</h3>
        {p.ladders.map((l) => {
          const step = row.baseline?.[l.id] ?? l.start_step;
          // Same level index in the current plan vs. this one: flag when the exercise changes.
          const changed = !!highlightFrom && highlightFrom.plan.ladders.find((x) => x.id === l.id)?.steps[step]?.name !== l.steps[step].name;
          return (
            <div key={l.id}>
              <button className="between" style={{ width: "100%", background: "none", border: 0, padding: "6px 0", color: "inherit", cursor: "pointer", textAlign: "left" }} aria-expanded={open === l.id} onClick={() => setOpen(open === l.id ? null : l.id)}>
                <span>{l.name}</span>
                <span className="small" style={{ color: changed ? "var(--accent)" : "var(--muted)", fontWeight: changed ? 600 : 400 }}>{l.steps[step].name}{changed ? " · new" : ""}</span>
              </button>
              {open === l.id && (
                <ol className="small" style={{ margin: "4px 0 8px", paddingLeft: 20, color: "var(--text-2)" }}>
                  {l.steps.map((s, i) => (
                    <li key={i} style={{ fontWeight: i === step ? 700 : 400, color: i === step ? "var(--text)" : undefined, marginBottom: 4 }}>
                      {s.name}: {s.sets} × {s.target}{s.unit === "seconds" ? " s" : ""} <span className="muted">· travel: {s.travel.name}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          );
        })}
        <p className="tiny muted">{p.schedule.structure}</p>
      </div>

      <div className="card tight stack" style={{ gap: 8 }}>
        <h3>Skill goals</h3>
        {p.goals.skills.map((s) => <div key={s.id} className="small"><b>{s.name}</b> <span className="muted">· {s.description}</span></div>)}
      </div>

      <div className="card tight stack" style={{ gap: 10 }}>
        <h3>Meal plan</h3>
        {p.meal_plan.meals.map((m, i) => (
          <div key={i}>
            <div className="small" style={{ fontWeight: 600, textTransform: "capitalize" }}>{m.meal_type} · {m.title} · {fmt(m.approx_kcal)} kcal · {m.approx_protein_g} g protein</div>
            <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18, color: "var(--text-2)" }}>
              {m.items.map((it, j) => <li key={j}>{it.amount} {it.food}{it.alternatives.length ? <span className="muted"> (or {it.alternatives.join("; or ")})</span> : null}</li>)}
            </ul>
          </div>
        ))}
        {p.meal_plan.guidelines.length > 0 && <ul className="tiny muted" style={{ margin: 0, paddingLeft: 18 }}>{p.meal_plan.guidelines.map((g, i) => <li key={i}>{g}</li>)}</ul>}
      </div>

      {p.safety_notes.length > 0 && <div className="banner">{p.safety_notes.join(" ")}</div>}
    </div>
  );
}

export function PlanReview({ row, first, onClose }: { row: PlanRow; first?: boolean; onClose?: () => void }) {
  const { setSnap, snap, online } = useStore();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<null | "accept" | "revise" | "reject">(null);
  const [err, setErr] = useState<string | null>(null);

  async function act(kind: "accept" | "revise" | "reject") {
    setBusy(kind);
    setErr(null);
    try {
      if (kind === "accept") {
        await setSnap(await api<Snapshot>("/plan/accept", { id: row.id }));
        onClose?.();
      } else if (kind === "reject") {
        await api("/plan/reject", { id: row.id });
        await setSnap(await api<Snapshot>("/bootstrap"));
        onClose?.();
      } else {
        await api("/plan/revise", { note }, { timeoutMs: 170_000 });
        setNote("");
        await setSnap(await api<Snapshot>("/bootstrap"));
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const content = (
    <>
      <div>
        <div className="eyebrow">{SOURCE_LABEL[row.source]} · proposed</div>
        <h1 style={{ fontSize: 26, marginTop: 4 }}>{first ? "Your plan" : "Your updated plan"}</h1>
      </div>
      <div className="card outline">
        <div className="row small" style={{ fontWeight: 600, color: "var(--accent)" }}>{Icons.spark(16)} {first ? "Summary" : "What changed and why"}</div>
        <p className="small" style={{ marginTop: 6, color: "var(--text-2)" }}>{first ? row.plan.summary : row.change_summary}</p>
      </div>
      <PlanDetails row={{ ...row, baseline: snap?.progress ? Object.fromEntries(Object.entries(snap.progress).map(([k, v]) => [k, v.step_index])) : null }} highlightFrom={first ? null : snap?.active} />
      <label className="field">Want something different?
        <textarea className="input" rows={2} placeholder="e.g. no fish, train on Sunday instead, less rice" value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {err && <div className="banner error" role="alert">{err}</div>}
      {busy === "revise" && <Spinner label="Your coach is revising your plan…" />}
      <div className="row">
        <button className="btn grow" disabled={!online || !!busy || !note.trim()} onClick={() => act("revise")}>Ask for changes</button>
        <button className="btn primary grow" disabled={!online || !!busy} onClick={() => act("accept")}>{busy === "accept" ? <span className="spinner" /> : "Accept plan"}</button>
      </div>
      {!first && <button className="btn small" disabled={!!busy} onClick={() => act("reject")}>Keep my current plan</button>}
    </>
  );
  return first ? <main className="screen no-tabs">{content}</main> : <div className="stack" style={{ gap: 14 }}>{content}</div>;
}
