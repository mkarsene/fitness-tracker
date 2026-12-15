// Scheduler test (Deno). Runs after tests/api-e2e.mjs on the same database.
// A local HTTPS server (self-signed; run with NODE_TLS_REJECT_UNAUTHORIZED=0) plays the push service; web-push sends real encrypted requests to it.
// Run from supabase/functions: deno run -A --config deno.json ../../tests/scheduler-e2e.ts
import { sql } from "../supabase/functions/_shared/db.ts";
import { tick } from "../supabase/functions/_shared/scheduler.ts";

const received: { headers: Headers; bytes: number }[] = [];
const tls = { cert: Deno.readTextFileSync(Deno.env.get("TEST_CERT")!), key: Deno.readTextFileSync(Deno.env.get("TEST_KEY")!) };
const server = Deno.serve({ port: 54500, onListen() {}, ...tls }, async (req) => {
  received.push({ headers: req.headers, bytes: (await req.arrayBuffer()).byteLength });
  return new Response(null, { status: 201 });
});

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error("FAIL: " + msg);
  console.log("✓", msg);
}

await sql`delete from push_subscriptions`;
await sql`insert into push_subscriptions (endpoint, p256dh, auth) values
  ('https://127.0.0.1:54500/push/abc',
   'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
   'tBHItJI5svbpez7KI4CCXg')`;
await sql`update settings set sent = '{}'::jsonb, reminders = ${sql.json({ enabled: true, workout: "07:15", meals: ["12:30"], weigh_in: { weekday: 4, time: "07:10" }, review_time: "04:00", checkin_weekday: 0 })} where id = 1`;
await sql`delete from daily_plans where date = '2026-12-17'`;
await sql`delete from workouts where date = '2026-12-17'`;
await sql`delete from body_weights where date = '2026-12-17'`;

// Thursday 17 Dec 2026, 03:50 in Brussels: before the review time -> nothing.
let r = await tick(new Date("2026-12-17T02:50:00Z"));
assert(r.log.length === 0, "nothing happens before the review time");

// 07:20 Brussels: review runs, workout + weigh-in reminders are due.
r = await tick(new Date("2026-12-17T06:20:00Z"));
console.log("  log:", r.log);
assert(r.log.some((l) => l.startsWith("daily review: claude")), "daily review ran via Claude");
const [dp] = await sql`select generated_by from daily_plans where date = '2026-12-17'`;
assert(dp?.generated_by === "claude", "today's plan was stored");
assert(r.log.some((l) => l.includes('push "workout": sent 1')), "workout reminder pushed");
assert(r.log.some((l) => l.includes('push "weigh": sent 1')), "weigh-in reminder pushed");
assert(received.length === 2, "push service received 2 messages");
const h = received[0].headers;
assert(/^vapid t=.+, k=.+/.test(h.get("authorization") ?? ""), "VAPID authorization header present");
assert(h.get("content-encoding") === "aes128gcm" && received[0].bytes > 100, "payload is encrypted (aes128gcm)");

// Same window again: no duplicates.
r = await tick(new Date("2026-12-17T06:25:00Z"));
assert(!r.log.some((l) => l.includes("push")), "no duplicate reminders in the same window");

// Meal reminder skipped if a meal was logged in the last 90 minutes (real clock), sent otherwise.
await sql`delete from meals where created_at > now() - interval '90 minutes'`;
r = await tick(new Date("2026-12-17T11:35:00Z"));
assert(r.log.some((l) => l.includes('push "meal": sent 1')), "meal reminder pushed");

// Gone subscriptions are cleaned up.
const gone = Deno.serve({ port: 54501, onListen() {}, ...tls }, () => new Response(null, { status: 410 }));
await sql`update push_subscriptions set endpoint = 'https://127.0.0.1:54501/x'`;
await sql`update settings set sent = '{}'::jsonb where id = 1`;
r = await tick(new Date("2026-12-17T06:20:00Z"));
const [{ n }] = await sql`select count(*)::int as n from push_subscriptions`;
assert(n === 0, "subscription removed after 410 Gone");

await server.shutdown();
await gone.shutdown();
await sql.end();
console.log("\nscheduler tests passed");
