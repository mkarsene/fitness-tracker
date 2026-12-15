import { useMemo, useRef, useState } from "react";
import { Icons, Sheet } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { Meal, MealAdvice } from "../lib/types.ts";
import { fmt, nowIso, shrinkImage, uuid } from "../lib/util.ts";

type MealType = Meal["meal_type"];
const TYPES: MealType[] = ["breakfast", "lunch", "dinner", "snack"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function guessMeal(): MealType {
  const h = new Date().getHours();
  return h < 10 ? "breakfast" : h < 15 ? "lunch" : h < 17 ? "snack" : h < 21 ? "dinner" : "snack";
}

export function Food() {
  const { snap, daily, today, save, online } = useStore();
  const [type, setType] = useState<MealType>(guessMeal);
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<{ data: string; media_type: "image/jpeg"; preview: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [advice, setAdvice] = useState<MealAdvice | null>(null);
  const [editing, setEditing] = useState<Partial<Meal> | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const eaten = useMemo(() => (snap?.meals ?? []).filter((m) => m.date === today && !m.deleted), [snap, today]);
  const target = daily?.plan.food ?? (snap?.active ? { kcal: snap.active.plan.targets.kcal, protein_g: snap.active.plan.targets.protein_g } : null);
  const kcalLeft = target ? target.kcal - eaten.reduce((a, m) => a + (m.kcal ?? 0), 0) : null;
  const protLeft = target ? target.protein_g - eaten.reduce((a, m) => a + (m.protein_g ?? 0), 0) : null;

  async function pick(f: File | undefined) {
    if (!f) return;
    setErr(null);
    try {
      setPhoto(await shrinkImage(f));
    } catch {
      setErr("Couldn't read that photo. Try another one.");
    }
  }

  async function ask() {
    setBusy(true);
    setErr(null);
    setAdvice(null);
    try {
      const res = await api<MealAdvice>("/meal/advice", { meal_type: type, text, image: photo ? { data: photo.data, media_type: photo.media_type } : null }, { timeoutMs: 90_000 });
      setAdvice(res);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveMeal(m: Partial<Meal>) {
    await save("meals", {
      id: m.id ?? uuid(), date: m.date ?? today, meal_type: m.meal_type ?? type,
      description: (m.description ?? "").trim() || cap(m.meal_type ?? type),
      kcal: m.kcal ?? null, protein_g: m.protein_g ?? null, advice: m.advice ?? null,
      updated_at: nowIso(), deleted: false,
    });
    setEditing(null);
    setAdvice(null);
    setText("");
    setPhoto(null);
  }

  const fromAdvice = (a: MealAdvice): Partial<Meal> => ({
    meal_type: type,
    description: a.suggestion.items.map((i) => `${i.amount} ${i.food}`).join(", "),
    kcal: a.suggestion.kcal, protein_g: a.suggestion.protein_g, advice: a,
  });

  return (
    <>
      <div>
        {kcalLeft != null && <div className="small muted">{fmt(Math.max(0, kcalLeft))} kcal · {fmt(Math.max(0, protLeft ?? 0))} g protein left today</div>}
        <h1>What should I eat now?</h1>
      </div>

      <div className="grid4" role="group" aria-label="Meal">
        {TYPES.map((t) => <button key={t} className="chip" aria-pressed={type === t} onClick={() => setType(t)}>{cap(t)}</button>)}
      </div>

      <div className="row" style={{ alignItems: "stretch" }}>
        <button className="photo" onClick={() => fileRef.current?.click()} aria-label={photo ? "Change photo" : "Add a photo"}>
          {photo ? <img src={photo.preview} alt="Your food" /> : <span className="stack" style={{ alignItems: "center", gap: 4 }}>{Icons.camera(24)}Add photo</span>}
        </button>
        <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void pick(e.target.files?.[0])} />
        <label className="field grow">
          What do you have?
          <textarea className="input" style={{ flex: 1, minHeight: 72 }} placeholder="e.g. fridge: eggs, bread, apple, cheese" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
      </div>
      {photo && <button className="btn small" onClick={() => setPhoto(null)}>Remove photo</button>}

      <button className="btn primary" disabled={busy || !online || (!text.trim() && !photo)} onClick={ask}>
        {busy ? <><span className="spinner" /> Asking Claude…</> : "Ask Claude"}
      </button>
      {!online && <p className="small muted">You're offline. Asking Claude needs a connection; you can still log meals below.</p>}
      {err && <div className="banner error" role="alert">{err}</div>}

      {advice && (
        <section className="card outline stack" aria-label="Claude's suggestion">
          <div className="tiny muted">{advice.seen}</div>
          <p style={{ fontSize: 15 }}>{advice.answer}</p>
          <div className="stack" style={{ gap: 6 }}>
            {advice.suggestion.items.map((i, k) => (
              <div key={k} className="between small"><span>{i.amount} {i.food}</span><span className="muted">{i.kcal} kcal · {i.protein_g} g</span></div>
            ))}
            <div className="between small" style={{ fontWeight: 600 }}><span>Total</span><span>{advice.suggestion.kcal} kcal · {advice.suggestion.protein_g} g</span></div>
          </div>
          <div className="small" style={{ borderTop: "1px solid var(--line)", paddingTop: 10, color: "var(--text-2)" }}>
            After this: <b style={{ color: "var(--text)" }}>{fmt(advice.remaining_after.kcal)} kcal · {fmt(advice.remaining_after.protein_g)} g protein</b> left. {advice.rest_of_day}
          </div>
          <div className="row">
            <button className="btn primary grow" onClick={() => saveMeal(fromAdvice(advice))}>Save what I ate</button>
            <button className="btn grow" onClick={() => setEditing(fromAdvice(advice))}>Edit first</button>
          </div>
        </section>
      )}

      <div className="between">
        <h2>Today</h2>
        <button className="btn small" onClick={() => setEditing({ meal_type: type })}>+ Log a meal</button>
      </div>
      <div className="card tight">
        {eaten.length === 0 && <p className="small muted">Nothing logged yet today.</p>}
        {eaten.map((m) => (
          <div key={m.id} className="list-item">
            <button style={{ background: "none", border: 0, color: "inherit", textAlign: "left", padding: 0, cursor: "pointer" }} className="grow" onClick={() => setEditing(m)}>
              <b>{cap(m.meal_type)}</b> <span className="muted">· {m.description}</span>
            </button>
            <span className="muted" style={{ whiteSpace: "nowrap" }}>{m.kcal ?? "?"} kcal · {m.protein_g ?? "?"} g</span>
          </div>
        ))}
      </div>

      {snap?.active && (
        <details className="card tight">
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Your meal plan (amounts & swaps)</summary>
          <div className="stack" style={{ marginTop: 10 }}>
            {snap.active.plan.meal_plan.meals.map((m, i) => (
              <div key={i}>
                <div className="small" style={{ fontWeight: 600 }}>{cap(m.meal_type)} · {m.title} · {fmt(m.approx_kcal)} kcal</div>
                <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18, color: "var(--text-2)" }}>
                  {m.items.map((it, j) => <li key={j}>{it.amount} {it.food}{it.alternatives.length ? <span className="muted"> (or {it.alternatives.join("; or ")})</span> : null}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}
      <p className="tiny center" style={{ color: "var(--faint)" }}>General guidance, not medical advice.</p>

      {editing && <MealEditor initial={editing} onSave={saveMeal} onClose={() => setEditing(null)} onDelete={editing.id ? async () => {
        await save("meals", { ...(editing as Meal), deleted: true, updated_at: nowIso() });
        setEditing(null);
      } : undefined} />}
    </>
  );
}

function MealEditor({ initial, onSave, onClose, onDelete }: { initial: Partial<Meal>; onSave: (m: Partial<Meal>) => void; onClose: () => void; onDelete?: () => void }) {
  const [m, setM] = useState<Partial<Meal>>(initial);
  const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.round(Number(v.replace(",", ".")) || 0)));
  return (
    <Sheet title={initial.id ? "Edit meal" : "Log a meal"} onClose={onClose}>
      <div className="grid4">{TYPES.map((t) => <button key={t} className="chip" aria-pressed={m.meal_type === t} onClick={() => setM({ ...m, meal_type: t })}>{cap(t)}</button>)}</div>
      <label className="field">What did you eat?<textarea className="input" rows={3} value={m.description ?? ""} onChange={(e) => setM({ ...m, description: e.target.value })} /></label>
      <div className="grid2">
        <label className="field">kcal (estimate)<input className="input" inputMode="numeric" value={m.kcal ?? ""} onChange={(e) => setM({ ...m, kcal: num(e.target.value) })} /></label>
        <label className="field">Protein (g)<input className="input" inputMode="numeric" value={m.protein_g ?? ""} onChange={(e) => setM({ ...m, protein_g: num(e.target.value) })} /></label>
      </div>
      <button className="btn primary block" disabled={!m.description?.trim()} onClick={() => onSave(m)}>Save</button>
      {onDelete && <button className="btn danger block" onClick={onDelete}>Delete</button>}
    </Sheet>
  );
}
