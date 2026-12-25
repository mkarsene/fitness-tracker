import { useState } from "react";
import { StatusBanner, Spinner, TabBar, ToastHost, useHashTab } from "./components/ui.tsx";
import { useStore } from "./lib/store.tsx";
import { Coach } from "./screens/Coach.tsx";
import { Home } from "./screens/Home.tsx";
import { Meals } from "./screens/Meals.tsx";
import { Login } from "./screens/Login.tsx";
import { Onboarding } from "./screens/Onboarding.tsx";
import { PlanReview } from "./screens/PlanReview.tsx";
import { PlanPage } from "./screens/PlanPage.tsx";
import { Settings } from "./screens/Settings.tsx";
import { Snap } from "./screens/Snap.tsx";
import { You } from "./screens/You.tsx";

const DISCLAIMER_KEY = "fit.disclaimer.v1";

export function App() {
  const s = useStore();
  const tab = useHashTab();
  const [editProfile, setEditProfile] = useState(false);
  const [seenDisclaimer, setSeenDisclaimer] = useState(() => {
    try {
      return localStorage.getItem(DISCLAIMER_KEY) === "1";
    } catch {
      return true;
    }
  });

  if (!s.authed) return <Login />;
  if (!s.snap) {
    return (
      <main className="screen no-tabs" style={{ justifyContent: "center", alignItems: "center" }}>
        {s.online ? <Spinner label="Loading…" /> : <p className="muted center">You're offline and this phone has no saved data yet. Connect once to load your plan.</p>}
      </main>
    );
  }
  if (!s.snap.profile || editProfile) return <Onboarding onDone={() => setEditProfile(false)} initial={s.snap.profile?.answers} />;
  if (!s.snap.active) {
    if (s.snap.proposed) return <PlanReview row={s.snap.proposed} first />;
    return <Onboarding initial={s.snap.profile.answers} onDone={() => undefined} />;
  }

  return (
    <div className="app">
      {!seenDisclaimer && (
        <div className="sheet-backdrop">
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Before you start">
            <h2>Before you start</h2>
            <p style={{ color: "var(--text-2)" }}>
              Tips here come from AI: general guidance, not medical advice. Check with a doctor if you have a health condition. Stop if anything hurts.
            </p>
            <button className="btn primary block" onClick={() => {
              try {
                localStorage.setItem(DISCLAIMER_KEY, "1");
              } catch { /* ignore */ }
              setSeenDisclaimer(true);
            }}>I understand</button>
          </div>
        </div>
      )}
      <ToastHost />
      {tab === "snap" ? <Snap /> : (
        <main className="screen">
          <StatusBanner online={s.online} pending={s.pending} syncing={s.syncing} error={s.lastError} />
          {tab === "home" && <Home />}
          {tab === "meals" && <Meals />}
          {tab === "coach" && <Coach />}
          {tab === "you" && <You />}
          {tab === "plan" && <PlanPage />}
          {tab === "settings" && <Settings onEditProfile={() => setEditProfile(true)} />}
        </main>
      )}
      {tab !== "snap" && <TabBar current={tab} />}
    </div>
  );
}
