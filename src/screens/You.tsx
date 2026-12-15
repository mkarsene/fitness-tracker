import { useMemo, useState } from "react";
import { WeightSheet } from "../components/sheets.tsx";
import { Flame, Icons, Ring, Sheet } from "../components/ui.tsx";
import { heat, level, streak, xpTotal } from "../lib/gamify.ts";
import { useStore } from "../lib/store.tsx";
import { fmt, shortDate } from "../lib/util.ts";

const COLORS = [
  { c: "var(--violet)", t: "var(--violet-2)" },
  { c: "var(--coral)", t: "var(--coral-2)" },
  { c: "#3F8F12", t: "var(--lime-2)" },
  { c: "var(--flame)", t: "#FFE9D6" },
];

export function You() {
  const { snap, progress, today } = useStore();
  const [sheet, setSheet] = useState<null | "weight" | "history">(null);
  const weights = useMemo(() => [...(snap?.weights ?? [])].filter((w) => !w.deleted).sort((a, b) => a.date.localeCompare(b.date)), [snap]);
  if (!snap?.active) return null;

  const plan = snap.active.plan;
  const lv = level(xpTotal(snap));
  const st = streak(snap, today);
  const start = snap.profile?.answers.weight_kg ?? weights[0]?.kg ?? null;
  const current = weights.at(-1)?.kg ?? start;
  const change = start != null && current != null ? current - start : 0;
  const toGo = current != null ? current - plan.goals.target_weight_kg : null;
  const pts = weights.slice(-12);
  const min = Math.min(...pts.map((w) => w.kg)), max = Math.max(...pts.map((w) => w.kg));
  const line = pts.map((w, i) => `${(i / Math.max(1, pts.length - 1)) * 150},${max === min ? 30 : 6 + ((max - w.kg) / (max - min)) * 48}`).join(" ");

  return (
    <>
      <div className="row" style={{ gap: 14 }}>
        <div className="lvl" aria-hidden="true">L{lv.level}</div>
        <div className="grow">
          <h1 style={{ fontSize: 28 }}>Level {lv.level}</h1>
          <div className="bar" style={{ marginTop: 6 }}><div style={{ width: `${(lv.into / lv.of) * 100}%` }} /></div>
          <div className="tiny muted" style={{ marginTop: 4, fontWeight: 600 }}>{fmt(lv.into)} / {fmt(lv.of)} XP · <Flame size={13} /> {st} day streak</div>
        </div>
        <a className="btn small" href="#/settings" aria-label="Settings" style={{ width: 46, padding: 0 }}>{Icons.settings(22)}</a>
      </div>

      <button className="weight-card" onClick={() => setSheet("weight")}>
        <div style={{ flex: "none" }}>
          <div style={{ font: "800 34px/1 var(--display)" }}>{Math.abs(change) < 0.05 ? "" : change < 0 ? "−" : "+"}{fmt(Math.abs(change), 1)} kg</div>
          <div className="small" style={{ fontWeight: 700, marginTop: 4 }}>{toGo != null && toGo > 0 ? `${fmt(toGo, 1)} kg to go` : "Goal reached!"} · tap to weigh in</div>
        </div>
        {pts.length >= 2 && (
          <svg width="150" height="60" viewBox="0 0 150 60" role="img" aria-label="Weight trend" style={{ marginLeft: "auto", overflow: "visible" }}>
            <polyline points={line} fill="none" stroke="var(--text)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>

      <h2>Skills</h2>
      <div className="grid3">
        {plan.goals.skills.map((s, i) => {
          const p = progress?.[s.ladder_id];
          const won = !!p && p.step_index >= s.step_index;
          const v = p ? Math.min(1, (p.step_index + p.streak / Math.max(1, p.needed)) / Math.max(1, s.step_index)) : 0;
          const col = COLORS[i % COLORS.length];
          return (
            <div key={s.id} className={`badge${won ? " won" : ""}`}>
              {won
                ? <Ring value={1} color="#fff" track="#fff" size={56} stroke={7} label="Unlocked"><path d="M18 29l7 7 13-15" fill="none" stroke="var(--text)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" /></Ring>
                : <Ring value={v} color={col.c} track={col.t} size={56} stroke={7} label={`${Math.round(v * 100)} percent`}><text x="28" y="33" textAnchor="middle" fontFamily="var(--display)" fontWeight="800" fontSize="14" fill={col.c}>{Math.round(v * 100)}%</text></Ring>}
              <span>{s.name}</span>
            </div>
          );
        })}
      </div>

      <h2>Last 4 weeks</h2>
      <div className="heat" aria-label="Active days, last 4 weeks">
        {heat(snap, today).map((d) => <span key={d.date} className={d.kind} title={shortDate(d.date)} />)}
      </div>
      <p className="tiny muted">Dark = workout · light = logged food or weight · orange = today</p>

      <div className="card menu" style={{ padding: "0 14px" }}>
        <a href="#/plan">Your plan <span className="muted">›</span></a>
        <button onClick={() => setSheet("history")}>Workout history <span className="muted">›</span></button>
        <a href="#/settings">Reminders & settings <span className="muted">›</span></a>
      </div>

      {sheet === "weight" && <WeightSheet onClose={() => setSheet(null)} />}
      {sheet === "history" && <History onClose={() => setSheet(null)} />}
    </>
  );
}

function History({ onClose }: { onClose: () => void }) {
  const { snap } = useStore();
  const list = [...(snap?.workouts ?? [])].filter((w) => !w.deleted).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40);
  return (
    <Sheet title="Workouts" onClose={onClose}>
      <div className="card tight">
        {list.length === 0 && <p className="muted small">No workouts yet.</p>}
        {list.map((w) => (
          <div key={w.id} className="list-item">
            <b>{shortDate(w.date)}</b>
            <span className="muted small" style={{ textAlign: "right" }}>{w.skipped ? "Skipped" : `${w.entries.length} exercises${w.duration_min ? ` · ${w.duration_min} min` : ""}${w.mode === "travel" ? " · no equipment" : ""}`}</span>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
