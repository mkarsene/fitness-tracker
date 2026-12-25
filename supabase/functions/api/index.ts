// Single API Edge Function for the app. Deployed with verify_jwt = false:
// authentication is our own PIN session token (see _shared/auth.ts).
import { z } from "zod";
import { authStatus, changePin, login, logout, requireSession, setupPin } from "../_shared/auth.ts";
import { bootstrap, saveLogs } from "../_shared/data.ts";
import { sql } from "../_shared/db.ts";
import { acceptPlan, dailyReview, generatePlan, mealAdvice, mealScan, rejectPlan } from "../_shared/features.ts";
import { corsHeaders, HttpError, json, readJson } from "../_shared/http.ts";
import { sendPush } from "../_shared/push.ts";
import { aiOptions, removeKey, saveChoice, saveKey } from "../_shared/ai.ts";
import { chat, chatHistory, clearChat, undoAction } from "../_shared/coach.ts";
import { AiChoice, MealType, Onboarding, Reminders, Routine, SyncBody } from "../_shared/schemas.ts";

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new HttpError(400, "Invalid input: " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "body"} ${i.message}`).join("; "));
  }
  return r.data;
}

const Pin = z.object({ pin: z.string() });
const Setup = z.object({ setup_code: z.string().max(200).default(""), pin: z.string() });
const ChangePin = z.object({ old_pin: z.string(), new_pin: z.string() });
const Id = z.object({ id: z.number().int().positive() });
const Note = z.object({ note: z.string().max(1000).optional() });
const Advice = z.object({
  meal_type: MealType,
  text: z.string().max(2000).default(""),
  image: z.object({
    media_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
    data: z.string().max(5_000_000).regex(/^[A-Za-z0-9+/=]+$/),
  }).nullable().optional(),
}).refine((v) => v.text.trim() || v.image, "Add a photo or some text.");
const Settings = z.object({ timezone: z.string().min(1).max(64).optional(), reminders: Reminders.optional(), routine: Routine.optional(), ai: AiChoice.optional() });
const AiKey = z.object({ provider: AiChoice.shape.provider, key: z.string().trim().min(10).max(500).regex(/^[\x21-\x7e]+$/, "must not contain spaces").nullable() });
const PushSub = z.object({
  endpoint: z.url().max(1000).refine((u) => u.startsWith("https://"), "endpoint must be https"),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

async function route(req: Request, path: string): Promise<unknown> {
  const ua = req.headers.get("user-agent");
  const body = req.method === "POST" ? await readJson(req) : {};

  // ----- Public routes -----
  if (path === "/auth/status" && req.method === "GET") return await authStatus();
  if (path === "/auth/setup" && req.method === "POST") {
    const b = parse(Setup, body);
    return { token: await setupPin(b.setup_code, b.pin, ua) };
  }
  if (path === "/auth/login" && req.method === "POST") {
    return { token: await login(parse(Pin, body).pin, ua) };
  }

  // ----- Everything else needs a session -----
  const session = await requireSession(req);

  switch (`${req.method} ${path}`) {
    case "POST /auth/logout":
      await logout(session, false);
      return { ok: true };
    case "POST /auth/logout-all":
      await logout(session, true);
      return { ok: true };
    case "POST /auth/change-pin": {
      const b = parse(ChangePin, body);
      await changePin(b.old_pin, b.new_pin);
      return { ok: true };
    }

    case "GET /bootstrap":
      return await bootstrap();

    case "POST /onboarding": {
      const answers = parse(Onboarding, (body as { answers?: unknown }).answers);
      if (!isValidTz(answers.timezone)) throw new HttpError(400, "Unknown time zone");
      await sql`
        insert into profile (id, answers, timezone) values (1, ${sql.json(answers as never)}, ${answers.timezone})
        on conflict (id) do update set answers = excluded.answers, timezone = excluded.timezone, updated_at = now()`;
      const [{ n }] = await sql`select count(*)::int as n from plan_versions`;
      const plan = await generatePlan(n === 0 ? "onboarding" : "replan", n === 0 ? null : "My profile answers changed.");
      return { proposed: plan };
    }

    case "POST /plan/revise":
      return { proposed: await generatePlan("revision", parse(Note, body).note ?? null) };
    case "POST /plan/replan":
      return { proposed: await generatePlan("replan", parse(Note, body).note ?? null) };
    case "POST /plan/accept":
      await acceptPlan(parse(Id, body).id);
      return await bootstrap();
    case "POST /plan/reject":
      await rejectPlan(parse(Id, body).id);
      return { ok: true };

    case "POST /daily/review": {
      const force = (body as { force?: boolean }).force === true;
      return await dailyReview({ force });
    }

    case "POST /meal/advice":
      return await mealAdvice(parse(Advice, body));
    case "POST /meal/scan":
      return await mealScan(parse(Advice, body));

    case "POST /sync": {
      const b = parse(SyncBody, body);
      await saveLogs(b);
      return await bootstrap();
    }

    case "GET /chat":
      return { messages: await chatHistory() };
    case "POST /chat": {
      const { message } = parse(z.object({ message: z.string().trim().min(1).max(2000) }), body);
      return { message: await chat(message) };
    }
    case "POST /chat/undo": {
      const u = parse(z.object({ table: z.enum(["workouts", "weights", "meals"]), id: z.uuid() }), body);
      await undoAction(u.table, u.id);
      return { ok: true };
    }
    case "POST /chat/clear":
      await clearChat();
      return { ok: true };

    case "POST /settings": {
      const b = parse(Settings, body);
      if (b.timezone) {
        if (!isValidTz(b.timezone)) throw new HttpError(400, "Unknown time zone");
        await sql`update profile set timezone = ${b.timezone}, updated_at = now() where id = 1`;
      }
      if (b.reminders) await sql`update settings set reminders = ${sql.json(b.reminders as never)}, updated_at = now() where id = 1`;
      if (b.routine) await sql`update settings set routine = ${sql.json(b.routine as never)}, updated_at = now() where id = 1`;
      if (b.ai) await saveChoice(b.ai);
      return { ok: true };
    }

    case "GET /ai/options":
      return await aiOptions();
    case "POST /ai/key": {
      const { provider, key } = parse(AiKey, body);
      if (key) await saveKey(provider, key);
      else await removeKey(provider);
      return await aiOptions();
    }

    case "POST /push/subscribe": {
      const s = parse(PushSub, (body as { subscription?: unknown }).subscription);
      await sql`
        insert into push_subscriptions (endpoint, p256dh, auth) values (${s.endpoint}, ${s.keys.p256dh}, ${s.keys.auth})
        on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth`;
      return { ok: true };
    }
    case "POST /push/unsubscribe": {
      const e = z.object({ endpoint: z.string().max(1000) }).parse(body);
      await sql`delete from push_subscriptions where endpoint = ${e.endpoint}`;
      return { ok: true };
    }
    case "POST /push/test":
      return await sendPush({ title: "Test notification ✅", body: "Reminders are working on this device.", url: "/#/settings", tag: "test" });
  }
  throw new HttpError(404, "Not found");
}

function isValidTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  const url = new URL(req.url);
  // Works both behind Supabase (/functions/v1/api/...) and locally (/api/...).
  const path = url.pathname.replace(/^.*?\/api(?=\/|$)/, "") || "/";
  try {
    return json(req, await route(req, path));
  } catch (err) {
    if (err instanceof HttpError) return json(req, { error: err.message, ...err.extra }, err.status);
    if (err instanceof z.ZodError) return json(req, { error: "Invalid input" }, 400);
    console.error(err);
    return json(req, { error: "Server error" }, 500);
  }
});
