// Full UI walk-through in a phone-sized browser against the local API + mock Claude.
// Usage: APP=http://localhost:4173 SETUP_CODE=... SHOTS=/dir node tests/ui-e2e.mjs
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
const require = createRequire(import.meta.url + "/../");
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");

const APP = process.env.APP ?? "http://localhost:4173";
const SHOTS = process.env.SHOTS;
const PIN = "246810";
const errors = [];
let step = 0;

const browser = await chromium.launch();
process.on("unhandledRejection", async (e) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/FAIL.png` }).catch(() => {});
  console.error(e);
  process.exit(1);
});
const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "allow", timezoneId: "Europe/Brussels" });
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text()) && errors.push("console: " + m.text()));

async function shot(name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${String(++step).padStart(2, "0")}-${name}.png` });
}
function ok(msg) {
  console.log("✓", msg);
}
const typePin = async (pin) => {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
};

await page.goto(APP);
await page.getByText("Choose a 6-digit PIN").waitFor();
await page.getByLabel("Setup code").fill(process.env.SETUP_CODE);
await shot("setup");
await typePin(PIN);
await page.getByText("Enter the PIN again").waitFor();
await typePin(PIN);
await page.getByText("Let's set you up").waitFor();
ok("first-time PIN setup");

// Onboarding
await page.getByLabel("Height (cm)").fill("180");
await page.getByLabel("Weight now (kg)").fill("90");
await page.getByLabel("Target weight (kg)").fill("78");
await shot("onboarding-1");
await page.getByRole("button", { name: "Continue" }).click();
await page.getByLabel(/Injuries or pain/).fill("Old left knee sprain");
await page.getByRole("button", { name: "Continue" }).click();
await page.getByLabel("Country where you buy food").fill("Belgium");
await page.getByLabel(/Foods you don't eat/).fill("pork");
await page.getByRole("button", { name: "Continue" }).click();
await page.getByText("How much can you do right now?").waitFor();
await page.getByLabel("Push-ups in a row").fill("6");
await shot("onboarding-fitness");
await page.getByRole("button", { name: "Continue" }).click();
await page.getByRole("button", { name: "Continue" }).click();
await page.getByRole("button", { name: "Create my plan" }).click();
await page.getByText("Your plan", { exact: true }).waitFor({ timeout: 60_000 });
ok("onboarding → Claude plan proposed");
await shot("plan-review");
await page.getByRole("button", { name: "Pull-up ladder" }).click();
await page.getByText("travel: Towel door hang").waitFor();
await page.getByRole("button", { name: "Accept plan" }).click();
await page.getByRole("dialog", { name: "Before you start" }).waitFor();
await shot("disclaimer");
await page.getByRole("button", { name: "I understand" }).click();
ok("plan accepted, disclaimer shown once");

// Today
await page.getByRole("heading", { name: "Today" }).waitFor();
await page.getByText("From Claude's daily review").waitFor({ timeout: 30_000 });
await shot("today");
ok("Today shows Claude's daily plan");
await page.getByRole("button", { name: "No equipment" }).click();
await page.getByText("Towel door hang").first().waitFor();
await shot("today-travel");
ok("No-equipment switch shows travel versions");
await page.getByRole("button", { name: "Home" }).click();
// Timed session: start, watch a countdown tick, go through every set, save.
await page.getByRole("button", { name: "Start timed session" }).click();
await page.getByText(/^Planned$/).waitFor();
await shot("session-start");
await page.getByRole("button", { name: "Start session" }).click();
const timer = page.getByRole("timer");
const t1 = await timer.innerText();
await page.waitForTimeout(2200);
if ((await timer.innerText()) === t1) throw new Error("warm-up countdown did not move");
await page.getByRole("button", { name: "Skip warm-up" }).click();
await page.getByText(/set 1 of/).waitFor();
await shot("session-hold");
for (let i = 0; i < 30; i++) {
  if (await page.getByRole("heading", { name: /Session done/ }).isVisible()) break;
  const done = page.getByRole("button", { name: "Done ✓" });
  const stop = page.getByRole("button", { name: /Stop early/ });
  const skipRest = page.getByRole("button", { name: "Skip rest" });
  const finish = page.getByRole("button", { name: "Finish" });
  if (await done.isVisible()) {
    if (i === 3) await shot("session-reps");
    await done.click();
  } else if (await stop.isVisible()) {
    await page.waitForTimeout(1100);
    await stop.click();
  } else if (await skipRest.isVisible()) {
    if (i === 1) await shot("session-rest");
    await skipRest.click();
  } else if (await finish.isVisible()) await finish.click();
  await page.waitForTimeout(150);
}
await page.getByRole("heading", { name: /Session done/ }).waitFor();
await shot("session-done");
await page.getByRole("button", { name: "Save workout" }).click();
await page.getByRole("heading", { name: "Today" }).waitFor();
await page.getByText(/of 4 done/).waitFor();
const sets = execSync(`psql -tA -h 127.0.0.1 -p 54329 -U postgres -d fitness -c "select sum(jsonb_array_length(e->'sets')) from workouts, jsonb_array_elements(entries) e where not deleted"`).toString().trim();
if (Number(sets) < 8) throw new Error("expected the timed session's sets to be saved, got " + sets);
ok(`timed session: countdowns, rests, ${sets} sets saved`);

// Manual logging still works.
await page.getByRole("button", { name: /Edit logged sets|Log sets without the timer/ }).click();
await page.getByRole("dialog", { name: "Log workout" }).waitFor();
await shot("logger");
await page.getByRole("button", { name: "Save workout" }).click();
await page.getByText(/of 4 done/).waitFor();
ok("manual set logging");
await shot("today-done");

// Food
await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Food" }).click();
await page.getByRole("heading", { name: "What should I eat now?" }).waitFor();
await page.getByRole("button", { name: "Lunch" }).click();
const photo = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 300 } }); // any real image works
await page.locator('input[type="file"]').setInputFiles({ name: "food.png", mimeType: "image/png", buffer: photo });
await page.getByAltText("Your food").waitFor();
await page.getByLabel("What do you have?").fill("eggs, bread, apple");
await page.getByRole("button", { name: "Ask Claude" }).click();
await page.getByText("Eggs on toast + apple").or(page.getByText("Save what I ate")).first().waitFor({ timeout: 30_000 });
await shot("food-advice");
await page.getByRole("button", { name: "Save what I ate" }).click();
await page.getByText(/2 Eggs, 60 g Wholegrain bread/).waitFor();
ok("meal advice with photo → saved to history");
const last = execSync(`tail -1 ${process.env.MOCK_LOG}`).toString();
if (!last.includes('"type":"image"')) throw new Error("photo was not sent to Claude");
ok("photo reached Claude (resized JPEG)");

