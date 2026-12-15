import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../lib/api.ts";
import { useStore } from "../lib/store.tsx";

interface Action { table: "workouts" | "weights" | "meals"; id: string; label: string }
interface ChatMsg { id: number | string; role: "user" | "assistant"; content: string; meta?: { queries: number; summary: string; actions?: Action[] } | null }

const SUGGESTIONS = ["How was my week?", "What's my weight trend?", "Log: 2 eggs and toast for breakfast", "Why haven't I levelled up yet?"];

/** Minimal formatting: **bold** and line breaks. Text is rendered as text (never as HTML). */
function Rich({ text }: { text: string }) {
  const out: ReactNode[] = [];
  text.split("\n").forEach((line, i) => {
    if (i) out.push(<br key={`br${i}`} />);
    line.split(/(\*\*[^*]+\*\*)/g).forEach((part, j) => {
      out.push(part.startsWith("**") && part.endsWith("**") && part.length > 4
        ? <b key={`${i}-${j}`} style={{ color: "var(--text)" }}>{part.slice(2, -2)}</b>
        : <Fragment key={`${i}-${j}`}>{part}</Fragment>);
    });
  });
  return <>{out}</>;
}

const DbIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
  </svg>
);

export function Coach() {
  const { online, sync } = useStore();
  const [undone, setUndone] = useState<Set<string>>(new Set());
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!online) return;
    api<{ messages: ChatMsg[] }>("/chat").then((r) => setMsgs(r.messages)).catch((e) => setErr((e as Error).message)).finally(() => setLoaded(true));
  }, [online]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs, busy]);

  async function send(q: string) {
    const message = q.trim();
    if (!message || busy) return;
    setText("");
    setErr(null);
    setMsgs((m) => [...m, { id: `tmp${Date.now()}`, role: "user", content: message }]);
    setBusy(true);
    try {
      const r = await api<{ message: ChatMsg }>("/chat", { message }, { timeoutMs: 150_000 });
      setMsgs((m) => [...m, r.message]);
      if (r.message.meta?.actions?.length) void sync(); // show the new log entries everywhere in the app
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function undo(a: Action) {
    try {
      await api("/chat/undo", { table: a.table, id: a.id });
      setUndone((u) => new Set(u).add(a.id));
      void sync();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function newChat() {
    await api("/chat/clear", {}).catch(() => undefined);
    setMsgs([]);
  }

  return (
    <>
      <div className="between" style={{ alignItems: "flex-end" }}>
        <div>
          <h1>Coach</h1>
          <div className="small muted">Ask Claude about your progress</div>
        </div>
        {msgs.length > 0 && <button className="btn small" disabled={busy} onClick={newChat}>New chat</button>}
      </div>

      <div className="stack" style={{ gap: 12, flex: 1 }} aria-live="polite">
        {loaded && msgs.length === 0 && !busy && (
          <p className="small muted">Claude can look at all your logged workouts, weights, meals and plans to answer. Try one of these:</p>
        )}
        {msgs.map((m) => m.role === "user"
          ? <div key={m.id} className="bubble user">{m.content}</div>
          : (
            <div key={m.id} className="stack" style={{ gap: 6, alignSelf: "flex-start", maxWidth: "88%" }}>
              {m.meta?.summary && <div className="row tiny muted" style={{ gap: 6 }}><DbIcon />{m.meta.summary}</div>}
              <div className="bubble bot"><Rich text={m.content} /></div>
              {m.meta?.actions?.map((a) => (
                <div key={a.id} className="saved row small">
                  <span className="grow" style={{ textDecoration: undone.has(a.id) ? "line-through" : undefined }}>
                    {undone.has(a.id) ? "Removed" : "Saved"}: {a.label}
                  </span>
                  {!undone.has(a.id) && <button className="btn small" style={{ minHeight: 32 }} onClick={() => undo(a)}>Undo</button>}
                </div>
              ))}
            </div>
          ))}
        {busy && <div className="row small muted" role="status"><span className="dots" aria-hidden="true"><i /><i /><i /></span>Claude is looking at your data…</div>}
        {err && <div className="banner error" role="alert">{err}</div>}
        {!online && <div className="banner info">You're offline. The coach needs a connection.</div>}
        <div ref={endRef} />
      </div>

      <div className="composer">
        {msgs.length < 2 && (
          <div className="row" style={{ gap: 6, overflowX: "auto", paddingBottom: 2 }}>
            {SUGGESTIONS.map((s) => <button key={s} className="pill" disabled={busy || !online} onClick={() => send(s)}>{s}</button>)}
          </div>
        )}
        <form className="row" style={{ gap: 8 }} onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}>
          <label htmlFor="ask" className="sr-only">Message Claude</label>
          <input id="ask" className="input grow" style={{ borderRadius: 24, paddingLeft: 16 }} placeholder="Ask, or log: “had a chicken salad”" autoComplete="off"
            value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} disabled={!online} />
          <button type="submit" className="send" aria-label="Send" disabled={busy || !online || !text.trim()}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        </form>
        <p className="tiny center" style={{ color: "var(--faint)" }}>Claude can read your data and log meals, weight and workouts. General guidance, not medical advice.</p>
      </div>
    </>
  );
}
