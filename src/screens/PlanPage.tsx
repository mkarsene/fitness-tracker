import { useState } from "react";
import { Icons, Sheet, Spinner } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { Snapshot } from "../lib/types.ts";
import { fmt } from "../lib/util.ts";
import { PlanDetails } from "./PlanReview.tsx";

export function PlanPage() {
  const { snap, online, setSnap } = useStore();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!snap?.active) return null;
  const p = snap.active.plan;
  const baseline = snap.progress ? Object.fromEntries(Object.entries(snap.progress).map(([k, v]) => [k, v.step_index])) : null;

  return (
    <>
      <div className="row">
        <a className="btn small" href="#/you" aria-label="Back" style={{ width: 46, padding: 0 }}>{Icons.back(20)}</a>
        <h1 style={{ fontSize: 28 }}>Your plan</h1>
      </div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        <span className="pill">{fmt(p.targets.kcal)} kcal</span>
        <span className="pill lime">{p.targets.protein_g} g protein</span>
        <span className="pill sun">{p.schedule.training_weekdays.length}× / week · {p.schedule.session_minutes} min</span>
      </div>
      <PlanDetails row={{ ...snap.active, baseline }} />
      <button className="btn violet block" disabled={!online} onClick={() => setOpen(true)}>Ask for a new plan</button>
      {open && (
        <Sheet title="Re-plan" onClose={() => setOpen(false)}>
          <label className="field">Anything to change? (optional)
            <textarea className="input" rows={2} placeholder="too easy · travelling 2 weeks · no fish" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {err && <div className="banner error">{err}</div>}
          {busy ? <Spinner label="Your coach is on it…" /> : (
            <button className="btn violet block" onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await api("/plan/replan", { note: note || undefined }, { timeoutMs: 170_000 });
                await setSnap(await api<Snapshot>("/bootstrap"));
                setOpen(false);
                location.hash = "#/home";
              } catch (e) {
                setErr((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}>Propose a new plan</button>
          )}
        </Sheet>
      )}
    </>
  );
}
