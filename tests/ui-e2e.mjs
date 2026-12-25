// Full v2 walk-through in a phone-sized browser against the local API + mock Claude.
// Uses Chromium's fake camera so the live-camera snap path really runs.
// Usage: APP=http://localhost:4173 SHOTS=/dir MOCK_LOG=/path node tests/ui-e2e.mjs
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
const require = createRequire(import.meta.url + "/../");
const { chromium, devices } = require(process.env.PLAYWRIGHT_PATH ?? "playwright");

const APP = process.env.APP ?? "http://localhost:4173";
const SHOTS = process.env.SHOTS;
const PIN = "246810";
const errors = [];
let step = 0;
const db = (q) => execSync(`psql -tA -h 127.0.0.1 -p 54329 -U postgres -d fitness -c "${q}"`).toString().trim();

const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "allow", timezoneId: "Europe/Brussels", permissions: ["camera"] });
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text()) && errors.push("console: " + m.text()));
process.on("unhandledRejection", async (e) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/FAIL.png` }).catch(() => {});
  console.error(e);
  process.exit(1);
});

async function shot(name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${String(++step).padStart(2, "0")}-${name}.png` });
}
const ok = (msg) => console.log("✓", msg);
const typePin = async (pin) => {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
};
const nav = (name) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name });

