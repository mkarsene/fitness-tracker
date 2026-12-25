import { useState } from "react";
import { addDays } from "../../supabase/functions/_shared/logic.ts";
import { homeDays, mealKcal, mealProtein, MENU, MENU_TOTALS, type MenuMeal, menuIdOf, prepSteps, shoppingList, weekStart } from "../../supabase/functions/_shared/routine.ts";
import { FoodSheet } from "../components/sheets.tsx";
import { Icons, toast } from "../components/ui.tsx";
import { useStore } from "../lib/store.tsx";
import { fmt, nowIso, shortDate, uuid } from "../lib/util.ts";

type View = "today" | "shop" | "prep";
const KEY = "fit.checks";

/** Ticks for one week's shopping or prep list. Kept on this phone; older weeks are dropped. */
function useChecks(week: string, list: string) {
  type All = Record<string, Record<string, string[]>>;
  const [all, setAll] = useState<All>(() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "{}") as All;
    } catch {
      return {};
    }
  });
  const ids = all[week]?.[list] ?? [];
  const toggle = (id: string) => {
    const recent = Object.fromEntries(Object.entries(all).filter(([w]) => w >= addDays(week, -7)));
    const next = { ...recent, [week]: { ...recent[week], [list]: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] } };
    setAll(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  };
  return { ids, toggle };
}

function Check({ on, name, detail, onClick }: { on: boolean; name: string; detail: string; onClick: () => void }) {
  return (
    <button className="check" role="checkbox" aria-checked={on} onClick={onClick}>
      <span className="box">{on && Icons.check(16)}</span>
      <span className="grow"><b className="name">{name}</b><span className="small muted" style={{ display: "block" }}>{detail}</span></span>
    </button>
  );
}

export function Meals() {
  const { today, routine } = useStore();
  const [view, setView] = useState<View>("today");
  const thisWeek = weekStart(today), nextWeek = addDays(thisWeek, 7);
  // At the weekend, or when nothing is left to eat at home this week, you shop for next week.
  const [week, setWeek] = useState(() => (addDays(today, 2) >= nextWeek || !homeDays(thisWeek, routine.trips, today) ? nextWeek : thisWeek));
  const days = homeDays(week, routine.trips, week === thisWeek ? today : week);

  return (
    <>
      <h1>Meals</h1>
      <div className="seg" role="group" aria-label="View" style={{ alignSelf: "flex-start" }}>
        {([["today", "Today"], ["shop", "Shopping"], ["prep", "Meal prep"]] as const).map(([v, l]) => <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>)}
      </div>
      {view === "today" ? <TodayMenu /> : (
        <>
          <div className="grid2">
            {[[thisWeek, "This week"], [nextWeek, "Next week"]].map(([w, l]) => (
              <button key={w} className="chip" aria-pressed={week === w} onClick={() => setWeek(w)}>{l}</button>
            ))}
          </div>
          {days === 0
            ? <div className="banner info">You're away that week, so there's nothing to buy or cook.</div>
            : view === "shop" ? <Shopping key={week} week={week} days={days} /> : <Prep key={week} week={week} days={days} />}
        </>
      )}
    </>
  );
}

function TodayMenu() {
  const { snap, today, trip, save } = useStore();
  const [list, setList] = useState(false);
  const eaten = (snap?.meals ?? []).filter((m) => m.date === today && !m.deleted);
  const kcal = eaten.reduce((a, m) => a + (m.kcal ?? 0), 0);

  async function tick(m: MenuMeal) {
    const row = eaten.find((x) => menuIdOf(x) === m.id);
    if (row) return save("meals", { ...row, deleted: true, updated_at: nowIso() });
    await save("meals", {
      id: uuid(), date: today, meal_type: m.meal_type, description: m.title, kcal: mealKcal(m), protein_g: mealProtein(m),
      advice: { menu_id: m.id }, updated_at: nowIso(), deleted: false,
    });
    toast("Logged");
  }

  return (
    <>
      <div className="card between">
        <div><span className="big">{fmt(kcal)}</span> <span className="muted">/ {fmt(MENU_TOTALS.kcal)} kcal</span></div>
        <button className="btn small" onClick={() => setList(true)}>All logged food</button>
      </div>
      {trip ? (
        <div className="card stack">
          <h2>You're away until {shortDate(trip.end)}</h2>
          <p className="muted">Eat what's there, but take a photo of every meal, snack and drink. The app counts the calories, and your sessions get harder for a while when you're home if you went over.</p>
          <a className="btn coral block" href="#/snap">Snap a meal</a>
        </div>
      ) : (
        <>
          {MENU.map((m) => {
            const on = eaten.some((x) => menuIdOf(x) === m.id);
            return (
              <section key={m.id} className="card stack" aria-label={m.title}>
                <div className="between">
                  <h2 style={{ fontSize: 18 }}>{m.title}</h2>
                  <span className="pill" style={{ minHeight: 30, display: "inline-flex", alignItems: "center" }}>{mealKcal(m)} kcal</span>
                </div>
                <ul className="small" style={{ margin: 0, paddingLeft: 18, color: "var(--text-2)" }}>
                  {m.items.map((i) => <li key={i.food}>{i.amount} {i.food.toLowerCase()}</li>)}
                </ul>
                <div className="tiny muted">{mealProtein(m)} g protein{m.id === "shake" ? " · right after your workout" : ""}</div>
                <button className={`btn block${on ? "" : " violet"}`} aria-pressed={on} aria-label={on ? `Undo ${m.title}` : `I ate ${m.title}`} onClick={() => void tick(m)}>{on ? <>{Icons.check(18)} Eaten · undo</> : "I ate this"}</button>
              </section>
            );
          })}
          <p className="tiny muted center">Ate something else? Snap it with the camera so it counts.</p>
        </>
      )}
      {list && <FoodSheet onClose={() => setList(false)} />}
    </>
  );
}

function Shopping({ week, days }: { week: string; days: number }) {
  const { today } = useStore();
  const { ids, toggle } = useChecks(week, "shop");
  const items = shoppingList(days);
  return (
    <>
      <p className="muted small">From {shortDate(week < today ? today : week)}, for {days} day{days > 1 ? "s" : ""} at home · {items.filter((i) => ids.includes(i.id)).length} of {items.length} in the basket</p>
      {[...new Set(items.map((i) => i.group))].map((g) => (
        <section key={g} className="card tight" aria-label={g}>
          <h3 style={{ padding: "4px 0" }}>{g}</h3>
          {items.filter((i) => i.group === g).map((i) => <Check key={i.id} on={ids.includes(i.id)} name={i.name} detail={i.amount} onClick={() => toggle(i.id)} />)}
        </section>
      ))}
    </>
  );
}

function Prep({ week, days }: { week: string; days: number }) {
  const { ids, toggle } = useChecks(week, "prep");
  return (
    <>
      <p className="muted small">One cooking session, about 1.5 hours, for {days} day{days > 1 ? "s" : ""}. Do it right after shopping.</p>
      <section className="card tight">
        {prepSteps(days).map((s, i) => <Check key={s.id} on={ids.includes(s.id)} name={`${i + 1}. ${s.title}`} detail={s.detail} onClick={() => toggle(s.id)} />)}
      </section>
      <div className="banner">Cooked meat and rice keep about 3 days in the fridge. That's why the rest goes in the freezer.</div>
    </>
  );
}
