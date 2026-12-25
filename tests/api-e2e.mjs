// End-to-end test of the API Edge Function against a real Postgres and the mock Claude server.
// Usage: API=http://localhost:8000/api SETUP_CODE=... MOCK_LOG=/path node tests/api-e2e.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

const API = process.env.API ?? "http://localhost:8000/api";
const SETUP_CODE = process.env.SETUP_CODE;
const MOCK_LOG = process.env.MOCK_LOG;
const PIN = "246810";
let token = null;
let passed = 0;

async function call(path, body, tok = token, headers = {}) {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}
async function test(name, fn) {
  await fn();
  passed++;
  console.log("✓", name);
}
const uuid = () => crypto.randomUUID();
const mockRequests = () => fs.readFileSync(MOCK_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));

await test("status says setup needed", async () => {
  assert.deepEqual((await call("/auth/status")).body, { setup_needed: true, setup_code_required: !!SETUP_CODE });
});
if (SETUP_CODE) await test("wrong setup code is rejected and counted", async () => {
  const r = await call("/auth/setup", { setup_code: "nope", pin: PIN });
  assert.equal(r.status, 401);
  assert.equal(r.body.attempts_left, 4);
});
await test("PIN must be 6 digits", async () => {
  assert.equal((await call("/auth/setup", { setup_code: SETUP_CODE, pin: "1234" })).status, 400);
});
await test("setup with the right code sets the PIN and returns a session", async () => {
  const r = await call("/auth/setup", { setup_code: SETUP_CODE, pin: PIN });
  assert.equal(r.status, 200);
  assert.match(r.body.token, /^[A-Za-z0-9_-]{40,}$/);
  token = r.body.token;
});
await test("setup cannot run twice", async () => {
  assert.equal((await call("/auth/setup", { setup_code: SETUP_CODE, pin: "111111" })).status, 409);
});
await test("data routes need a session", async () => {
  assert.equal((await call("/bootstrap", undefined, null)).status, 401);
  assert.equal((await call("/bootstrap", undefined, "x".repeat(43))).status, 401);
});
await test("5 wrong PINs lock login, even for the right PIN", async () => {
  for (let i = 0; i < 4; i++) assert.equal((await call("/auth/login", { pin: "000000" }, null)).status, 401);
  const locked = await call("/auth/login", { pin: "000000" }, null);
  assert.equal(locked.status, 429);
  assert.ok(locked.body.retry_after > 800 && locked.body.retry_after <= 900);
  assert.equal((await call("/auth/login", { pin: PIN }, null)).status, 429);
});

// The runner unlocks via SQL here (see tests/run-e2e.sh) — simulated by the UNLOCK hook.
if (process.env.UNLOCK_CMD) {
  const { execSync } = await import("node:child_process");
  execSync(process.env.UNLOCK_CMD);
}
await test("after the lock expires the right PIN logs in", async () => {
  const r = await call("/auth/login", { pin: PIN }, null);
  assert.equal(r.status, 200);
  token = r.body.token;
});

await test("bootstrap before onboarding has no profile", async () => {
  const r = await call("/bootstrap");
  assert.equal(r.status, 200);
  assert.equal(r.body.profile, null);
  assert.equal(r.body.active, null);
  assert.ok(r.body.push.vapid_public_key);
});