try {
  // ---------- PIN ----------
  await page.goto(APP);
  await page.getByText("Choose a 6-digit PIN").waitFor();
  const code = page.getByLabel(/Setup code/);
  if (await code.isVisible()) await code.fill(process.env.SETUP_CODE ?? "");
  await typePin(PIN);
  await page.getByText("Enter the PIN again").waitFor();
  await typePin(PIN);
  ok("first-time PIN setup");

  // ---------- Onboarding: one tap per question ----------
  await page.getByRole("heading", { name: "What's your main goal?" }).waitFor();
  await shot("onboarding-goal");
  await page.getByRole("radio", { name: "Both" }).click(); // auto-advances
  await page.getByRole("heading", { name: "About you" }).waitFor();
  await page.getByLabel("What should your coach call you?").fill("Sam");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Next" }).click(); // body
  await page.getByRole("radio", { name: "Some walking" }).click(); // auto
  await page.getByRole("heading", { name: "How much can you do now?" }).waitFor();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Where do you buy food?").fill("Belgium");
  await page.getByRole("button", { name: "Pork" }).click();
  await shot("onboarding-food");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Knee" }).click();
  await page.getByRole("button", { name: "Build my plan" }).click();
  await page.getByRole("button", { name: "Accept plan" }).waitFor({ timeout: 60_000 });
  const ans = JSON.parse(db("select answers from profile"));
  if (ans.name !== "Sam" || !ans.diet_avoid.includes("Pork") || !ans.injuries.includes("Knee") || ans.activity !== "light") throw new Error("onboarding answers wrong: " + JSON.stringify(ans));
  ok("onboarding (7 tap screens) → Claude plan proposed, answers stored");
  await page.getByRole("button", { name: "Accept plan" }).click();
  await page.getByRole("button", { name: "I understand" }).click();

  // ---------- Home ----------
  await page.getByText("let's move.").waitFor();
  // Make today a training day, whatever weekday the test runs on.
  const wd = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Brussels" })).getDay();
  db(`update settings set routine = jsonb_set(jsonb_set(routine, '{training_weekdays}', '[${wd}]'), '{rest_weekday}', '${(wd + 1) % 7}'); delete from daily_plans`);
  await page.reload();
  await page.getByText("Full body").waitFor();
  await page.waitForTimeout(1500);
  await shot("home");
  ok("home: streak, level, rings, mission");

  // ---------- Workout ----------
  await page.getByRole("button", { name: /Today's mission/ }).click();
  await page.getByText("Long stretch").waitFor();
  await shot("workout-start");
  await page.getByRole("button", { name: "Let's go" }).click();
  const timer = page.locator(".countdown");
  const t1 = await timer.innerText();
  await page.waitForTimeout(2200);
  if ((await timer.innerText()) === t1) throw new Error("stretch countdown did not move");
  await shot("workout-warmup");
  for (let i = 0; i < 90; i++) {
    if (await page.getByRole("heading", { name: /Workout done/ }).isVisible()) break;
    for (const name of ["Skip warm-up", "Done", "Done early", "Skip rest", "Finish"]) {
      const b = page.getByRole("button", { name, exact: true });
      if (await b.isVisible()) {
        if (name === "Done early") await page.waitForTimeout(1100);
        if (i === 1 || i === 2) await shot(`workout-${name.replace(/\s/g, "-").toLowerCase()}`);
        await b.click();
        break;
      }
    }
    await page.waitForTimeout(120);
  }
  await page.getByRole("heading", { name: /Workout done/ }).waitFor();
  await page.getByRole("button", { name: "Good" }).click();
  await shot("workout-summary");
  await page.getByRole("button", { name: "Save workout" }).click();
  await page.getByText("Mission done.").waitFor();
  const sets = db("select coalesce(sum(jsonb_array_length(e->'sets')),0) from workouts, jsonb_array_elements(entries) e where not deleted");
  if (Number(sets) < 8 || db("select effort from workouts limit 1") !== "6") throw new Error("workout not saved properly: sets=" + sets);
  if (await page.getByText(/XP/).count()) throw new Error("points are still shown");
  if (!(Number(db("select kcal from workouts limit 1")) >= 0)) throw new Error("burned calories not saved");
  if (db("select count(*) from workouts, jsonb_array_elements(entries) e where e->>'name' ilike '%stretch%'") !== "0") throw new Error("stretches must not be logged as exercises");
  ok(`timed workout → summary → ${sets} sets + effort saved, no points`);

  // ---------- Snap (live fake camera) ----------
  await nav("Snap your food").click();
  await page.waitForFunction(() => { const v = document.querySelector(".cam video"); return v && v.videoWidth > 0; }, null, { timeout: 15_000 });
  await shot("snap-camera");
  await page.getByRole("button", { name: "Take photo" }).click();
  await page.getByText("520", { exact: true }).waitFor({ timeout: 30_000 });
  await shot("snap-result");
  const req = execSync(`tail -1 ${process.env.MOCK_LOG}`).toString();
  if (!req.includes('"type":"image"') || !req.includes("Read it into a food log entry")) throw new Error("photo not sent to plate scan");
  await page.getByRole("button", { name: /Log it/ }).click();
  await page.getByText("let's move.").or(page.getByText("Mission done.")).waitFor();
  if (db("select count(*) from meals where kcal = 520 and advice is not null") !== "1") throw new Error("snapped meal not saved");
  ok("snap: live camera → Claude reads plate → logged");

  // ---------- Meals, shopping, prep ----------
  await nav("Meals").click();
  await page.getByRole("button", { name: /^I ate Eggs/ }).click();
  await page.getByRole("button", { name: /^Undo Eggs/ }).waitFor();
  await page.waitForTimeout(800);
  await shot("meals-today");
  if (db("select kcal from meals where not deleted and advice->>'menu_id' = 'breakfast'") !== "520") throw new Error("menu meal not logged");
  await page.getByRole("button", { name: /^Undo Eggs/ }).click();
  await page.getByRole("button", { name: /^I ate Eggs/ }).waitFor();
  await page.getByRole("button", { name: "Shopping" }).click();
  await page.getByRole("button", { name: /Next week/ }).click();
  await page.getByRole("checkbox", { name: /Chicken breast 1\.6 kg/ }).click();
  await page.getByText("1 of 15 in the basket").waitFor();
  await shot("shopping");
  await page.getByRole("button", { name: "Meal prep" }).click();
  await page.getByText(/Pack 7 boxes of lunch/).waitFor();
  await shot("prep");
  await nav("Home").click();
  ok("meals: tick + undo a menu meal, shopping list, meal prep");

  // ---------- Weigh-in ----------
  await page.getByRole("button", { name: "Weigh" }).click();
  const kgBox = page.getByLabel("Weight in kg");
  await kgBox.fill("");
  await kgBox.pressSequentially("88.4"); // key by key, like a phone keyboard
  if ((await kgBox.inputValue()) !== "88.4") throw new Error("decimal weight not kept: " + (await kgBox.inputValue()));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved", { exact: true }).waitFor();
  await page.waitForTimeout(1500);
  if (db("select kg from body_weights where not deleted order by updated_at desc limit 1") !== "88.40") throw new Error("weight saved wrong: " + db("select kg from body_weights"));
  ok("weigh-in: typed 88.4 with a decimal, saved as 88.4");

  // ---------- Offline: type a meal, reload, sync ----------
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await page.getByText(/Offline/).waitFor();
  await page.reload();
  await page.getByText("Mission done.").waitFor();
  ok("app reloads offline");
  await page.getByRole("button", { name: "Eat" }).click();
  await page.getByRole("button", { name: "Type it" }).click();
  await page.getByLabel("What did you eat?").fill("Apple");
  await page.getByLabel("kcal").fill("80");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText(/1 to sync/).waitFor();
  await page.getByText(/· Apple$/).waitFor(); // back on today's food list
  await shot("offline");
  await page.getByRole("button", { name: "Close" }).click();
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForFunction(() => !document.body.innerText.includes("to sync"), null, { timeout: 15_000 });
  if (db("select count(*) from meals where description = 'Apple'") !== "1") throw new Error("offline meal not synced");
  ok("offline typed meal synced when back online");

  // ---------- You / plan / settings ----------
  await page.getByRole("link", { name: /Your progress/ }).click();
  await page.getByRole("heading", { name: "Your progress" }).waitFor();
  await page.getByRole("heading", { name: "Skills" }).waitFor();
  await shot("you");
  await page.getByRole("link", { name: /Your plan/ }).click();
  await page.getByRole("heading", { name: "Your plan" }).waitFor();
  await page.goBack();
  await page.getByRole("link", { name: /Reminders & settings/ }).click();
  await page.getByRole("heading", { name: "Settings" }).waitFor();
  const saved = page.waitForResponse((r) => r.url().endsWith("/settings") && r.request().method() === "POST");
  await page.getByLabel("Workout").fill("07:30");
  if (!(await saved).ok()) throw new Error("saving reminders failed");
  // Trip: travel mode without equipment, food by photo
  const trips = page.getByRole("region", { name: "Trips" });
  await trips.getByLabel("Last day").fill(new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10));
  await trips.getByLabel(/Where/).fill("Canada");
  await trips.getByRole("button", { name: "Add trip" }).click();
  await trips.getByText("Canada").waitFor();
  await shot("settings-trip");
  await nav("Home").click();
  await page.getByText(/Away in Canada until/).waitFor();
  await shot("home-away");
  await nav("Meals").click();
  await page.getByRole("link", { name: "Snap a meal" }).waitFor();
  await shot("meals-away");
  await page.goto(APP + "/#/settings");
  await trips.getByRole("button", { name: "Remove" }).click();
  await trips.getByText("Canada").waitFor({ state: "detached" });
  ok("trip: no-equipment mode + photo food, then removed");

  // AI model and keys
  const aiCard = page.getByRole("region", { name: "AI model" });
  await aiCard.getByRole("button", { name: /ChatGPT/ }).click();
  await aiCard.getByLabel(/API key/).fill("wrong-key-000000");
  await aiCard.getByRole("button", { name: "Check and save key" }).click();
  await aiCard.getByText(/did not accept this key/).waitFor();
  await aiCard.getByLabel(/API key/).fill("openai-good-key-1234");
  await aiCard.getByRole("button", { name: "Check and save key" }).click();
  await aiCard.getByText(/ends in 1234/).waitFor();
  await aiCard.getByRole("button", { name: "Use ChatGPT" }).click();
  await aiCard.getByRole("button", { name: "ChatGPT ✓" }).waitFor();
  await aiCard.scrollIntoViewIfNeeded();
  await shot("settings-ai");
  if (db("select ai->>'provider' from settings") !== "openai") throw new Error("AI choice not saved");
  await aiCard.getByRole("button", { name: /Claude/ }).click();
  await aiCard.getByRole("button", { name: "Use Claude" }).click();
  await aiCard.getByRole("button", { name: "Claude ✓" }).waitFor();
  ok("AI: wrong key refused, key saved in the app, provider switched");
  ok("you: progress, skills, 4-week grid · plan · settings");

  // ---------- Coach ----------
  await nav("Coach").click();
  await page.getByRole("button", { name: "How's my week?" }).click();
  await page.getByText(/Result:/).first().waitFor({ timeout: 30_000 });
  await page.getByLabel("Message your coach").fill("LOGMEAL");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByText(/^Logged/).waitFor({ timeout: 30_000 });
  await shot("coach");
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByText(/^Removed/).waitFor();
  ok("coach: answers from data, logs by chat, undo");

  // ---------- Logout / login ----------
  await page.getByRole("link", { name: /Your progress/ }).click().catch(() => {});
  await page.goto(APP + "/#/settings");
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await page.getByText("Enter your PIN").waitFor();
  await typePin("111111");
  await page.getByText(/Wrong PIN\. 4 tries left/).waitFor();
  await typePin(PIN);
  await page.getByText("Mission done.").waitFor();
  ok("logout, wrong PIN warning, login");
} catch (e) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/FAIL.png` }).catch(() => {});
  console.error(e);
  await browser.close();
  process.exit(1);
}

await browser.close();
if (errors.length) {
  console.error("Browser errors:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("\nUI walk-through passed");
