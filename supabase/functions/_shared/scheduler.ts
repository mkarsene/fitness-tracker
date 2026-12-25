// Runs every 5 minutes (pg_cron -> cron Edge Function).
import { sql } from "./db.ts";
import { getPlan, getProfile, getRoutine, getSettings } from "./data.ts";
import { dailyReview, generatePlan } from "./features.ts";
import { localDate, localTime, minutes, weekday } from "./logic.ts";
import { sendPush } from "./push.ts";
import { dayKind, MENU_TOTALS, tripOn } from "./routine.ts";

const WINDOW_MIN = 15; // send a reminder if we are within 15 min after its time

function due(now: string, at: string): boolean {
  const d = minutes(now) - minutes(at);
  return d >= 0 && d < WINDOW_MIN;
}

export async function tick(at: Date = new Date()) {
  const log: string[] = [];
  const profile = await getProfile();
  if (!profile) return { log: ["no profile yet"] };
  const tz = profile.timezone;
  const today = localDate(tz, at);
  const now = localTime(tz, at);
  const { reminders: r, sent } = await getSettings();
  const active = await getPlan("active");
  const markSent: Record<string, string> = {};

  // 1) Daily review, once per local day, at/after review time.
  if (active && minutes(now) >= minutes(r.review_time)) {
    const [exists] = await sql`select 1 from daily_plans where date = ${today}`;
    if (!exists) {
      const d = await dailyReview({ at });
      log.push(`daily review: ${d.generated_by}`);
    }
  }

  // 2) Weekly check-in: propose an updated plan (user reviews it in the app).
  if (active && weekday(today) === r.checkin_weekday && minutes(now) >= minutes(r.review_time) && sent.checkin !== today) {
    markSent.checkin = today;
    const [pending] = await sql`select 1 from plan_versions where status = 'proposed'`;
    const [recent] = await sql`select 1 from plan_versions where status = 'active' and activated_at > now() - interval '6 days'`;
    if (!pending && !recent) {
      try {
        await generatePlan("checkin", null);
        log.push("weekly check-in proposed");
        if (r.enabled) await safePush({ title: "Weekly check-in ready", body: "Your coach reviewed your week. Open the app to review the updated plan.", url: "/#/today", tag: "checkin" }, log);
      } catch (e) {
        log.push(`check-in failed: ${(e as Error).message}`);
      }
    }
  }

  // 3) Reminders.
  if (r.enabled) {
    const [{ n: workedOut }] = await sql`select count(*)::int as n from workouts where date = ${today} and not deleted`;
    const routine = await getRoutine();
    const kind = dayKind(today, routine);
    const away = tripOn(routine.trips, today);
    const [day] = await sql`select (plan->>'duration_min')::int as min from daily_plans where date = ${today}`;

    if (r.workout && due(now, r.workout) && sent.workout !== today) {
      markSent.workout = today;
      if (active && kind !== "rest" && !workedOut) await safePush({ title: kind === "training" ? "Calisthenics today 💪" : "Stretch + cardio today 🧘", body: `${day?.min ?? routine.session_minutes} min${away ? ", no equipment needed" : ""}. Food today: ${MENU_TOTALS.kcal} kcal${away ? ", snap what you eat" : ", your 4 meals"}.`, url: "/#/today", tag: "workout" }, log);
    }
    for (const [i, t] of r.meals.entries()) {
      const key = `meal${i}`;
      if (due(now, t) && sent[key] !== today) {
        markSent[key] = today;
        const [{ n }] = await sql`select count(*)::int as n from meals where not deleted and created_at > now() - interval '90 minutes'`;
        if (!n) await safePush({ title: "Meal time 🍽️", body: away ? "Snap a photo of your plate to log it." : "Tick off your meal from the menu.", url: away ? "/#/snap" : "/#/meals", tag: "meal" }, log);
      }
    }
    if (r.weigh_in && weekday(today) === r.weigh_in.weekday && due(now, r.weigh_in.time) && sent.weigh_in !== today) {
      markSent.weigh_in = today;
      const [{ n }] = await sql`select count(*)::int as n from body_weights where date = ${today} and not deleted`;
      if (!n) await safePush({ title: "Weigh-in day ⚖️", body: "Step on the scale before breakfast and log it.", url: "/#/log", tag: "weigh" }, log);
    }
  }

  if (Object.keys(markSent).length) {
    await sql`update settings set sent = sent || ${sql.json(markSent)}, updated_at = now() where id = 1`;
  }
  return { today, now, log };
}

async function safePush(msg: Parameters<typeof sendPush>[0], log: string[]) {
  try {
    const r = await sendPush(msg);
    log.push(`push "${msg.tag}": sent ${r.sent}, failed ${r.failed}`);
  } catch (e) {
    log.push(`push "${msg.tag}" error: ${(e as Error).message}`);
  }
}