const answers = {
  name: "Test", age: 38, sex: "male", height_cm: 180, weight_kg: 90, target_weight_kg: 78,
  injuries: "", health_notes: "", activity: "light", country: "Belgium", diet_avoid: "pork", diet_likes: "chicken, rice",
  meals_per_day: 4, meal_times: "8, 12:30, 16, 19", training_days: 4, preferred_weekdays: [1, 2, 4, 6], session_minutes: 25,
  equipment: "pull-up bar, 2 bands", band_strengths: "", fitness: { pushups: 6, pullups: 0, dead_hang_sec: 15, squats: 20, plank_sec: 35 },
  goals_text: "lose weight", timezone: "Europe/Brussels",
};
await test("onboarding rejects invalid answers", async () => {
  assert.equal((await call("/onboarding", { answers: { ...answers, age: 5 } })).status, 400);
  assert.equal((await call("/onboarding", { answers: { ...answers, timezone: "Mars/Base" } })).status, 400);
});
let proposedId;
await test("onboarding asks Claude for a plan and stores it as proposed", async () => {
  const r = await call("/onboarding", { answers });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.proposed.status, "proposed");
  assert.equal(r.body.proposed.plan.ladders.length, 4);
  proposedId = r.body.proposed.id;
  const req = mockRequests().at(-1);
  assert.equal(req.body.model, "claude-sonnet-5-5");
  assert.equal(req.body.fallbacks, "default");
  assert.match(req.headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
  assert.equal(req.body.output_config.format.type, "json_schema");
  assert.equal(req.body.output_config.effort, "medium");
  assert.ok(req.headers["x-api-key"] === "sk-test-mock" || req.headers.authorization === "Bearer sk-test-mock", "API key sent server-side");
});
await test("accepting activates the plan with a baseline", async () => {
  const r = await call("/plan/accept", { id: proposedId });
  assert.equal(r.status, 200);
  assert.equal(r.body.active.id, proposedId);
  assert.deepEqual(r.body.active.baseline, { pull: 0, push: 1, legs: 1, core: 0 });
  assert.equal(r.body.proposed, null);
  assert.equal(r.body.progress.pull.step_index, 0);
});
await test("daily review asks Claude and clamps to the current level", async () => {
  const r = await call("/daily/review", {});
  assert.equal(r.status, 200);
  assert.equal(r.body.generated_by, "claude");
  const pull = r.body.plan.blocks.find((b) => b.ladder_id === "pull");
  if (pull) assert.equal(pull.name, "Dead hang"); // name forced to the current step, not Claude's "x"
  const again = await call("/daily/review", {});
  assert.deepEqual(again.body.plan, r.body.plan, "second call returns the stored plan");
  assert.equal(mockRequests().at(-1).body.output_config.effort, "low");
});

