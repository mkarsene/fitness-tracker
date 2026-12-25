// Local stand-in for the Anthropic, OpenAI (/openai) and Gemini (/gemini) APIs, for end-to-end tests without
// spending tokens. Point the Edge Functions at it with ANTHROPIC_BASE_URL.
// It records every request to MOCK_LOG (JSON lines) so tests can inspect them.
import http from "node:http";
import fs from "node:fs";

const PORT = Number(process.env.MOCK_PORT ?? 54400);
const LOG = process.env.MOCK_LOG ?? "/tmp/mock-anthropic.jsonl";
let invalidOnce = process.env.MOCK_INVALID_FIRST === "1";

const step = (name, sets, target, unit, travelName, cues = ["Brace your core", "Control the way down"]) => ({
  name, sets, target, unit, advance_after_sessions: 2, cues,
  travel: { name: travelName, sets, target, unit, cues: ["Same tempo as at home"] },
});

const PLAN = {
  plan: {
    summary: "Four short sessions a week built around pull, push, legs and core ladders, with a moderate calorie deficit.",
    goals: {
      target_weight_kg: 78, target_date: "2027-06-30", weekly_change_kg: -0.45,
      skills: [
        { id: "first-pullup", name: "First full pull-up", ladder_id: "pull", step_index: 4, description: "One strict pull-up from a dead hang." },
        { id: "pushups-20", name: "20 push-ups", ladder_id: "push", step_index: 4, description: "20 full push-ups in a row." },
        { id: "pistol", name: "Assisted pistol squat", ladder_id: "legs", step_index: 4, description: "Deep single-leg squat holding the band." },
        { id: "hollow-60", name: "60 s hollow hold", ladder_id: "core", step_index: 4, description: "Full hollow body hold for 60 seconds." },
      ],
    },
    targets: { kcal: 2100, protein_g: 150, carbs_g: 210, fat_g: 70, water_l: 2.5 },
    schedule: { training_weekdays: [0, 1, 2, 3, 4, 5, 6], session_minutes: 25, structure: "Warm-up 3 min, four ladder blocks, cool-down 2 min." },
    ladders: [
      { id: "pull", name: "Pull-up ladder", category: "pull", start_step: 0, steps: [
        step("Dead hang", 3, 20, "seconds", "Towel door hang"),
        step("Band-assisted pull-up (heavy band)", 3, 5, "reps", "Table row"),
        step("Band-assisted pull-up (light band)", 3, 5, "reps", "Table row, feet elevated"),
        step("Negative pull-up", 3, 4, "reps", "Towel door row, slow"),
        step("Full pull-up", 3, 3, "reps", "Table row, single arm assisted"),
        step("Pull-up", 3, 8, "reps", "Table row, feet elevated, pause"),
      ] },
      { id: "push", name: "Push-up ladder", category: "push", start_step: 1, steps: [
        step("Wall push-up", 3, 12, "reps", "Wall push-up"),
        step("Incline push-up (table)", 3, 10, "reps", "Incline push-up on bed"),
        step("Knee push-up", 3, 10, "reps", "Knee push-up"),
        step("Full push-up", 3, 8, "reps", "Full push-up"),
        step("Full push-up", 2, 20, "reps", "Full push-up"),
        step("Decline push-up", 3, 10, "reps", "Feet on bed push-up"),
      ] },
      { id: "legs", name: "Squat ladder", category: "legs", start_step: 1, steps: [
        step("Box squat to chair", 3, 12, "reps", "Box squat to bed"),
        step("Bodyweight squat", 3, 15, "reps", "Bodyweight squat"),
        step("Split squat", 3, 10, "reps", "Split squat"),
        step("Band-assisted pistol to box", 3, 6, "reps", "Pistol to bed, holding door frame"),
        step("Band-assisted pistol", 3, 6, "reps", "Pistol holding door frame"),
      ] },
      { id: "core", name: "Core ladder", category: "core", start_step: 0, steps: [
        step("Plank", 3, 30, "seconds", "Plank"),
        step("Tuck hollow hold", 3, 20, "seconds", "Tuck hollow hold"),
        step("One-leg hollow hold", 3, 25, "seconds", "One-leg hollow hold"),
        step("Hollow hold", 3, 30, "seconds", "Hollow hold"),
        step("Hollow hold", 2, 60, "seconds", "Hollow hold"),
      ] },
    ],
    meal_plan: {
      meals: [
        { meal_type: "breakfast", title: "Protein oats", items: [
          { food: "Oats", amount: "60 g", alternatives: ["up to 80 g wholegrain bread"] },
          { food: "Skyr or Greek yogurt 0%", amount: "200 g", alternatives: ["3 eggs"] },
          { food: "Berries", amount: "100 g", alternatives: ["1 apple"] } ], approx_kcal: 480, approx_protein_g: 35 },
        { meal_type: "lunch", title: "Chicken bowl", items: [
          { food: "Chicken breast", amount: "150 g", alternatives: ["1 can tuna (120 g drained)"] },
          { food: "Rice (cooked)", amount: "150 g", alternatives: ["200 g potatoes"] },
          { food: "Vegetables", amount: "200 g", alternatives: ["large salad"] } ], approx_kcal: 600, approx_protein_g: 45 },
        { meal_type: "dinner", title: "Fish and potatoes", items: [
          { food: "White fish or salmon", amount: "150 g", alternatives: ["150 g lean beef"] },
          { food: "Potatoes", amount: "250 g", alternatives: ["70 g dry pasta"] },
          { food: "Vegetables", amount: "250 g", alternatives: ["soup"] } ], approx_kcal: 650, approx_protein_g: 40 },
        { meal_type: "snack", title: "Protein snack", items: [
          { food: "Cottage cheese", amount: "150 g", alternatives: ["protein shake"] } ], approx_kcal: 200, approx_protein_g: 20 },
      ],
      guidelines: ["Protein at every meal", "Half your plate vegetables", "Water before each meal"],
    },
    safety_notes: ["Stop any exercise that causes sharp pain."],
  },
  change_summary: "First plan",
};