// Log weight, then go offline and log again
await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log" }).click();
await page.getByLabel("kg", { exact: true }).fill("89.2");
await page.getByRole("button", { name: "Save weight" }).click();
await page.getByText("89.2 kg").waitFor();
ok("weight logged online");

await ctx.setOffline(true);
await page.evaluate(() => window.dispatchEvent(new Event("offline")));
await page.getByText(/Offline\./).waitFor();
await page.reload(); // app shell must load from the service worker
await page.getByRole("heading", { name: "Log" }).waitFor();
ok("app reloads offline from the service worker");
await page.getByLabel("Date").fill(new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
await page.getByLabel("kg", { exact: true }).fill("89.6");
await page.getByRole("button", { name: "Save weight" }).click();
await page.getByText(/1 change will sync later/).waitFor();
await shot("offline");
await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Today" }).click();
await page.getByRole("heading", { name: "Today" }).waitFor();
ok("offline: logging queued, today's workout still visible");
await ctx.setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event("online")));
await page.waitForFunction(() => !document.body.innerText.includes("will sync later"), null, { timeout: 15_000 });
const n = execSync(`psql -tA -h 127.0.0.1 -p 54329 -U postgres -d fitness -c "select count(*) from body_weights where not deleted"`).toString().trim();
if (n !== "2") throw new Error(`expected 2 weights on server, got ${n}`);
ok("back online: queued change synced to the server");

// Progress + Settings
await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Progress" }).click();
await page.getByText("Skill goals").waitFor();
await page.locator("canvas").waitFor();
await shot("progress");
ok("progress: weight chart, streaks, skill goals");
await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Coach" }).click();
await page.getByRole("button", { name: "What's my weight trend?" }).click();
await page.getByText("Checked your weigh-ins").waitFor({ timeout: 30_000 });
await page.getByText(/Result: 2 row\(s\)/).waitFor();
await shot("coach");
ok("coach chat: Claude queried the database and answered");
await page.getByLabel("Message Claude").fill("LOGMEAL");
await page.getByRole("button", { name: "Send" }).click();
await page.getByText(/^Saved: breakfast: 2 eggs and toast/).waitFor({ timeout: 30_000 });
await shot("coach-log");
await page.getByRole("button", { name: "Undo" }).click();
await page.getByText(/^Removed: breakfast/).waitFor();
ok("logging a meal through chat, then Undo");
await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
await page.getByRole("heading", { name: "Reminders" }).waitFor();
const saved = page.waitForResponse((r) => r.url().endsWith("/settings") && r.request().method() === "POST");
await page.getByLabel("Workout").fill("07:30");
if (!(await saved).ok()) throw new Error("saving reminders failed");
const wt = execSync(`psql -tA -h 127.0.0.1 -p 54329 -U postgres -d fitness -c "select reminders->>'workout' from settings"`).toString().trim();
if (wt !== "07:30") throw new Error("reminder not stored: " + wt);
await shot("settings");
ok("reminder time saved");

// Log out and back in
await page.getByRole("button", { name: "Log out", exact: true }).click();
await page.getByText("Enter your PIN").waitFor();
await typePin("111111");
await page.getByText(/Wrong PIN\. 4 tries left/).waitFor();
await typePin(PIN);
await page.getByRole("heading", { name: "Today" }).waitFor();
ok("logout, wrong PIN warning, login");

await browser.close();
if (errors.length) {
  console.error("Browser errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("\nUI walk-through passed");