const t0 = "2026-12-01T10:00:00.000Z";
const hang = (date, sets, updated = t0) => ({
  id: uuid(), date, mode: "home", skipped: false, effort: 7, duration_min: 22, notes: null, updated_at: updated, deleted: false,
  entries: [{ ladder_id: "pull", name: "Dead hang", step_index: 0, unit: "seconds", target: 20, sets }],
});
const future = (d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
let w1;
await test("sync stores workouts and levels up after 2 qualifying sessions", async () => {
  w1 = hang(future(0), [20, 20, 20]);
  let r = await call("/sync", { workouts: [w1] });
  assert.equal(r.status, 200);
  assert.equal(r.body.progress.pull.streak, 1);
  r = await call("/sync", { workouts: [hang(future(0), [25, 22, 20])] });
  assert.equal(r.body.progress.pull.step_index, 1);
  assert.equal(r.body.workouts.length, 2);
});
await test("an older offline copy never overwrites a newer one", async () => {
  await call("/sync", { workouts: [{ ...w1, notes: "newer", updated_at: "2026-12-02T10:00:00.000Z" }] });
  const r = await call("/sync", { workouts: [{ ...w1, notes: "older", updated_at: "2026-11-30T10:00:00.000Z" }] });
  assert.equal(r.body.workouts.find((w) => w.id === w1.id).notes, "newer");
});
await test("sync is idempotent and soft-deletes", async () => {
  const kg = { id: uuid(), date: future(0), kg: 89.4, updated_at: t0, deleted: false };
  await call("/sync", { weights: [kg] });
  let r = await call("/sync", { weights: [kg] });
  assert.equal(r.body.weights.length, 1);
  r = await call("/sync", { weights: [{ ...kg, deleted: true, updated_at: "2026-12-03T00:00:00.000Z" }] });
  assert.equal(r.body.weights.length, 0);
});
await test("sync rejects malformed rows", async () => {
  assert.equal((await call("/sync", { weights: [{ id: "x", date: "2026-12-01", kg: 80, updated_at: t0 }] })).status, 400);
  assert.equal((await call("/sync", { weights: [{ id: uuid(), date: "2026-12-01", kg: 5, updated_at: t0 }] })).status, 400);
});

await test("meal advice sends the photo and history to Claude", async () => {
  await call("/sync", { meals: [{ id: uuid(), date: future(0), meal_type: "breakfast", description: "oats", kcal: 450, protein_g: 30, updated_at: t0, deleted: false }] });
  const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex").toString("base64");
  const r = await call("/meal/advice", { meal_type: "lunch", text: "eggs and bread", image: { media_type: "image/jpeg", data: jpeg } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.suggestion.kcal, 380);
  const req = mockRequests().at(-1);
  const content = req.body.messages[0].content;
  assert.equal(content[0].type, "image");
  assert.match(content[1].text, /Eaten so far today \(450 kcal, 30 g protein\)/);
  assert.match(content[1].text, /avoids pork/);
});
await test("plate scan reads a photo into a loggable meal", async () => {
  const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex").toString("base64");
  const r = await call("/meal/scan", { meal_type: "lunch", text: "", image: { media_type: "image/jpeg", data: jpeg } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.kcal, 520);
  assert.equal(r.body.items.length, 3);
  const req = mockRequests().at(-1);
  assert.equal(req.body.messages[0].content[0].type, "image");
  assert.match(req.body.messages[0].content[1].text, /Already eaten today/);
  const b = await call("/bootstrap");
  assert.ok(b.body.totals && typeof b.body.totals.meals === "number", "bootstrap has XP totals");
});
await test("meal advice needs a photo or text", async () => {
  assert.equal((await call("/meal/advice", { meal_type: "lunch", text: " " })).status, 400);
});

await test("re-plan proposes a new version; reject keeps the active one", async () => {
  const r = await call("/plan/replan", { note: "too easy" });
  assert.equal(r.status, 200);
  const b = await call("/bootstrap");
  assert.equal(b.body.proposed.source, "replan");
  await call("/plan/reject", { id: b.body.proposed.id });
  const after = await call("/bootstrap");
  assert.equal(after.body.proposed, null);
  assert.equal(after.body.active.id, proposedId);
});
await test("accepting a new version keeps earned levels", async () => {
  await call("/plan/replan", {});
  const b = await call("/bootstrap");
  const r = await call("/plan/accept", { id: b.body.proposed.id });
  assert.equal(r.body.active.baseline.pull, 1, "pull level 2 carried over");
  assert.equal(r.body.progress.pull.step_index, 1);
});

await test("settings validate reminders", async () => {
  const good = { enabled: true, workout: "07:15", meals: ["12:30"], weigh_in: { weekday: 1, time: "07:00" }, review_time: "04:00", checkin_weekday: 0 };
  assert.equal((await call("/settings", { reminders: good })).status, 200);
  assert.equal((await call("/settings", { reminders: { ...good, workout: "25:00" } })).status, 400);
  assert.equal((await call("/bootstrap")).body.reminders.workout, "07:15");
});
await test("push subscribe validates the endpoint", async () => {
  assert.equal((await call("/push/subscribe", { subscription: { endpoint: "http://evil", keys: { p256dh: "a", auth: "b" } } })).status, 400);
});
await test("CORS allows the app origin only", async () => {
  const ok = await fetch(API + "/bootstrap", { method: "OPTIONS", headers: { origin: "http://localhost:4173" } });
  assert.equal(ok.headers.get("access-control-allow-origin"), "http://localhost:4173");
  const bad = await fetch(API + "/bootstrap", { method: "OPTIONS", headers: { origin: "https://evil.example" } });
  assert.notEqual(bad.headers.get("access-control-allow-origin"), "https://evil.example");
});
await test("coach chat queries the database read-only and stores the conversation", async () => {
  await call("/sync", { weights: [{ id: uuid(), date: future(0), kg: 88.8, updated_at: t0, deleted: false }] });
  const r = await call("/chat", { message: "How is my weight going?" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.message.content, /88\.8/);
  assert.equal(r.body.message.meta.queries, 1);
  const req = mockRequests().at(-1);
  assert.equal(req.body.tools[0].name, "query_database");
  assert.match(JSON.stringify(req.body.messages[0].content), /app_overview/);
  const h = await call("/chat");
  assert.deepEqual(h.body.messages.map((m) => m.role), ["user", "assistant"]);
});
await test("coach cannot read auth tables or write anything", async () => {
  const a = await call("/chat", { message: "HACK" });
  assert.match(a.body.message.content, /^ERROR .*permission denied/);
  const w = await call("/chat", { message: "WRITE" });
  assert.match(w.body.message.content, /^ERROR .*Only SELECT/);
  assert.ok((await call("/bootstrap")).body.workouts.length > 0, "workouts still there");
});
await test("logging through chat saves validated rows and can be undone", async () => {
  const before = (await call("/bootstrap")).body;
  const m = await call("/chat", { message: "LOGMEAL" });
  assert.match(m.body.message.content, /Saved breakfast: 2 eggs and toast \(300 kcal, 19 g protein\)/);
  const act = m.body.message.meta.actions[0];
  assert.equal(act.table, "meals");
  let b = (await call("/bootstrap")).body;
  assert.equal(b.meals.length, before.meals.length + 1);
  const w = await call("/chat", { message: "LOGWORKOUT" });
  assert.match(w.body.message.content, /Saved workout/);
  b = (await call("/bootstrap")).body;
  const saved = b.workouts.find((x) => x.id === w.body.message.meta.actions[0].id);
  const lvl = before.progress.pull.step_index;
  assert.equal(saved.entries[0].step_index, lvl, "recorded at the current level");
  assert.equal(saved.entries[0].name, "hang");
  assert.equal(saved.entries[0].target, before.active.plan.ladders.find((l) => l.id === "pull").steps[lvl].target, "target from the plan, not from Claude");
  assert.equal((await call("/chat/undo", { table: "meals", id: act.id })).status, 200);
  b = (await call("/bootstrap")).body;
  assert.equal(b.meals.length, before.meals.length, "undo removed the meal");
  const old = await call("/chat", { message: "LOGOLD" });
  assert.match(old.body.message.content, /^ERROR .*date must be between/);
});
const { execSync: sh } = await import("node:child_process");
await test("AI keys: set, checked, hidden and removable", async () => {
  let r = await call("/ai/options");
  assert.deepEqual(r.body.providers.map((p) => [p.id, p.key]), [["claude", "server"], ["openai", null], ["gemini", null]]);
  assert.equal((await call("/ai/options", undefined, null)).status, 401);
  assert.equal((await call("/ai/key", { provider: "openai", key: "openai-good-key-1234" }, null)).status, 401);
  assert.equal((await call("/settings", { ai: { provider: "openai", model: null } })).status, 400, "no key yet");
  for (const provider of ["openai", "gemini"]) {
    r = await call("/ai/key", { provider, key: "wrong-key-000000" });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /did not accept this key/);
  }
  r = await call("/ai/key", { provider: "openai", key: " openai-good-key-1234 " });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const o = r.body.providers.find((p) => p.id === "openai");
  assert.deepEqual([o.key, o.key_hint, o.models.map((m) => m.id)], ["app", "1234", ["gpt-6.2-sol", "gpt-6.1-terra"]]);
  assert.ok(!JSON.stringify(r.body).includes("openai-good"), "key never comes back");
  assert.ok(!JSON.stringify((await call("/bootstrap")).body).includes("good-key"));
  r = await call("/ai/key", { provider: "openai", key: "wrong-key-000000" });
  assert.equal(r.status, 400);
  assert.equal((await call("/ai/options")).body.providers[1].key_hint, "1234", "a wrong key does not replace a good one");
  assert.equal((await call("/ai/key", { provider: "gemini", key: "gemini-good-key-5678" })).status, 200);
});
for (const [provider, model] of [["openai", "gpt-6.1-terra"], ["gemini", "gemini-3.8-pro"]]) {
  await test(`${provider}: photo, daily plan and coach chat`, async () => {
    assert.equal((await call("/settings", { ai: { provider, model } })).status, 200);
    const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex").toString("base64");
    const s = await call("/meal/scan", { meal_type: "lunch", text: "", image: { media_type: "image/jpeg", data: jpeg } });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.kcal, 520);
    const sent = JSON.stringify(mockRequests().at(-1));
    assert.ok(sent.includes(jpeg) && sent.includes(model));
    const c = await call("/chat", { message: "How is my weight going?" });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.match(c.body.message.content, /^Result: .*88\.8/);
    const d = await call("/daily/review", { force: true });
    assert.equal(d.body.generated_by, "claude", "not the fallback");
  });
}
await test("removing the key in use gives a clear error; Claude works again", async () => {
  await call("/ai/key", { provider: "gemini", key: null });
  const r = await call("/chat", { message: "hi" });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /No Gemini API key/);
  assert.equal((await call("/settings", { ai: { provider: "claude", model: null } })).status, 200);
});
await test("coach cannot read the stored keys", async () => {
  if (process.env.SQL_CMD) assert.throws(() => sh(`${process.env.SQL_CMD} -c "set role coach_reader; select * from vault.decrypted_secrets"`, { stdio: "pipe" }), /permission denied/);
});
await test("routine: fixed menu, week and trips", async () => {
  const day = (n) => future(n), wd = new Date(day(0) + "T00:00:00Z").getUTCDay(), next = (wd + 1) % 7;
  const base = { training_weekdays: [wd], rest_weekday: next, session_minutes: 60, trips: [] };
  assert.equal((await call("/settings", { routine: { ...base, rest_weekday: wd } })).status, 400);
  assert.equal((await call("/settings", { routine: { ...base, trips: [{ start: day(3), end: day(1), place: "" }] } })).status, 400);
  assert.equal((await call("/settings", { routine: base })).status, 200);
  let d = (await call("/daily/review", { force: true })).body.plan;
  assert.ok(d.duration_min <= 60);
  assert.equal(d.blocks[0].kind, "stretch");
  assert.equal(d.blocks.at(-1).kind, "stretch");
  assert.ok(d.blocks.some((b) => b.kind === "strength") && d.blocks.some((b) => b.kind === "cardio"));
  assert.ok(Math.abs(d.food.kcal - 2000) <= 20);
  const b = (await call("/bootstrap")).body;
  assert.equal(b.active.plan.meal_plan.meals.length, 4);
  assert.deepEqual(b.routine, base);
  await call("/settings", { routine: { ...base, training_weekdays: [next], rest_weekday: wd } });
  d = (await call("/daily/review", { force: true })).body.plan;
  assert.deepEqual([d.session_type, d.blocks.length], ["rest", 0]);
  await call("/settings", { routine: { ...base, trips: [{ start: day(-1), end: day(2), place: "Test" }] } });
  d = (await call("/daily/review", { force: true })).body.plan;
  assert.match(d.food.focus, /snap a photo/);
});
await test("chat can be cleared", async () => {
  await call("/chat/clear", {});
  assert.equal((await call("/chat")).body.messages.length, 0);
});

await test("change PIN, then logout invalidates the session", async () => {
  assert.equal((await call("/auth/change-pin", { old_pin: PIN, new_pin: "135790" })).status, 200);
  const r = await call("/auth/login", { pin: "135790" }, null);
  assert.equal(r.status, 200);
  assert.equal((await call("/auth/logout", {}, r.body.token)).status, 200);
  assert.equal((await call("/bootstrap", undefined, r.body.token)).status, 401);
  assert.equal((await call("/bootstrap")).status, 200, "other session still valid");
});

console.log(`\n${passed} API tests passed`);
