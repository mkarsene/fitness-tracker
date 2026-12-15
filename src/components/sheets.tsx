import { useMemo, useState } from "react";
import { XP } from "../lib/gamify.ts";
import { useStore } from "../lib/store.tsx";
import type { Meal } from "../lib/types.ts";
import { fmt, nowIso, uuid } from "../lib/util.ts";
import { Sheet, toast } from "./ui.tsx";

export type MealType = Meal["meal_type"];
export const MEALS: MealType[] = ["breakfast", "lunch", "dinner", "snack"];
export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export function guessMeal(): MealType {
  const h = new Date().getHours();
  return h < 10 ? "breakfast" : h < 15 ? "lunch" : h < 17 ? "snack" : h < 21 ? "dinner" : "snack";
}

/** Big, simple weigh-in. */
export function WeightSheet({ onClose }: { onClose: () => void }) {
  const { snap, today, save } = useStore();
  const last = useMemo(() => [...(snap?.weights ?? [])].filter((w) => !w.deleted).sort((a, b) => b.date.localeCompare(a.date))[0], [snap]);
  const [kg, setKg] = useState<number>(last?.kg ?? snap?.profile?.answers.weight_kg ?? 80);
  const valid = kg >= 25 && kg <= 400;
  const step = (d: number) => setKg((v) => Math.round((v + d) * 10) / 10);
  async function saveIt() {
    const existing = snap?.weights.find((w) => w.date === today && !w.deleted);
    const first = !snap?.weights.some((w) => w.date === today && !w.deleted);
    await save("weights", { id: existing?.id ?? uuid(), date: today, kg, updated_at: nowIso(), deleted: false });
    if (first) toast(`+${XP.weighIn} XP`);
    onClose();
  }
  return (
    <Sheet title="Weigh-in" onClose={onClose}>
      <div className="row" style={{ justifyContent: "center", gap: 14 }}>
        <button className="btn" style={{ width: 64, height: 64, fontSize: 26 }} aria-label="Minus 0.1 kg" onClick={() => step(-0.1)}>−</button>
        <label className="sr-only" htmlFor="kg">Weight in kg</label>
        <input id="kg" className="input" inputMode="decimal" style={{ width: 150, textAlign: "center", font: "800 44px var(--display)", border: 0, background: "transparent" }}
          value={kg} onChange={(e) => setKg(Number(e.target.value.replace(",", ".")) || 0)} />
        <button className="btn" style={{ width: 64, height: 64, fontSize: 26 }} aria-label="Plus 0.1 kg" onClick={() => step(0.1)}>+</button>
      </div>
      <p className="center muted small">kg{last ? ` · last ${fmt(last.kg, 1)}` : ""}</p>
      <button className="btn violet block" disabled={!valid} onClick={saveIt}>Save <span className="xp">+{XP.weighIn} XP</span></button>
    </Sheet>
  );
}

/** Today's food list + quick add by typing (the secondary way to log). */
export function FoodSheet({ onClose, startTyping = false }: { onClose: () => void; startTyping?: boolean }) {
  const { snap, today } = useStore();
  const [editing, setEditing] = useState<Partial<Meal> | null>(startTyping ? { meal_type: guessMeal() } : null);
  const eaten = (snap?.meals ?? []).filter((m) => m.date === today && !m.deleted);
  const total = eaten.reduce((a, m) => a + (m.kcal ?? 0), 0);
  const prot = eaten.reduce((a, m) => a + (m.protein_g ?? 0), 0);

  if (editing) return <MealEditor initial={editing} onClose={() => (startTyping ? onClose() : setEditing(null))} />;
  return (
    <Sheet title="Today's food" onClose={onClose}>
      <div className="row"><span className="big">{fmt(total)}</span><span className="muted">kcal · {fmt(prot)} g protein</span></div>
      <div className="card tight">
        {eaten.length === 0 && <p className="muted small">Nothing yet. Snap your next meal.</p>}
        {eaten.map((m) => (
          <button key={m.id} className="list-item" style={{ width: "100%", background: "none", border: 0, borderBottom: "1px solid var(--line)", textAlign: "left", cursor: "pointer", color: "inherit" }} onClick={() => setEditing(m)}>
            <span className="grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><b>{cap(m.meal_type)}</b> <span className="muted">· {m.description}</span></span>
            <span className="muted" style={{ whiteSpace: "nowrap" }}>{m.kcal ?? "?"} kcal</span>
          </button>
        ))}
      </div>
      <div className="row">
        <a className="btn coral grow" href="#/snap" onClick={onClose}>Snap</a>
        <button className="btn grow" onClick={() => setEditing({ meal_type: guessMeal() })}>Type it</button>
      </div>
    </Sheet>
  );
}

export function MealEditor({ initial, onClose, onSaved }: { initial: Partial<Meal>; onClose: () => void; onSaved?: () => void }) {
  const { today, save } = useStore();
  const [m, setM] = useState<Partial<Meal>>(initial);
  const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.round(Number(v.replace(",", ".")) || 0)));
  async function saveIt() {
    await save("meals", {
      id: m.id ?? uuid(), date: m.date ?? today, meal_type: m.meal_type ?? guessMeal(),
      description: (m.description ?? "").trim(), kcal: m.kcal ?? null, protein_g: m.protein_g ?? null,
      advice: m.advice ?? null, updated_at: nowIso(), deleted: false,
    });
    if (!initial.id) toast(`+${XP.meal} XP`);
    onSaved?.();
    onClose();
  }
  return (
    <Sheet title={initial.id ? "Edit meal" : "Type a meal"} onClose={onClose}>
      <div className="grid4">{MEALS.map((t) => <button key={t} className="chip" aria-pressed={m.meal_type === t} onClick={() => setM({ ...m, meal_type: t })}>{cap(t)}</button>)}</div>
      <label className="field">What did you eat?<textarea className="input" rows={2} placeholder="2 eggs, toast, coffee" value={m.description ?? ""} onChange={(e) => setM({ ...m, description: e.target.value })} /></label>
      <div className="grid2">
        <label className="field">kcal<input className="input" inputMode="numeric" value={m.kcal ?? ""} onChange={(e) => setM({ ...m, kcal: num(e.target.value) })} /></label>
        <label className="field">Protein g<input className="input" inputMode="numeric" value={m.protein_g ?? ""} onChange={(e) => setM({ ...m, protein_g: num(e.target.value) })} /></label>
      </div>
      <p className="tiny muted">Don't know the numbers? Leave them empty, or snap a photo instead and Claude fills them in.</p>
      <button className="btn primary block" disabled={!m.description?.trim()} onClick={saveIt}>Save</button>
      {initial.id && <button className="btn danger block" onClick={async () => {
        await save("meals", { ...(initial as Meal), deleted: true, updated_at: nowIso() });
        onClose();
      }}>Delete</button>}
    </Sheet>
  );
}