function daily(sys, body) {
  const userText = JSON.stringify(body.messages ?? body);
  const training = /Scheduled training today: yes/.test(userText);
  return {
    session_type: training ? "training" : "recovery",
    duration_min: training ? 24 : 10,
    note: training ? "You trained two days ago and it felt manageable, so today is a normal session." : "Rest day: easy mobility and a walk.",
    warmup: ["Arm circles 1 min", "10 squats"],
    blocks: training ? [
      { ladder_id: "pull", name: "x", sets: 3, target: 20, unit: "seconds", rest_sec: 60, cues: ["Shoulders down"], travel: { name: "y", sets: 3, target: 20, unit: "seconds", cues: [] } },
      { ladder_id: "push", name: "x", sets: 2, target: 10, unit: "reps", rest_sec: 60, cues: ["Body straight"], travel: { name: "y", sets: 2, target: 10, unit: "reps", cues: [] } },
      { ladder_id: "legs", name: "x", sets: 3, target: 15, unit: "reps", rest_sec: 60, cues: [], travel: { name: "y", sets: 3, target: 15, unit: "reps", cues: [] } },
      { ladder_id: "core", name: "x", sets: 3, target: 30, unit: "seconds", rest_sec: 45, cues: [], travel: { name: "y", sets: 3, target: 30, unit: "seconds", cues: [] } },
    ] : [],
    cooldown: ["Stretch 2 min"],
    food: { kcal: 2150, protein_g: 150, focus: "Get 40 g protein at lunch." },
    suggest_replan: false,
  };
}

const SCAN = {
  title: "Chicken, rice & salad",
  items: [
    { food: "Chicken breast", amount: "150 g", kcal: 250, protein_g: 46 },
    { food: "Rice", amount: "180 g", kcal: 230, protein_g: 5 },
    { food: "Salad", amount: "1 bowl", kcal: 40, protein_g: 2 },
  ],
  kcal: 520, protein_g: 53, tip: "Great protein. Keep dinner light.", confident: true,
};

const MEAL = {
  seen: "Two eggs, a slice of bread and an apple.",
  answer: "Have both eggs scrambled with the bread (about 60 g) and add the apple. Add 150 g skyr if you have it for extra protein.",
  suggestion: { title: "Eggs on toast + apple", items: [
    { food: "Eggs", amount: "2", kcal: 150, protein_g: 13 },
    { food: "Wholegrain bread", amount: "60 g", kcal: 150, protein_g: 6 },
    { food: "Apple", amount: "1 medium", kcal: 80, protein_g: 0 } ], kcal: 380, protein_g: 19 },
  remaining_after: { kcal: 1400, protein_g: 110 },
  rest_of_day: "Make lunch and dinner protein-heavy (chicken or fish) to close the protein gap.",
};

