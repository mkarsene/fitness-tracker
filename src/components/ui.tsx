import { type ReactNode, useEffect, useState } from "react";

const icon = (d: ReactNode, size = 22) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
export const Icons = {
  today: (s?: number) => icon(<path d="M6 8v8M18 8v8M3 10v4M21 10v4M6 12h12" />, s),
  progress: (s?: number) => icon(<path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6" />, s),
  food: (s?: number) => icon(<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 21V3c-2 1-3 4-3 7h3" />, s),
  coach: (s?: number) => icon(<><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></>, s),
  log: (s?: number) => icon(<path d="M12 5v14M5 12h14" />, s),
  settings: (s?: number) => icon(<><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z" /></>, s),
  spark: (s?: number) => icon(<><path d="M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4z" /><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" /></>, s),
  back: (s?: number) => icon(<path d="M15 6l-6 6 6 6" />, s),
  close: (s?: number) => icon(<path d="M6 6l12 12M18 6L6 18" />, s),
  camera: (s?: number) => icon(<><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></>, s),
  check: (s?: number) => icon(<path d="M5 12l5 5 9-10" />, s),
  backspace: (s?: number) => icon(<><path d="M9 6h11v12H9l-6-6z" /><path d="M13 10l4 4M17 10l-4 4" /></>, s),
  cloudOff: (s?: number) => icon(<><path d="M3 3l18 18" /><path d="M8 8a5 5 0 0 0-2 9h11" /><path d="M12 6a5 5 0 0 1 7 6" /></>, s),
};

export const ROUTES = ["home", "meals", "snap", "coach", "you", "plan", "settings"] as const;
export type Tab = (typeof ROUTES)[number];

export function TabBar({ current }: { current: Tab }) {
  return (
    <nav className="tabs" aria-label="Main">
      <a href="#/home" aria-current={current === "home" ? "page" : undefined}>
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" fill="currentColor" /></svg>Home
      </a>
      <a href="#/meals" aria-current={current === "meals" ? "page" : undefined}>{Icons.food(26)}Meals</a>
      <a href="#/snap" className="snap" aria-label="Snap your food">{Icons.camera(32)}</a>
      <a href="#/coach" aria-current={current === "coach" ? "page" : undefined}>
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" fill={current === "coach" ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" /></svg>Coach
      </a>
      <a href="#/you" aria-current={current === "you" ? "page" : undefined}>{Icons.progress(26)}You</a>
    </nav>
  );
}

export function useHashTab(): Tab {
  const read = (): Tab => {
    const h = location.hash.replace(/^#\/?/, "");
    const legacy: Record<string, Tab> = { today: "home", progress: "you", log: "you", food: "snap" };
    return (ROUTES.find((t) => t === h) ?? legacy[h] ?? "home") as Tab;
  };
  const [tab, setTab] = useState<Tab>(read);
  useEffect(() => {
    const f = () => {
      setTab(read());
      window.scrollTo(0, 0);
    };
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return tab;
}

/** Progress ring (0..1). */
export function Ring({ value, color, track, size = 62, stroke = 9, label, children }: { value: number; color: string; track: string; size?: number; stroke?: number; label: string; children?: ReactNode }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(1, value)))} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: "stroke-dashoffset .5s" }} />
      {children}
    </svg>
  );
}

export const Flame = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1 4 5 6 5 11a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5 0 2 1 3 2 3 0-3-1-6 1-9.5z" fill="var(--flame)" /></svg>
);

export const Spark = () => (
  <span className="spark"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 4.6L18 9l-4.2 1.4L12 15l-1.8-4.6L6 9l4.2-1.4z" fill="currentColor" /></svg></span>
);

/** Brief confirmation toast ("Saved"). */
let toastFn: (t: string) => void = () => {};
export function toast(t: string) {
  toastFn(t);
}
export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    toastFn = (t) => {
      setMsg(t);
      clearTimeout(timer);
      timer = setTimeout(() => setMsg(null), 1800);
    };
    return () => clearTimeout(timer);
  }, []);
  return msg ? <div className="toast" role="status">{msg}</div> : null;
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    document.body.style.overflow = "hidden";
    return () => {
      removeEventListener("keydown", k);
      document.body.style.overflow = "";
    };
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="between">
          <h2>{title}</h2>
          <button className="btn small" aria-label="Close" onClick={onClose}>{Icons.close(18)}</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <span className="row small muted" role="status"><span className="spinner" aria-hidden="true" />{label}</span>;
}

export function Bar({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(100, value * 100));
  return <div className="bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${pct}%` }} /></div>;
}

export function Stepper({ id, value, onChange, min = 0, max = 999, step = 1 }: { id: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  return (
    <div className="stepper">
      <button type="button" aria-label="Less" onClick={() => onChange(clamp(value - step))}>−</button>
      <input id={id} inputMode="numeric" value={value} onChange={(e) => onChange(clamp(Number(e.target.value.replace(/\D/g, "")) || 0))} />
      <button type="button" aria-label="More" onClick={() => onChange(clamp(value + step))}>+</button>
    </div>
  );
}

export function StatusBanner({ online, pending, syncing, error }: { online: boolean; pending: number; syncing: boolean; error: string | null }) {
  if (!online) return <div className="banner info row">{Icons.cloudOff(16)} Offline{pending ? ` · ${pending} to sync` : " · saved on this phone"}</div>;
  if (error) return <div className="banner error">{error}</div>;
  if (pending && !syncing) return <div className="banner info">Syncing {pending}…</div>;
  return null;
}
