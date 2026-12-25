import { useMemo, useState } from "react";
import { Logger, SkipSheet } from "../components/Logger.tsx";
import { FoodSheet, WeightSheet } from "../components/sheets.tsx";
import { Flame, Icons, Ring, Sheet, Spark, Spinner } from "../components/ui.tsx";
import { energy } from "../lib/energy.ts";
import { rings, streak } from "../lib/gamify.ts";
import { useStore } from "../lib/store.tsx";
import type { Workout } from "../lib/types.ts";
import { fmt, nowIso, shortDate, uuid } from "../lib/util.ts";
import { PlanReview } from "./PlanReview.tsx";
import { loadSavedSession, SessionPlayer } from "./SessionPlayer.tsx";

type Mode = "home" | "travel";
const firstSentence = (t: string) => (t.match(/^.*?[.!?](\s|$)/)?.[0] ?? t).trim();
const CAT: Record<string, string> = { pull: "Pull", push: "Push", legs: "Legs", core: "Core" };

export function Home() {
  const { snap, daily, today, save, trip, catchUp } = useStore();
  const [stored, setMode] = useState<Mode>(() => (localStorage.getItem("fit.mode") as Mode) || "home");
  const mode: Mode = trip ? "travel" : stored; // no equipment on a trip
  const [sheet, setSheet] = useState<null | "food" | "weight" | "skip" | "log" | "plan" | "mode">(null);
  const [playing, setPlaying] = useState(false);

  const todays = useMemo(() => snap?.workouts.filter((w) => w.date === today && !w.deleted) ?? [], [snap, today]);
  if (!snap?.active || !daily) return <Spinner label="Loading…" />;

  const plan = daily.plan;
  const done = todays.find((w) => !w.skipped) ?? null;
  const skipped = todays.find((w) => w.skipped) ?? null;
  const r = rings(snap, today, plan.food.kcal, plan.session_type);
  const st = streak(snap, today);
  const name = snap.profile?.answers.name?.trim();
  const cats = [...new Set(plan.blocks.map((b) => CAT[snap.active!.plan.ladders.find((l) => l.id === b.ladder_id)?.category ?? ""] ?? "").filter(Boolean))];
  const title = plan.session_type === "rest" ? "Rest day" : plan.session_type === "recovery" ? "Stretch + cardio" : cats.length >= 4 ? "Full body" : cats.join(" + ") || "Workout";
  const resumable = !!loadSavedSession(today);
  const hasBlocks = plan.blocks.length > 0;

  const e = energy(snap, plan, today);

  const pickMode = (m: Mode) => {
    setMode(m);
    try {
      localStorage.setItem("fit.mode", m);
    } catch { /* ignore */ }
    setSheet(null);
  };

  async function markRecovery() {
    const w: Workout = { id: uuid(), date: today, mode, skipped: false, effort: 3, duration_min: plan.duration_min, notes: "Recovery done", entries: [], updated_at: nowIso(), deleted: false };
    await save("workouts", w);
  }

  return (
    <>
      <div className="between">
        <a className="streak" href="#/you" aria-label={`${st} day streak`}><Flame /><b>{st}</b>day streak</a>
        <a className="avatar" href="#/you" aria-label="Your progress"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="currentColor" /><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7z" fill="currentColor" /></svg></a>
      </div>

      <h1 style={{ fontSize: 34, lineHeight: 1.05 }}>{done ? "Mission done." : `Hey${name ? ` ${name}` : ""},`}<br />{done ? "Proud of you." : "let's move."}</h1>

      <div className="grid3">
        <button className="ring-card" onClick={() => (done || !hasBlocks ? undefined : setPlaying(true))} aria-label="Move">
          <Ring value={r.move} color="var(--violet)" track="var(--violet-2)" label={r.move ? "Moved today" : "Not moved yet"}>
            {r.move ? <path d="M23 31l6 6 10-11" fill="none" stroke="var(--violet)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" /> : null}
          </Ring>Move
        </button>
        <button className="ring-card" onClick={() => setSheet("food")} aria-label="Eat">
          <Ring value={r.eat} color={r.eatOver ? "var(--flame)" : "var(--coral)"} track="var(--coral-2)" label={`${Math.round(r.eat * 100)} percent of today's food`} />Eat
        </button>
        <button className="ring-card" onClick={() => setSheet("weight")} aria-label="Weigh">
          <Ring value={r.weigh} color="#7BC41A" track="var(--lime-2)" label={r.weigh ? "Weighed this week" : "Weigh-in due"}>
            {r.weigh ? <path d="M23 31l6 6 10-11" fill="none" stroke="#7BC41A" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" /> : null}
          </Ring>Weigh
        </button>
      </div>

      {snap.proposed && (
        <button className="banner row" style={{ border: 0, textAlign: "left", cursor: "pointer" }} onClick={() => setSheet("plan")}>
          <Spark /> <span className="grow">New plan from your coach. Tap to review.</span>
        </button>
      )}

      {trip && (
        <a className="banner info" href="#/settings" style={{ textDecoration: "none" }}>
          Away{trip.place ? ` in ${trip.place}` : ""} until {shortDate(trip.end)}: no equipment. Snap everything you eat.
        </a>
      )}
      {catchUp && (
        <div className="banner">
          You ate about {fmt(catchUp.excess_kcal)} kcal over plan while away. Sessions are harder for now: {catchUp.sessions_left} of {catchUp.sessions_total} left.
        </div>
      )}

      {plan.session_type === "rest" && !done ? (
        <div className="mission rest" style={{ cursor: "default" }}>
          <span className="blob2" />
          <div className="eyebrow" style={{ color: "var(--text)" }}>Today</div>
          <div className="title">Rest day</div>
          <div className="small">No workout. Eat your meals, sleep well.</div>
        </div>
      ) : done ? (
        <div className="mission done">
          <span className="blob1" />
          <div className="eyebrow" style={{ color: "#fff" }}>Today's mission</div>
          <div className="title">Done ✓</div>
          <div className="small">{done.duration_min ?? plan.duration_min} min</div>
        </div>
      ) : skipped ? (
        <div className="mission rest">
          <span className="blob2" />
          <div className="eyebrow" style={{ color: "var(--text)" }}>Today</div>
          <div className="title">Skipped</div>
          <div className="small">Tomorrow adapts. Rest well.</div>
        </div>
      ) : !hasBlocks ? (
        <button className="mission rest" onClick={markRecovery}>
          <span className="blob2" />
          <div className="eyebrow" style={{ color: "var(--text)" }}>Today's mission</div>
          <div className="title">{plan.duration_min} min<br />{title}</div>
          <div className="row"><span className="play" style={{ background: "var(--text)" }}>{Icons.check(24)}</span><b>Tap when done</b></div>
        </button>
      ) : (
        <button className="mission" onClick={() => setPlaying(true)}>
          <span className="blob1" /><span className="blob2" />
          <div className="eyebrow" style={{ color: "#fff" }}>Today's mission{mode === "travel" ? " · no equipment" : ""}</div>
          <div className="title">{plan.duration_min} min<br />{title}</div>
          <div className="row">
            <span className="play"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="var(--violet)" /></svg></span>
            <b>{resumable ? "Resume" : "Start"}</b>
          </div>
        </button>
      )}

      <section className="card stack" aria-label="Calories today">
        <div className="stats">
          <div><b>{fmt(Math.max(0, e.left))}</b><span className="tiny muted">kcal left to eat</span></div>
          <div><b>{fmt(e.workout)}</b><span className="tiny muted">{e.workoutDone || plan.session_type === "rest" || skipped ? "burned training" : "to burn training"}</span></div>
          <div><b style={{ color: e.deficit > 0 ? "#3F8F12" : "var(--danger)" }}>{e.deficit > 0 ? "−" : "+"}{fmt(Math.abs(e.deficit))}</b><span className="tiny muted">{e.deficit > 0 ? "deficit today" : "over today"}</span></div>
        </div>
        {e.deficit <= 0 && <div className="banner error">No deficit today: you'd eat {fmt(-e.deficit)} kcal more than you burn. A brisk walk helps.</div>}
        {e.deficit > 1000 && <div className="banner">That's a big deficit. If you feel weak or dizzy, eat more and talk to a doctor.</div>}
        <p className="tiny muted">Estimate: you burn about {fmt(e.burn)} kcal today and eat {fmt(Math.max(e.target, e.eaten))}.</p>
      </section>

      <div className="tip"><Spark /><span>{firstSentence(plan.note)}</span></div>

      {hasBlocks && !done && !skipped && (
        <div className="row" style={{ justifyContent: "center", gap: 4, flexWrap: "wrap" }}>
          {!trip && <button className="btn ghost small" onClick={() => setSheet("mode")}>{mode === "home" ? "No equipment?" : "With equipment"}</button>}
          <button className="btn ghost small" onClick={() => setSheet("log")}>Log without timer</button>
          <button className="btn ghost small" onClick={() => setSheet("skip")}>Skip today</button>
        </div>
      )}

      {playing && <SessionPlayer plan={plan} mode={mode} onClose={() => setPlaying(false)} />}
      {sheet === "food" && <FoodSheet onClose={() => setSheet(null)} />}
      {sheet === "weight" && <WeightSheet onClose={() => setSheet(null)} />}
      {sheet === "log" && <Logger blocks={plan.blocks} mode={mode} existing={done} onClose={() => setSheet(null)} />}
      {sheet === "skip" && <SkipSheet onClose={() => setSheet(null)} onSkip={async (reason) => {
        await save("workouts", { id: uuid(), date: today, mode, skipped: true, effort: null, duration_min: 0, notes: reason || null, entries: [], updated_at: nowIso(), deleted: false });
        setSheet(null);
      }} />}
      {sheet === "mode" && (
        <Sheet title="Where are you training?" onClose={() => setSheet(null)}>
          <button className="tile" style={{ background: "var(--violet-2)" }} aria-pressed={mode === "home"} onClick={() => pickMode("home")}>
            <span className="ico" style={{ background: "var(--violet)", color: "#fff" }}>{Icons.today(26)}</span>Home: bar, bands, rings</button>
          <button className="tile" style={{ background: "#FFE9D6" }} aria-pressed={mode === "travel"} onClick={() => pickMode("travel")}>
            <span className="ico" style={{ background: "var(--flame)", color: "#fff" }}>{Icons.spark(24)}</span>Anywhere: no equipment</button>
          <p className="tiny muted center">No-equipment sessions don't count toward level-ups.</p>
        </Sheet>
      )}
      {sheet === "plan" && snap.proposed && <Sheet title="New plan" onClose={() => setSheet(null)}><PlanReview row={snap.proposed} onClose={() => setSheet(null)} /></Sheet>}
    </>
  );
}
