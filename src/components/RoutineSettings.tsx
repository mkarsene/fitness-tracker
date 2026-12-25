import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { AiChoice, Routine } from "../lib/types.ts";
import { shortDate, WEEKDAYS } from "../lib/util.ts";
import { Spinner, toast } from "./ui.tsx";

const ORDER = [1, 2, 3, 4, 5, 6, 0];

export function WeekSettings() {
  const { routine, saveRoutine, online } = useStore();
  const [r, setR] = useState<Routine>(routine);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setR(routine), [routine]);
  const dirty = JSON.stringify(r) !== JSON.stringify(routine);
  const toggle = (d: number) => setR({ ...r, training_weekdays: r.training_weekdays.includes(d) ? r.training_weekdays.filter((x) => x !== d) : [...r.training_weekdays, d].sort() });
  return (
    <section className="card stack" aria-label="Your week">
      <h2>Your week</h2>
      <div className="small muted">Calisthenics days</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 4 }}>
        {ORDER.map((d) => <button key={d} className="chip" style={{ padding: 0 }} disabled={d === r.rest_weekday} aria-pressed={r.training_weekdays.includes(d)} onClick={() => toggle(d)}>{WEEKDAYS[d]}</button>)}
      </div>
      <div className="between">
        <label className="small" htmlFor="restday">Rest day</label>
        <select id="restday" className="input" style={{ width: 120 }} value={r.rest_weekday} onChange={(e) => {
          const d = Number(e.target.value);
          setR({ ...r, rest_weekday: d, training_weekdays: r.training_weekdays.filter((x) => x !== d) });
        }}>{ORDER.map((d) => <option key={d} value={d}>{WEEKDAYS[d]}</option>)}</select>
      </div>
      <p className="tiny muted">All other days are stretching + cardio. Each session is up to {r.session_minutes} minutes.</p>
      {r.training_weekdays.length !== 3 && <div className="banner">{r.training_weekdays.length} calisthenics days chosen. Your goal was 3.</div>}
      {err && <div className="banner error" role="alert">{err}</div>}
      {dirty && <button className="btn violet block" disabled={busy || !online || !r.training_weekdays.length} onClick={async () => {
        setBusy(true);
        setErr(null);
        try {
          await saveRoutine(r);
          toast("Week saved");
        } catch (e) {
          setErr((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}>{busy ? <span className="spinner" /> : "Save week"}</button>}
    </section>
  );
}

export function TripSettings() {
  const { routine, saveRoutine, online, today } = useStore();
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState("");
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (trips: Routine["trips"], msg: string) => {
    setBusy(true);
    setErr(null);
    try {
      await saveRoutine({ ...routine, trips });
      setEnd("");
      setPlace("");
      toast(msg);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const upcoming = routine.trips.filter((t) => t.end >= today);
  return (
    <section className="card stack" aria-label="Trips">
      <h2>Trips</h2>
      <p className="small muted">While you're away: workouts without equipment, no fixed menu, and you snap what you eat. Afterwards, sessions get harder for a while if you went over.</p>
      {upcoming.map((t) => (
        <div key={t.start + t.end} className="between">
          <span><b>{t.place || "Trip"}</b> <span className="muted small">{shortDate(t.start)} – {shortDate(t.end)}</span></span>
          <button className="btn small danger" disabled={busy || !online} onClick={() => void save(routine.trips.filter((x) => x !== t), "Trip removed")}>Remove</button>
        </div>
      ))}
      <div className="grid2">
        <label className="field">First day<input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label className="field">Last day<input className="input" type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      </div>
      <label className="field">Where? (optional)<input className="input" maxLength={60} value={place} onChange={(e) => setPlace(e.target.value)} /></label>
      {err && <div className="banner error" role="alert">{err}</div>}
      <button className="btn violet block" disabled={busy || !online || !start || !end || end < start} onClick={() => void save([...routine.trips, { start, end, place: place.trim() }], "Trip added")}>{busy ? <span className="spinner" /> : "Add trip"}</button>
    </section>
  );
}

interface ProviderInfo { id: AiChoice["provider"]; label: string; key: "app" | "server" | null; key_hint: string | null; default_model: string; models: { id: string; name: string }[]; error: string | null }
interface Options { choice: AiChoice; providers: ProviderInfo[] }
const KEY_PAGE: Record<AiChoice["provider"], string> = {
  claude: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  gemini: "https://aistudio.google.com/apikey",
};

export function AiSettings() {
  const { online } = useStore();
  const [o, setO] = useState<Options | null>(null);
  const [tab, setTab] = useState<AiChoice["provider"]>("claude");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    api<Options>("/ai/options").then((r) => {
      setO(r);
      setTab(r.choice.provider);
    }).catch((e) => setErr((e as Error).message));
  }, [online]);

  const run = async (f: () => Promise<Options>, msg: string) => {
    setBusy(true);
    setErr(null);
    try {
      setO(await f());
      toast(msg);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const choose = (choice: AiChoice) => run(async () => {
    await api("/settings", { ai: choice });
    return { ...o!, choice };
  }, "AI model saved");

  const p = o?.providers.find((x) => x.id === tab);
  const active = o?.choice.provider === tab;
  const model = active ? o?.choice.model ?? p?.default_model ?? "" : p?.default_model ?? "";
  const activeKeyMissing = o && !o.providers.find((x) => x.id === o.choice.provider)?.key;
  return (
    <section className="card stack" aria-label="AI model">
      <h2>AI model</h2>
      <p className="small muted">Plans your sessions, reads your food photos and answers in Coach.</p>
      {!o && !err && (online ? <Spinner label="Loading…" /> : <p className="small muted">Connect to the internet to change this.</p>)}
      {err && <div className="banner error" role="alert">{err}</div>}
      {activeKeyMissing && <div className="banner error">The AI in use has no API key, so your coach can't answer. Add one below.</div>}
      {o && p && (
        <>
          <div className="grid3" role="group" aria-label="AI provider">
            {o.providers.map((x) => (
              <button key={x.id} className="chip" aria-pressed={tab === x.id} onClick={() => {
                setTab(x.id);
                setKey("");
                setErr(null);
              }}>{x.label}{o.choice.provider === x.id ? " ✓" : ""}</button>
            ))}
          </div>
          {p.error && <div className="banner error">{p.error}</div>}
          {p.key && (
            <>
              <label className="field">Model
                <select className="input" value={model} disabled={busy || !online} onChange={(e) => void choose({ provider: tab, model: e.target.value })}>
                  {!p.models.some((m) => m.id === model) && <option value={model}>{model}</option>}
                  {p.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </label>
              {!active && <button className="btn violet block" disabled={busy || !online} onClick={() => void choose({ provider: tab, model: p.default_model })}>Use {p.label}</button>}
              <div className="between small">
                <span className="muted">{p.key === "app" ? `API key saved (ends in ${p.key_hint})` : "Using the key set on the server"}</span>
                {p.key === "app" && <button className="btn small danger" disabled={busy || !online} onClick={() => confirm(`Remove your ${p.label} key?`) && void run(() => api<Options>("/ai/key", { provider: tab, key: null }), "Key removed")}>Remove</button>}
              </div>
            </>
          )}
          <form className="stack" onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await api<Options>("/ai/key", { provider: tab, key: key.trim() });
              setKey("");
              return r;
            }, "Key saved");
          }}>
            <label className="field">{p.key ? "Replace" : "Add"} {p.label} API key
              <input className="input" type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="Paste the key" value={key} onChange={(e) => setKey(e.target.value)} />
            </label>
            <button className="btn block" type="submit" disabled={busy || !online || key.trim().length < 10}>{busy ? <span className="spinner" /> : "Check and save key"}</button>
          </form>
          <p className="tiny muted">Get a key from <a href={KEY_PAGE[tab]} target="_blank" rel="noreferrer">{p.label}</a>. It's billed per use, separately from any subscription. The key is stored encrypted on your server and is never shown again.</p>
        </>
      )}
    </section>
  );
}