// Coach chat: first ask for a query, then answer using the tool result.
function coach(body, res) {
  const last = body.messages.at(-1);
  const results = Array.isArray(last.content) ? last.content.filter((b) => b.type === "tool_result") : [];
  const question = JSON.stringify(body.messages.at(-1).content);
  let content, stop = "end_turn";
  if (!results.length) {
    const log = question.includes("LOGMEAL") ? { name: "log_meal", input: { date: null, meal_type: "breakfast", description: "2 eggs and toast", kcal: 300, protein_g: 19 } }
      : question.includes("LOGWORKOUT") ? { name: "log_workout", input: { date: null, mode: "home", skipped: false, effort: 7, duration_min: 20, notes: null, entries: [{ ladder_id: "pull", name: "hang", unit: "seconds", sets: [99, 99, 99] }] } }
      : question.includes("LOGOLD") ? { name: "log_weight", input: { date: "2020-01-01", kg: 88 } }
      : null;
    if (log) {
      content = [{ type: "tool_use", id: "toolu_2", name: log.name, input: log.input }];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_mock", type: "message", role: "assistant", model: body.model, content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }));
      return;
    }
    const sql = question.includes("HACK") ? "select pin_hash from auth_pin"
      : question.includes("WRITE") ? "delete from workouts"
      : "select date, kg from body_weights where not deleted order by date";
    content = [{ type: "text", text: "Let me check." }, { type: "tool_use", id: "toolu_1", name: "query_database", input: { sql, purpose: "Checked your weigh-ins" } }];
    stop = "tool_use";
  } else {
    const r = results[0];
    content = [{ type: "text", text: `${r.is_error ? "ERROR " : ""}Result: ${String(r.content).slice(0, 300)}` }];
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "msg_mock", type: "message", role: "assistant", model: body.model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }));
}

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const answerFor = (sys, body) => (sys.includes("create or revise") ? PLAN : sys.includes("plan just TODAY") ? daily(sys, body) : sys.includes("Read it into a food log entry") ? SCAN : MEAL);
const log = (req, body) => fs.appendFileSync(LOG, JSON.stringify({ url: req.url, headers: req.headers, body }) + "\n");
const SQL = { sql: "select date, kg from body_weights where not deleted order by date", purpose: "Checked your weigh-ins" };

function openai(req, raw, res) {
  if (req.headers.authorization !== "Bearer openai-good-key-1234") return send(res, 401, { error: { message: "Incorrect API key provided" } });
  if (req.method === "GET") return send(res, 200, { data: ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-audio", "gpt-6.2-sol-2026-09-01", "text-embedding-4", "gpt-4o"].map((id, i) => ({ id, created: 100 - i })) });
  const body = JSON.parse(raw);
  log(req, body);
  const msg = (text) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
  let output;
  if (body.tools) {
    const result = body.input.find((i) => i.type === "function_call_output");
    if (result && !body.input.some((i) => i.type === "reasoning")) return send(res, 400, { error: { message: "reasoning item missing" } });
    output = result ? [msg(`Result: ${result.output}`)] : [{ type: "reasoning", id: "rs_1", summary: [] }, { type: "function_call", call_id: "call_1", name: "query_database", arguments: JSON.stringify(SQL) }];
  } else output = [msg(JSON.stringify(answerFor(body.instructions, body)))];
  send(res, 200, { status: "completed", output });
}

function gemini(req, raw, res) {
  if (req.headers["x-goog-api-key"] !== "gemini-good-key-5678") return send(res, 400, { error: { message: "API key not valid. Please pass a valid API key." } });
  if (req.method === "GET") return send(res, 200, { models: ["gemini-3.8-flash", "gemini-3.8-pro", "gemini-3-tts", "text-embedding"].map((id) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ["generateContent"] })) });
  const body = JSON.parse(raw);
  log(req, body);
  let parts;
  if (body.tools) {
    const result = body.contents.flatMap((c) => c.parts).find((p) => p.functionResponse);
    if (result && !body.contents.some((c) => c.parts.some((p) => p.thoughtSignature === "sig"))) return send(res, 400, { error: { message: "missing thought_signature" } });
    parts = result ? [{ text: `Result: ${result.functionResponse.response.result}` }] : [{ thoughtSignature: "sig", functionCall: { id: "f1", name: "query_database", args: SQL } }];
  } else parts = [{ text: "thinking", thought: true }, { text: JSON.stringify(answerFor(body.systemInstruction.parts[0].text, body)) }];
  send(res, 200, { candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] });
}

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (req.url.startsWith("/openai/")) return openai(req, raw, res);
    if (req.url.startsWith("/gemini/")) return gemini(req, raw, res);
    if (req.method === "GET" && req.url.startsWith("/v1/models")) {
      return send(res, 200, { data: [{ type: "model", id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", created_at: "2026-01-01T00:00:00Z" }], has_more: false, first_id: null, last_id: null });
    }
    if (req.method !== "POST" || !req.url.startsWith("/v1/messages")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(raw);
    fs.appendFileSync(LOG, JSON.stringify({ headers: req.headers, body }) + "\n");
    const sys = Array.isArray(body.system) ? body.system.map((b) => b.text).join("") : String(body.system);
    if (sys.includes("personal coach inside")) return coach(body, res);
    let out;
    if (sys.includes("create or revise")) out = PLAN;
    else if (sys.includes("plan just TODAY")) out = daily(sys, body);
    else if (sys.includes("Read it into a food log entry")) out = SCAN;
    else out = MEAL;
    if (invalidOnce) {
      invalidOnce = false;
      out = { wrong: true };
    }
    res.writeHead(200, { "content-type": "application/json", "request-id": "req_mock" });
    res.end(JSON.stringify({
      id: "msg_mock", type: "message", role: "assistant", model: body.model,
      content: [{ type: "text", text: JSON.stringify(out) }],
      stop_reason: "end_turn", stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 500 },
    }));
  });
}).listen(PORT, () => console.log(`mock anthropic on :${PORT}`));
