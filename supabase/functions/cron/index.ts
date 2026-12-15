// Called every 5 minutes by pg_cron (see migrations/..._cron.sql).
// Protected by a shared secret header; not callable from the browser.
import { timingSafeEqual } from "../_shared/auth.ts";
import { tick } from "../_shared/scheduler.ts";

Deno.serve(async (req) => {
  const expected = Deno.env.get("CRON_SECRET") ?? "";
  const given = req.headers.get("x-cron-secret") ?? "";
  if (req.method !== "POST" || expected.length < 24 || !timingSafeEqual(given, expected)) {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    const result = await tick();
    console.log(JSON.stringify(result));
    return Response.json(result);
  } catch (err) {
    console.error(err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
});
