import { useEffect, useState } from "react";
import { Icons, Spinner } from "../components/ui.tsx";
import { api, ApiError } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";

export function Login() {
  const { login, online } = useStore();
  const [setupNeeded, setSetupNeeded] = useState<boolean | null>(null);
  const [codeRequired, setCodeRequired] = useState(false);
  const [setupCode, setSetupCode] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null); // first PIN entry during setup
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    api<{ setup_needed: boolean; setup_code_required: boolean }>("/auth/status").then((r) => {
      setSetupNeeded(r.setup_needed);
      setCodeRequired(r.setup_code_required);
    }).catch((e) => setMsg((e as Error).message));
  }, []);

  async function submit(full: string) {
    if (setupNeeded) {
      if (confirm === null) {
        setConfirm(full);
        setPin("");
        setMsg(null);
        return;
      }
      if (confirm !== full) {
        setConfirm(null);
        setPin("");
        setMsg("The two PINs didn't match. Start again.");
        return;
      }
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = setupNeeded
        ? await api<{ token: string }>("/auth/setup", { setup_code: setupCode.trim(), pin: full })
        : await api<{ token: string }>("/auth/login", { pin: full });
      await login(r.token);
    } catch (e) {
      const err = e as ApiError;
      if (err.data?.attempts_left !== undefined) {
        const left = Number(err.data.attempts_left);
        setMsg(`Wrong ${setupNeeded ? "setup code" : "PIN"}. ${left} ${left === 1 ? "try" : "tries"} left before a lock.`);
      } else setMsg(err.message);
      setPin("");
      if (setupNeeded) setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  function press(d: string) {
    if (busy || pin.length >= 6) return;
    const next = pin + d;
    setPin(next);
    if (next.length === 6) void submit(next);
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
    };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  });

  const title = setupNeeded ? (confirm === null ? "Choose a 6-digit PIN" : "Enter the PIN again") : "Enter your PIN";

  return (
    <main className="screen no-tabs" style={{ alignItems: "center", paddingTop: "calc(56px + env(safe-area-inset-top))", gap: 22 }}>
      <div style={{ width: 64, height: 64, borderRadius: 18, background: "var(--accent)", display: "grid", placeItems: "center", color: "var(--accent-ink)" }}>{Icons.today(34)}</div>
      <div className="center">
        <h1 style={{ fontSize: 26 }}>{setupNeeded === null ? "Fit" : title}</h1>
        <p className="small muted" style={{ marginTop: 6 }}>{setupNeeded ? "First-time setup" : "6 digits"}</p>
      </div>

      {setupNeeded && codeRequired && confirm === null && (
        <label className="field" style={{ width: "100%", maxWidth: 300 }}>
          Setup code (from your Supabase secrets)
          <input className="input" autoComplete="off" autoCapitalize="off" spellCheck={false} value={setupCode} onChange={(e) => setSetupCode(e.target.value)} />
        </label>
      )}

      <div className="pin-dots" aria-label={`${pin.length} of 6 digits entered`} role="status">
        {Array.from({ length: 6 }, (_, i) => <span key={i} className={i < pin.length ? "on" : ""} />)}
      </div>

      <div className="keypad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} onClick={() => press(d)} disabled={busy || setupNeeded === null}>{d}</button>)}
        <span />
        <button onClick={() => press("0")} disabled={busy || setupNeeded === null}>0</button>
        <button className="ghost" aria-label="Delete digit" onClick={() => setPin((p) => p.slice(0, -1))}>{Icons.backspace(26)}</button>
      </div>

      <div style={{ minHeight: 40 }} className="center">
        {busy && <Spinner label="Checking…" />}
        {msg && <p className="small" style={{ color: "var(--warn)" }} role="alert">{msg}</p>}
        {!online && <p className="small muted">You're offline. Logging in needs a connection.</p>}
      </div>
    </main>
  );
}
