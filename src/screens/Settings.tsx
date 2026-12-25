import { useEffect, useState } from "react";
import { Icons, Sheet, Spinner } from "../components/ui.tsx";
import { AiSettings, TripSettings, WeekSettings } from "../components/RoutineSettings.tsx";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";
import type { Reminders, Snapshot } from "../lib/types.ts";
import { isIos, isStandalone, urlBase64ToUint8Array, WEEKDAYS } from "../lib/util.ts";

export function Settings({ onEditProfile }: { onEditProfile: () => void }) {
  const { snap, online, logout, setSnap } = useStore();
  const [r, setR] = useState<Reminders | null>(snap?.reminders ?? null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [pushState, setPushState] = useState<"unsupported" | "needs-install" | "denied" | "off" | "on" | "busy">("off");
  const [msg, setMsg] = useState<string | null>(null);
  const [replanOpen, setReplanOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    void (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        setPushState(isIos() && !isStandalone() ? "needs-install" : "unsupported");
        return;
      }
      if (Notification.permission === "denied") return setPushState("denied");
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      setPushState(sub ? "on" : "off");
    })();
  }, []);

  if (!snap || !r) return null;

  async function saveReminders(next: Reminders) {
    setR(next);
    try {
      await api("/settings", { reminders: next });
      setSavedMsg("Saved");
      setTimeout(() => setSavedMsg(null), 1500);
    } catch (e) {
      setSavedMsg((e as Error).message);
    }
  }

  async function enablePush() {
    setPushState("busy");
    setMsg(null);
    try {
      const key = snap!.push.vapid_public_key;
      if (!key) throw new Error("Push isn't configured on the server yet (VAPID keys missing).");
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setPushState(perm === "denied" ? "denied" : "off");
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
      await api("/push/subscribe", { subscription: sub.toJSON() });
      setPushState("on");
    } catch (e) {
      setMsg((e as Error).message);
      setPushState("off");
    }
  }

  async function disablePush() {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await api("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => undefined);
      await sub.unsubscribe();
    }
    setPushState("off");
  }

  const time = (label: string, value: string | null, onChange: (v: string | null) => void, optional = true) => (
    <div className="between">
      <label className="small">{label}</label>
      <div className="row">
        <input className="input" type="time" style={{ width: 120 }} value={value ?? ""} aria-label={label} onChange={(e) => onChange(e.target.value || (optional ? null : value))} />
      </div>
    </div>
  );

  return (
    <>
      <div className="row">
        <a className="btn small" href="#/you" aria-label="Back" style={{ width: 46, padding: 0 }}>{Icons.back(20)}</a>
        <h1 style={{ fontSize: 28 }}>Settings</h1>
      </div>

      <TripSettings />
      <WeekSettings />
      <AiSettings />

      <section className="card stack" aria-label="Reminders">
        <div className="between"><h2>Reminders</h2>{savedMsg && <span className="tiny muted">{savedMsg}</span>}</div>

        {pushState === "needs-install" && (
          <div className="banner">On iPhone, reminders only work after you add this app to your Home Screen (iOS 16.4 or later): tap Share → <b>Add to Home Screen</b>, then open it from there and come back here.</div>
        )}
        {pushState === "unsupported" && <div className="banner">This browser doesn't support push notifications.</div>}
        {pushState === "denied" && <div className="banner">Notifications are blocked for this app. Allow them in your phone's settings, then reload.</div>}
        {(pushState === "off" || pushState === "busy") && <button className="btn primary" disabled={pushState === "busy" || !online} onClick={enablePush}>{pushState === "busy" ? <span className="spinner" /> : "Turn on notifications on this phone"}</button>}
        {pushState === "on" && (
          <div className="row">
            <button className="btn small grow" onClick={() => api("/push/test", {}).then(() => setMsg("Test sent. It should arrive in a few seconds.")).catch((e) => setMsg((e as Error).message))}>Send test</button>
            <button className="btn small grow" onClick={disablePush}>Turn off on this phone</button>
          </div>
        )}
        {msg && <p className="small muted" role="status">{msg}</p>}

        <div className="between">
          <label className="small" htmlFor="rem-on">Reminders enabled</label>
          <input id="rem-on" type="checkbox" style={{ width: 24, height: 24 }} checked={r.enabled} onChange={(e) => saveReminders({ ...r, enabled: e.target.checked })} />
        </div>
        {time("Workout", r.workout, (v) => saveReminders({ ...r, workout: v }))}
        {r.meals.map((m, i) => time(`Meal ${i + 1}`, m, (v) => saveReminders({ ...r, meals: v ? r.meals.map((x, j) => (j === i ? v : x)) : r.meals.filter((_, j) => j !== i) })))}
        {r.meals.length < 6 && <button className="btn small" onClick={() => saveReminders({ ...r, meals: [...r.meals, "12:00"] })}>+ Add meal reminder</button>}
        <div className="between">
          <label className="small" htmlFor="wday">Weigh-in</label>
          <div className="row">
            <select id="wday" className="input" style={{ width: 90 }} value={r.weigh_in?.weekday ?? 1} onChange={(e) => saveReminders({ ...r, weigh_in: { weekday: Number(e.target.value), time: r.weigh_in?.time ?? "07:00" } })}>
              {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
            <input className="input" type="time" style={{ width: 120 }} aria-label="Weigh-in time" value={r.weigh_in?.time ?? ""} onChange={(e) => saveReminders({ ...r, weigh_in: e.target.value ? { weekday: r.weigh_in?.weekday ?? 1, time: e.target.value } : null })} />
          </div>
        </div>
      </section>

      <section className="card stack" aria-label="Coach">
        <h2>Coach</h2>
        {time("Daily review time", r.review_time, (v) => v && saveReminders({ ...r, review_time: v }), false)}
        <div className="between">
          <label className="small" htmlFor="ci">Weekly check-in</label>
          <select id="ci" className="input" style={{ width: 120 }} value={r.checkin_weekday} onChange={(e) => saveReminders({ ...r, checkin_weekday: Number(e.target.value) })}>
            {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </div>
        <button className="btn" disabled={!online} onClick={() => setReplanOpen(true)}>Re-plan now</button>
        <button className="btn" disabled={!online} onClick={onEditProfile}>Update my details (weight, injuries, food…)</button>
        <div className="between small">
          <span className="muted">Time zone: {snap.profile?.timezone}</span>
          {snap.profile && snap.profile.timezone !== deviceTz && (
            <button className="btn small" onClick={async () => {
              await api("/settings", { timezone: deviceTz });
              await setSnap(await api<Snapshot>("/bootstrap"));
            }}>Use {deviceTz}</button>
          )}
        </div>
      </section>

      <section className="card stack" aria-label="Account">
        <h2>Account</h2>
        <button className="btn" disabled={!online} onClick={() => setPinOpen(true)}>Change PIN</button>
        <button className="btn" onClick={() => logout(false)}>Log out</button>
        <button className="btn danger" disabled={!online} onClick={() => confirm("Log out on every device?") && logout(true)}>Log out everywhere</button>
      </section>

      <p className="tiny muted center">General guidance generated by AI, not medical advice. Stop any exercise that causes pain.</p>

      {replanOpen && <ReplanSheet onClose={() => setReplanOpen(false)} />}
      {pinOpen && <PinSheet onClose={() => setPinOpen(false)} />}
    </>
  );
}

function ReplanSheet({ onClose }: { onClose: () => void }) {
  const { setSnap } = useStore();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Sheet title="Re-plan now" onClose={onClose}>
      <p className="small muted">Your coach looks at your progress and proposes an updated plan. You review it before anything changes.</p>
      <label className="field">Anything to change? (optional)<textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. sessions feel too easy, I'm travelling for 2 weeks" /></label>
      {err && <div className="banner error">{err}</div>}
      {busy ? <Spinner label="Your coach is working on it… (up to a minute or two)" /> : (
        <button className="btn primary block" onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await api("/plan/replan", { note: note || undefined }, { timeoutMs: 170_000 });
            await setSnap(await api<Snapshot>("/bootstrap"));
            onClose();
            location.hash = "#/today";
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}>Propose an updated plan</button>
      )}
    </Sheet>
  );
}

function PinSheet({ onClose }: { onClose: () => void }) {
  const [oldPin, setOld] = useState("");
  const [newPin, setNew] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const ok = /^\d{6}$/.test(oldPin) && /^\d{6}$/.test(newPin);
  return (
    <Sheet title="Change PIN" onClose={onClose}>
      <label className="field">Current PIN<input className="input" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} value={oldPin} onChange={(e) => setOld(e.target.value.replace(/\D/g, ""))} /></label>
      <label className="field">New 6-digit PIN<input className="input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={newPin} onChange={(e) => setNew(e.target.value.replace(/\D/g, ""))} /></label>
      {msg && <p className="small" role="status">{msg}</p>}
      <button className="btn primary block" disabled={!ok} onClick={async () => {
        try {
          await api("/auth/change-pin", { old_pin: oldPin, new_pin: newPin });
          setMsg("PIN changed.");
          setTimeout(onClose, 800);
        } catch (e) {
          setMsg((e as Error).message);
        }
      }}>Save new PIN</button>
    </Sheet>
  );
}
