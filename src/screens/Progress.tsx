import { CategoryScale, Chart as ChartJS, Filler, LinearScale, LineElement, PointElement, Tooltip } from "chart.js";
import { useMemo } from "react";
import { Line } from "react-chartjs-2";
import { addDays, weekday } from "../../supabase/functions/_shared/logic.ts";
import { Bar } from "../components/ui.tsx";
import { useStore } from "../lib/store.tsx";
import { fmt, shortDate } from "../lib/util.ts";

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Filler);

/** Monday of the week containing `iso`. */
const weekStart = (iso: string) => addDays(iso, -((weekday(iso) + 6) % 7));

export function Progress() {
  const { snap, progress, today } = useStore();

  const weights = useMemo(() => [...(snap?.weights ?? [])].filter((w) => !w.deleted).sort((a, b) => a.date.localeCompare(b.date)), [snap]);
  const stats = useMemo(() => {
    const plan = snap?.active?.plan;
    const done = (snap?.workouts ?? []).filter((w) => !w.deleted && !w.skipped);
    const perWeek = new Map<string, number>();
    for (const w of done) perWeek.set(weekStart(w.date), (perWeek.get(weekStart(w.date)) ?? 0) + 1);
    const goal = plan?.schedule.training_weekdays.length ?? 3;
    const thisWeek = perWeek.get(weekStart(today)) ?? 0;
    let streak = thisWeek >= goal ? 1 : 0;
    for (let wk = addDays(weekStart(today), -7); (perWeek.get(wk) ?? 0) >= goal; wk = addDays(wk, -7)) streak++;
    const levels = Object.values(progress ?? {}).reduce((a, p) => a + p.history.length, 0);
    let dayStreak = 0;
    const active = new Set([...done.map((w) => w.date), ...(snap?.meals ?? []).map((m) => m.date), ...(snap?.weights ?? []).map((w) => w.date)]);
    for (let d = active.has(today) ? today : addDays(today, -1); active.has(d); d = addDays(d, -1)) dayStreak++;
    return { thisWeek, goal, streak, levels, dayStreak };
  }, [snap, progress, today]);

  if (!snap?.active) return null;
  const plan = snap.active.plan;
  const start = snap.profile?.answers.weight_kg ?? weights[0]?.kg;
  const current = weights.at(-1)?.kg ?? start;
  const target = plan.goals.target_weight_kg;
  const toGo = current != null ? current - target : null;
  const pct = start != null && current != null && start !== target ? (start - current) / (start - target) : 0;

  return (
    <>
      <div className="between">
        <h1>Progress</h1>
        <a className="btn small" href="#/coach" style={{ textDecoration: "none" }}>Ask Claude</a>
      </div>

      <section className="card" aria-label="Weight">
        <div className="between" style={{ alignItems: "baseline" }}>
          <div><span style={{ font: "700 30px var(--display)" }}>{fmt(current, 1)}</span> <span className="muted small">kg</span></div>
          {start != null && current != null && <div className="small" style={{ color: current <= start ? "var(--accent)" : "var(--warn)", fontWeight: 600 }}>{current <= start ? "−" : "+"}{fmt(Math.abs(start - current), 1)} kg since start</div>}
        </div>
        <div className="small muted">Goal {fmt(target, 1)} kg by {new Date(plan.goals.target_date).toLocaleDateString(undefined, { day: "numeric", month: "long" })}{toGo != null && toGo > 0 ? ` · ${fmt(toGo, 1)} kg to go` : toGo != null ? " · reached! 🎉" : ""}</div>
        <div style={{ marginTop: 10 }}><Bar value={pct} /></div>
        {weights.length >= 2 ? (
          <div style={{ height: 140, marginTop: 12 }}>
            <Line
              aria-label="Weight trend chart"
              role="img"
              data={{
                labels: weights.map((w) => shortDate(w.date)),
                datasets: [
                  { data: weights.map((w) => w.kg), borderColor: "#C8F25A", backgroundColor: "rgba(200,242,90,.12)", fill: true, tension: 0.3, pointRadius: 2, borderWidth: 3 },
                  { data: weights.map(() => target), borderColor: "#3A4740", borderDash: [4, 4], pointRadius: 0, borderWidth: 1 },
                ],
              }}
              options={{
                maintainAspectRatio: false,
                plugins: { tooltip: { callbacks: { label: (c) => `${c.parsed.y} kg` } } },
                scales: {
                  x: { ticks: { color: "#8C978F", maxTicksLimit: 5 }, grid: { display: false } },
                  y: { ticks: { color: "#8C978F", maxTicksLimit: 4 }, grid: { color: "#1F2A24" } },
                },
              }}
            />
          </div>
        ) : <p className="small muted" style={{ marginTop: 10 }}>Log your weight in the Log tab to see the trend.</p>}
      </section>

      <div className="grid3">
        <div className="card tight"><div className="big">{stats.thisWeek}/{stats.goal}</div><div className="tiny muted">sessions this week</div></div>
        <div className="card tight"><div className="big">{stats.streak}</div><div className="tiny muted">weeks on target</div></div>
        <div className="card tight"><div className="big">{stats.dayStreak}</div><div className="tiny muted">days logging in a row</div></div>
      </div>

      <h2>Skill goals</h2>
      <div className="stack" style={{ gap: 14 }}>
        {plan.goals.skills.map((s) => {
          const l = plan.ladders.find((x) => x.id === s.ladder_id);
          const p = progress?.[s.ladder_id];
          if (!l || !p) return null;
          const reached = p.step_index >= s.step_index;
          const next = l.steps[Math.min(p.step_index + 1, l.steps.length - 1)];
          const cur = l.steps[p.step_index];
          return (
            <div key={s.id}>
              <div className="between small"><span style={{ fontWeight: 600 }}>{s.name}</span><span className="muted">{reached ? "Achieved ✓" : `Level ${p.step_index + 1} of ${s.step_index + 1}`}</span></div>
              <div style={{ marginTop: 6 }}><Bar value={reached ? 1 : p.step_index / Math.max(1, s.step_index)} /></div>
              {!reached && <div className="tiny muted" style={{ marginTop: 4 }}>Next: {next.name} · {p.needed - p.streak} more session{p.needed - p.streak === 1 ? "" : "s"} hitting {cur.sets} × {cur.target}{cur.unit === "seconds" ? " s" : ""} at {cur.name}</div>}
            </div>
          );
        })}
      </div>

      <h2>Levels</h2>
      <div className="card tight">
        {plan.ladders.map((l) => {
          const p = progress?.[l.id];
          return (
            <div key={l.id} className="list-item">
              <span>{l.name}</span>
              <span className="muted">{p ? `${l.steps[p.step_index].name} (${p.step_index + 1}/${l.steps.length})` : "–"}</span>
            </div>
          );
        })}
        {stats.levels > 0 && <p className="tiny muted" style={{ marginTop: 8 }}>{stats.levels} level{stats.levels > 1 ? "s" : ""} gained on this plan.</p>}
      </div>
    </>
  );
}
