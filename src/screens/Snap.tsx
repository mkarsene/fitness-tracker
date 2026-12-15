import { useEffect, useRef, useState } from "react";
import { cap, guessMeal, MEALS, type MealType, MealEditor } from "../components/sheets.tsx";
import { Icons, Sheet, Spark, toast } from "../components/ui.tsx";
import { api } from "../lib/api.ts";
import { XP } from "../lib/gamify.ts";
import { useStore } from "../lib/store.tsx";
import type { Meal, MealScan } from "../lib/types.ts";
import { fmt, nowIso, shrinkImage, uuid } from "../lib/util.ts";

type Photo = { data: string; media_type: "image/jpeg"; preview: string };

/** Grabs a frame from the live camera, resized like shrinkImage (max 1024 px JPEG). */
function grab(video: HTMLVideoElement, max = 1024): Photo {
  const scale = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(video.videoWidth * scale);
  c.height = Math.round(video.videoHeight * scale);
  c.getContext("2d")!.drawImage(video, 0, 0, c.width, c.height);
  const url = c.toDataURL("image/jpeg", 0.8);
  return { data: url.split(",")[1], media_type: "image/jpeg", preview: url };
}

export function Snap() {
  const { snap, daily, today, save, online } = useStore();
  const [meal, setMeal] = useState<MealType>(guessMeal);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [text, setText] = useState("");
  const [typing, setTyping] = useState(false);
  const [manual, setManual] = useState<Partial<Meal> | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MealScan | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [camOk, setCamOk] = useState<boolean | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<HTMLInputElement>(null);

  // Live camera while no photo is taken.
  useEffect(() => {
    if (photo || typing) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera api");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } }, audio: false });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCamOk(true);
      } catch {
        setCamOk(false);
      }
    })();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [photo, typing]);

  const eatenKcal = (snap?.meals ?? []).filter((m) => m.date === today && !m.deleted).reduce((a, m) => a + (m.kcal ?? 0), 0);
  const target = daily?.plan.food.kcal ?? snap?.active?.plan.targets.kcal ?? 2000;

  async function scan(p: Photo | null, t: string) {
    if (!online) {
      setErr("You're offline. Type it instead and it syncs later.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      setResult(await api<MealScan>("/meal/scan", { meal_type: meal, text: t, image: p ? { data: p.data, media_type: p.media_type } : null }, { timeoutMs: 90_000 }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function shoot() {
    const v = videoRef.current;
    if (camOk && v && v.videoWidth) {
      const p = grab(v);
      setPhoto(p);
      void scan(p, "");
    } else captureRef.current?.click();
  }

  async function fromFile(f: File | undefined) {
    if (!f) return;
    try {
      const p = await shrinkImage(f);
      setPhoto(p);
      void scan(p, "");
    } catch {
      setErr("Couldn't read that photo.");
    }
  }

  async function logIt() {
    if (!result) return;
    await save("meals", {
      id: uuid(), date: today, meal_type: meal,
      description: result.title.slice(0, 200), // the items with amounts stay in `advice`
      kcal: result.kcal, protein_g: result.protein_g, advice: result, updated_at: nowIso(), deleted: false,
    });
    toast(`+${XP.meal} XP`);
    location.hash = "#/home";
  }

  const close = () => (location.hash = "#/home");
  const retake = () => {
    setPhoto(null);
    setResult(null);
    setErr(null);
    setText("");
  };

  return (
    <div className="cam">
      {!photo && <video ref={videoRef} playsInline muted autoPlay style={{ display: camOk ? "block" : "none" }} />}
      {photo && <img className="shot" src={photo.preview} alt="Your meal" />}
      {!photo && camOk === false && !typing && (
        <div className="nocam"><div className="stack" style={{ alignItems: "center" }}>{Icons.camera(40)}<span>Tap the button to take a photo of your meal.</span></div></div>
      )}

      <div className="top">
        <button className="round" aria-label={photo ? "Retake" : "Close"} onClick={photo ? retake : close}>{photo ? Icons.back(22) : Icons.close(20)}</button>
        <div className="meals" role="group" aria-label="Meal">
          {MEALS.map((m) => <button key={m} aria-pressed={meal === m} onClick={() => setMeal(m)}>{cap(m)}</button>)}
        </div>
      </div>

      {!photo && !typing && (
        <>
          <div className="frame" aria-hidden="true"><i /><i /><i /><i /></div>
          <div className="hint"><span>Snap your plate. Claude does the rest.</span></div>
          <div className="bottom">
            <button className="gallery" aria-label="Pick from photos" onClick={() => fileRef.current?.click()}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 16l5-5 5 5 3-3 5 5" /></svg>
            </button>
            <button className="shutter" aria-label="Take photo" onClick={shoot}><span /></button>
            <button className="type" onClick={() => setTyping(true)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>Type
            </button>
          </div>
        </>
      )}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void fromFile(e.target.files?.[0])} />
      <input ref={captureRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void fromFile(e.target.files?.[0])} />

      {busy && <div className="scanning" role="status"><div className="stack" style={{ alignItems: "center", gap: 14 }}><span className="spinner" style={{ width: 36, height: 36 }} />Reading your plate…</div></div>}

      {result && !busy && (
        <>
          <div className="food-tags" aria-hidden="true">{result.items.map((i, k) => <span key={k}>{i.food} · {i.amount}</span>)}</div>
          <section className="result-sheet" aria-label="Your meal">
            <div className="row" style={{ alignItems: "baseline" }}>
              <span style={{ font: "800 46px/1 var(--display)" }}>{fmt(result.kcal)}</span><span className="muted" style={{ fontWeight: 700 }}>kcal</span>
              <span className="pill" style={{ marginLeft: "auto" }}>{result.protein_g} g protein</span>
            </div>
            <div className="small muted" style={{ fontWeight: 700 }}>{result.title}</div>
            <div>
              <div className="between tiny muted" style={{ fontWeight: 700 }}><span>Today</span><span>{fmt(eatenKcal + result.kcal)} / {fmt(target)} kcal</span></div>
              <div style={{ height: 12, background: "var(--coral-2)", borderRadius: 99, overflow: "hidden", marginTop: 6, display: "flex" }}>
                <div style={{ width: `${Math.min(100, (eatenKcal / target) * 100)}%`, background: "var(--coral)" }} />
                <div style={{ width: `${Math.max(0, Math.min(100 - (eatenKcal / target) * 100, (result.kcal / target) * 100))}%`, background: "#FFA3A3" }} />
              </div>
            </div>
            <div className="row"><Spark /><span style={{ fontSize: 15, fontWeight: 500 }}>{result.tip}</span></div>
            {!result.confident && <div className="banner">Not 100% sure about this one. Check with Adjust.</div>}
            <button className="btn coral block" style={{ marginTop: "auto" }} onClick={logIt}>Log it <span className="xp">+{XP.meal} XP</span></button>
            <button className="btn ghost" onClick={() => setManual({
              meal_type: meal, description: `${result.title}: ${result.items.map((i) => `${i.amount} ${i.food}`).join(", ")}`,
              kcal: result.kcal, protein_g: result.protein_g, advice: result,
            })}>Adjust</button>
          </section>
        </>
      )}

      {err && !busy && (
        <section className="result-sheet" style={{ top: "auto" }}>
          <div className="banner error" role="alert">{err}</div>
          <div className="row">
            <button className="btn grow" onClick={retake}>Try again</button>
            <button className="btn primary grow" onClick={() => setManual({ meal_type: meal })}>Type it</button>
          </div>
        </section>
      )}

      {typing && !result && !busy && (
        <Sheet title="What did you eat?" onClose={() => setTyping(false)}>
          <label className="field"><span className="sr-only">Describe your meal</span>
            <textarea className="input" rows={3} autoFocus placeholder="e.g. chicken wrap and an apple" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button className="btn violet block" disabled={!text.trim() || !online} onClick={() => void scan(null, text)}>Let Claude count it</button>
          <button className="btn block" onClick={() => setManual({ meal_type: meal, description: text })}>I'll enter the numbers</button>
          {!online && <p className="tiny muted center">Offline: enter the numbers yourself; it syncs later.</p>}
        </Sheet>
      )}

      {manual && <MealEditor initial={manual} onClose={() => setManual(null)} onSaved={() => (location.hash = "#/home")} />}
    </div>
  );
}
