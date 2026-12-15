import { type ReactNode, useEffect, useState } from "react";
import { Icons, Spark, Stepper } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { Onboarding as Answers } from "../lib/types.ts";

const DRAFT_KEY = "fit.onboarding.draft";

function guessCountry(): string {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    return region ? new Intl.DisplayNames(["en"], { type: "region" }).of(region) ?? "" : "";
  } catch {
    return "";
  }
}

const DEFAULTS: Answers = {
  name: "", age: 35, sex: "male", height_cm: 178, weight_kg: 90, target_weight_kg: 80,
  injuries: "", health_notes: "", activity: "light",
  country: guessCountry(), diet_avoid: "", diet_likes: "", meals_per_day: 3, meal_times: "",
  training_days: 4, preferred_weekdays: [1, 2, 4, 6], session_minutes: 25,
  equipment: "Doorway pull-up bar and two resistance bands", band_strengths: "",
  fitness: { pushups: 5, pullups: 0, dead_hang_sec: 15, squats: 15, plank_sec: 30 },
  goals_text: "Both: lose weight and get strong", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

const DAYS_BY_COUNT: Record<number, number[]> = { 2: [1, 4], 3: [1, 3, 5], 4: [1, 2, 4, 6], 5: [1, 2, 3, 5, 6], 6: [1, 2, 3, 4, 5, 6] };
const AVOID = ["Pork", "Beef", "Fish", "Dairy", "Gluten", "Eggs", "Nuts"];
const PAINS = ["Knee", "Back", "Shoulder", "Wrist", "Neck"];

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
  const toggleIn = (field: "diet_avoid" | "injuries", item: string) => {
    const list = a[field].split(",").map((x) => x.trim()).filter(Boolean);
    set(field, (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]).join(", "));
  };
  const has = (field: "diet_avoid" | "injuries", item: string) => a[field].split(",").map((x) => x.trim()).includes(item);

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
      <main className="screen no-tabs" style={{ justifyContent: "center", alignItems: "center", gap: 18, textAlign: "center", background: "var(--violet)", color: "#fff", minHeight: "100%" }}>
        <span className="spinner" style={{ width: 48, height: 48 }} />
        <h1>Claude is building<br />your plan</h1>
        <p style={{ opacity: .85 }}>Workouts, food, goals. About a minute.</p>
      </main>
    );
  }

  const tile = (label: string, on: boolean, onClick: () => void, bg: string, icon?: ReactNode) => (
    <button key={label} className="tile" role="radio" aria-checked={on} style={{ background: on ? "var(--lime)" : bg }} onClick={onClick}>
      {icon && <span className="ico" style={{ background: on ? "var(--text)" : "rgba(22,18,31,.08)", color: on ? "var(--lime)" : "var(--text)" }}>{icon}</span>}{label}
    </button>
  );
  const small = (label: string, on: boolean, onClick: () => void) => (
    <button key={label} className="tile" aria-pressed={on} style={{ background: on ? "var(--lime)" : "var(--surface)" }} onClick={onClick}>{label}</button>
  );
  const num = (label: string, id: string, v: number, k: (n: number) => void, unit: string, min: number, max: number, stepBy = 1) => (
    <div className="card tight between"><label htmlFor={id} style={{ fontWeight: 700 }}>{label} <span className="muted">{unit}</span></label><Stepper id={id} value={v} min={min} max={max} step={stepBy} onChange={k} /></div>
  );

  const pages: { q: string; body: ReactNode; auto?: boolean; ok?: boolean }[] = [
    {
      q: "What's your main goal?", auto: true,
      body: <div role="radiogroup" className="stack" style={{ gap: 12 }}>
        {tile("Lose weight", a.goals_text.startsWith("Lose"), () => set("goals_text", "Lose weight"), "var(--coral-2)", <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v16M6 14l6 6 6-6" /></svg>)}
        {tile("Get strong", a.goals_text.startsWith("Get"), () => set("goals_text", "Get strong: first pull-up, more push-ups"), "var(--violet-2)", Icons.today(26))}
        {tile("Both", a.goals_text.startsWith("Both"), () => set("goals_text", "Both: lose weight and get strong"), "#FFE9D6", Icons.check(24))}
      </div>,
    },
    {
      q: "About you",
      body: <div className="stack">
        <label className="field">What should Claude call you?<input className="input" value={a.name ?? ""} placeholder="First name" onChange={(e) => set("name", e.target.value)} /></label>
        <div className="grid3" role="radiogroup" aria-label="Sex">{(["male", "female", "other"] as const).map((s) => small(s[0].toUpperCase() + s.slice(1), a.sex === s, () => set("sex", s)))}</div>
        {num("Age", "age", a.age, (v) => set("age", v), "years", 14, 100)}
      </div>,
    },
    {
      q: "Your body",
      body: <div className="stack">
        {num("Height", "h", a.height_cm, (v) => set("height_cm", v), "cm", 120, 230)}
        {num("Weight now", "w", a.weight_kg, (v) => set("weight_kg", v), "kg", 30, 300)}
        {num("Goal weight", "g", a.target_weight_kg, (v) => set("target_weight_kg", v), "kg", 30, 300)}
      </div>,
      ok: a.height_cm >= 120 && a.weight_kg >= 30 && a.target_weight_kg >= 30,
    },
    {
      q: "Your day is mostly…", auto: true,
      body: <div role="radiogroup" className="stack" style={{ gap: 10 }}>
        {([["sedentary", "Sitting"], ["light", "Some walking"], ["moderate", "On my feet"], ["very_active", "Physical work"]] as const).map(([k, l]) => tile(l, a.activity === k, () => set("activity", k), "var(--surface)"))}
      </div>,
    },
    {
      q: "How much can you do now?",
      body: <div className="stack">
        <p className="muted small">Zero is fine. Claude starts you at the right level.</p>
        {num("Push-ups", "pu", a.fitness.pushups, (v) => setFit("pushups", v), "in a row", 0, 200)}
        {num("Pull-ups", "pl", a.fitness.pullups, (v) => setFit("pullups", v), "", 0, 100)}
        {num("Squats", "sq", a.fitness.squats, (v) => setFit("squats", v), "in a row", 0, 500)}
        {num("Plank", "pk", a.fitness.plank_sec, (v) => setFit("plank_sec", v), "sec", 0, 1200, 5)}
        {num("Dead hang", "dh", a.fitness.dead_hang_sec, (v) => setFit("dead_hang_sec", v), "sec", 0, 600, 5)}
      </div>,
    },
    {
      q: "How often can you train?",
      body: <div className="stack">
        <div className="tile-grid" style={{ gridTemplateColumns: "repeat(5, minmax(0, 1fr))" }}>
          {[2, 3, 4, 5, 6].map((n) => small(`${n}×`, a.training_days === n, () => setA((p) => ({ ...p, training_days: n, preferred_weekdays: DAYS_BY_COUNT[n] }))))}
        </div>
        <p className="muted small center">days a week</p>
        <div className="tile-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          {[20, 25, 30].map((m) => small(`${m} min`, a.session_minutes === m, () => set("session_minutes", m)))}
        </div>
        <p className="muted small center">per session</p>
      </div>,
    },
    {
      q: "Food",
      body: <div className="stack">
        <label className="field">Where do you buy food?<input className="input" value={a.country} placeholder="Country" onChange={(e) => set("country", e.target.value)} /></label>
        <div className="field">I don't eat
          <div className="tile-grid" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>{AVOID.map((x) => small(x, has("diet_avoid", x), () => toggleIn("diet_avoid", x)))}</div>
        </div>
        <div className="field">Meals a day
          <div className="tile-grid" style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}>{[2, 3, 4, 5].map((n) => small(String(n), a.meals_per_day === n, () => set("meals_per_day", n)))}</div>
        </div>
      </div>,
      ok: a.country.trim().length >= 2,
    },
    {
      q: "Anything that hurts?",
      body: <div className="stack">
        <div className="tile-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          {small("Nothing", !a.injuries.trim(), () => set("injuries", ""))}
          {PAINS.map((x) => small(x, has("injuries", x), () => toggleIn("injuries", x)))}
        </div>
        <label className="field">Anything else Claude should know? (optional)<input className="input" placeholder="e.g. high blood pressure" value={a.health_notes} onChange={(e) => set("health_notes", e.target.value)} /></label>
        {err && <div className="banner error" role="alert">{err}</div>}
        {!online && <div className="banner">Connect to the internet to build your plan.</div>}
      </div>,
    },
  ];
  const page = pages[step];
  const last = step === pages.length - 1;
  const next = () => (last ? void finish() : setStep(step + 1));

  return (
    <main className="screen no-tabs" style={{ gap: 20 }}>
      <div className="row">
        <button className="btn small" aria-label="Back" disabled={step === 0} onClick={() => setStep(step - 1)} style={{ width: 46, padding: 0, borderRadius: 99 }}>{Icons.back(20)}</button>
        <div className="grow bar" style={{ height: 12 }} aria-label={`Question ${step + 1} of ${pages.length}`}><div style={{ width: `${((step + 1) / pages.length) * 100}%` }} /></div>
      </div>
      <h1 style={{ fontSize: 36, lineHeight: 1.05 }}>{page.q}</h1>
      <div onClick={page.auto ? () => setTimeout(next, 180) : undefined}>{page.body}</div>
      {step === 0 && <div className="row muted small"><Spark />8 quick taps. Claude builds your whole plan.</div>}
      <button className="btn primary block" style={{ marginTop: "auto" }} disabled={page.ok === false || (last && !online)} onClick={next}>{last ? "Build my plan" : "Next"}</button>
    </main>
  );
}
