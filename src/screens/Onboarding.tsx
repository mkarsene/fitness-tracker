import { type ReactNode, useEffect, useState } from "react";
import { Icons, Spinner, Stepper } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { Onboarding as Answers } from "../lib/types.ts";
import { WEEKDAYS } from "../lib/util.ts";

const DRAFT_KEY = "fit.onboarding.draft";

const DEFAULTS: Answers = {
  name: "",
  age: 35, sex: "male", height_cm: 178, weight_kg: 90, target_weight_kg: 80,
  injuries: "", health_notes: "", activity: "light",
  country: "", diet_avoid: "", diet_likes: "", meals_per_day: 3, meal_times: "08:00, 12:30, 19:00",
  training_days: 4, preferred_weekdays: [1, 2, 4, 6], session_minutes: 25,
  equipment: "Doorway pull-up bar and two resistance bands", band_strengths: "",
  fitness: { pushups: 5, pullups: 0, dead_hang_sec: 10, squats: 15, plank_sec: 30 },
  goals_text: "Lose weight and become fully fit: first pull-up, 20 push-ups.",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

const STEPS = ["About you", "Health", "Food", "Fitness test", "Training", "Goals"];

export function Onboarding({ initial, onDone }: { initial?: Answers; onDone: () => void }) {
  const { sync, online } = useStore();
  const [a, setA] = useState<Answers>(() => {
    try {
      const d = localStorage.getItem(DRAFT_KEY);
      if (d) return { ...DEFAULTS, ...JSON.parse(d) };
    } catch { /* ignore */ }
    return initial ? { ...DEFAULTS, ...initial } : DEFAULTS;
  });
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(a));
    } catch { /* ignore */ }
  }, [a]);

  const set = <K extends keyof Answers>(k: K, v: Answers[K]) => setA((p) => ({ ...p, [k]: v }));
  const setFit = (k: keyof Answers["fitness"], v: number) => setA((p) => ({ ...p, fitness: { ...p.fitness, [k]: v } }));

  const stepValid = [
    a.age >= 14 && a.height_cm >= 120 && a.weight_kg >= 30 && a.target_weight_kg >= 30,
    true,
    a.country.trim().length >= 2,
    true,
    a.training_days >= 1 && a.session_minutes >= 10,
    true,
  ][step];

  async function finish() {
    setBusy(true);
    setErr(null);
    try {
      await api("/onboarding", { answers: { ...a, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } }, { timeoutMs: 170_000 });
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch { /* ignore */ }
      await sync();
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (busy) {
    return (
      <main className="screen no-tabs" style={{ justifyContent: "center", alignItems: "center", gap: 16, textAlign: "center" }}>
        <span style={{ color: "var(--accent)" }}>{Icons.spark(40)}</span>
        <h1 style={{ fontSize: 24 }}>Claude is building your plan</h1>
        <p className="muted small" style={{ maxWidth: 300 }}>Goals, a progressive training plan with no-equipment versions, and meal plans with amounts. This takes up to a minute or two.</p>
        <Spinner />
      </main>
    );
  }

  const num = (label: string, k: "age" | "height_cm" | "weight_kg" | "target_weight_kg", unit: string) => (
    <label className="field">
      {label} ({unit})
      <input className="input" inputMode="decimal" value={a[k] || ""} onChange={(e) => set(k, Number(e.target.value.replace(",", ".")) || 0)} />
    </label>
  );

  const pages: ReactNode[] = [
    <div className="stack" key="0">
      <label className="field">First name (optional)<input className="input" value={a.name ?? ""} onChange={(e) => set("name", e.target.value)} /></label>
      <div className="grid2">{num("Age", "age", "years")}{num("Height", "height_cm", "cm")}</div>
      <div className="grid2">{num("Weight now", "weight_kg", "kg")}{num("Target weight", "target_weight_kg", "kg")}</div>
      <div className="field">Sex (for calorie estimates)
        <div className="grid3">{(["male", "female", "other"] as const).map((s) => <button key={s} type="button" className="chip" aria-pressed={a.sex === s} onClick={() => set("sex", s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}</div>
      </div>
    </div>,
    <div className="stack" key="1">
      <label className="field">Injuries or pain (joints, back, shoulders…)<textarea className="input" placeholder="e.g. old knee injury, left shoulder clicks" value={a.injuries} onChange={(e) => set("injuries", e.target.value)} /></label>
      <label className="field">Other health limits (blood pressure, heart, medication…)<textarea className="input" value={a.health_notes} onChange={(e) => set("health_notes", e.target.value)} /></label>
      <div className="field">Daily activity outside training
        <div className="grid2">{([["sedentary", "Desk, few steps"], ["light", "Some walking"], ["moderate", "On my feet a lot"], ["very_active", "Physical work"]] as const).map(([k, l]) => <button key={k} type="button" className="chip" aria-pressed={a.activity === k} onClick={() => set("activity", k)}>{l}</button>)}</div>
      </div>
    </div>,
    <div className="stack" key="2">
      <label className="field">Country where you buy food<input className="input" placeholder="e.g. Belgium" value={a.country} onChange={(e) => set("country", e.target.value)} /></label>
      <label className="field">Foods you don't eat (allergies, religion, dislikes)<textarea className="input" value={a.diet_avoid} onChange={(e) => set("diet_avoid", e.target.value)} /></label>
      <label className="field">Foods you like<textarea className="input" value={a.diet_likes} onChange={(e) => set("diet_likes", e.target.value)} /></label>
      <div className="between"><label htmlFor="mpd" className="small muted">Meals + snacks per day</label><Stepper id="mpd" value={a.meals_per_day} min={1} max={8} onChange={(v) => set("meals_per_day", v)} /></div>
      <label className="field">Usual meal times<input className="input" value={a.meal_times} onChange={(e) => set("meal_times", e.target.value)} /></label>
    </div>,
    <div className="stack" key="3">
      <p className="small muted">Do each one once, with good form. Zero is fine: Claude starts your plan at the right level.</p>
      {([["pushups", "Push-ups in a row"], ["pullups", "Pull-ups"], ["dead_hang_sec", "Dead hang (seconds)"], ["squats", "Squats in a row"], ["plank_sec", "Plank (seconds)"]] as const).map(([k, l]) => (
        <div key={k} className="card tight between"><label htmlFor={k} style={{ fontWeight: 500 }}>{l}</label><Stepper id={k} value={a.fitness[k]} max={1200} step={k.endsWith("sec") ? 5 : 1} onChange={(v) => setFit(k, v)} /></div>
      ))}
    </div>,
    <div className="stack" key="4">
      <div className="between"><label htmlFor="td" className="small muted">Training days per week</label><Stepper id="td" value={a.training_days} min={1} max={7} onChange={(v) => set("training_days", v)} /></div>
      <div className="field">Preferred days
        <div className="grid4" style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
          {WEEKDAYS.map((d, i) => <button key={d} type="button" className="chip" aria-pressed={a.preferred_weekdays.includes(i)} onClick={() => set("preferred_weekdays", a.preferred_weekdays.includes(i) ? a.preferred_weekdays.filter((x) => x !== i) : [...a.preferred_weekdays, i].sort())}>{d[0]}<span className="sr-only">{d}</span></button>)}
        </div>
      </div>
      <div className="between"><label htmlFor="sm" className="small muted">Max minutes per session</label><Stepper id="sm" value={a.session_minutes} min={10} max={60} step={5} onChange={(v) => set("session_minutes", v)} /></div>
      <label className="field">Equipment<input className="input" value={a.equipment} onChange={(e) => set("equipment", e.target.value)} /></label>
      <label className="field">Band strengths (if you know them)<input className="input" placeholder="e.g. light 5-15 kg, heavy 15-35 kg" value={a.band_strengths} onChange={(e) => set("band_strengths", e.target.value)} /></label>
    </div>,
    <div className="stack" key="5">
      <label className="field">Your goals, in your words<textarea className="input" rows={4} value={a.goals_text} onChange={(e) => set("goals_text", e.target.value)} /></label>
      <p className="small muted">Claude will turn your answers into goals, a training plan and meal plans. You review everything before it starts.</p>
      {err && <div className="banner error" role="alert">{err}</div>}
      {!online && <div className="banner">You're offline. Creating the plan needs a connection.</div>}
    </div>,
  ];

  return (
    <main className="screen no-tabs" style={{ gap: 18 }}>
      <div className="row">
        <button className="btn small" aria-label="Back" disabled={step === 0} onClick={() => setStep(step - 1)} style={{ width: 44, padding: 0 }}>{Icons.back(20)}</button>
        <div className="grow">
          <div className="tiny muted">Step {step + 1} of {STEPS.length} · {STEPS[step]}</div>
          <div className="bar" style={{ height: 6, marginTop: 6 }}><div style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} /></div>
        </div>
      </div>
      <h1 style={{ fontSize: 26 }}>{[initial ? "Update your details" : "Let's set you up", "Health & limits", "How you eat", "How much can you do right now?", "Your training time", "What do you want?"][step]}</h1>
      {pages[step]}
      <div style={{ marginTop: "auto" }}>
        {step < STEPS.length - 1
          ? <button className="btn primary block" disabled={!stepValid} onClick={() => setStep(step + 1)}>Continue</button>
          : <button className="btn primary block" disabled={!online} onClick={finish}>Create my plan</button>}
      </div>
    </main>
  );
}
