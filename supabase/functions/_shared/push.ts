import webpush from "web-push";
import { sql } from "./db.ts";

let configured = false;
function configure(): boolean {
  if (configured) return true;
  const pub = Deno.env.get("VAPID_PUBLIC_KEY"), priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return false;
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") ?? "mailto:admin@example.com", pub, priv);
  configured = true;
  return true;
}

export interface PushMessage { title: string; body: string; url?: string; tag?: string }

/** Sends to every saved device. Removes subscriptions the push service says are gone. */
export async function sendPush(msg: PushMessage): Promise<{ sent: number; failed: number }> {
  if (!configure()) throw new Error("VAPID keys are not configured");
  const subs = await sql`select endpoint, p256dh, auth from push_subscriptions`;
  let sent = 0, failed = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(msg),
        { TTL: 3600, urgency: "normal" },
      );
      sent++;
    } catch (err) {
      failed++;
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sql`delete from push_subscriptions where endpoint = ${s.endpoint}`;
      else console.error("push failed", code, (err as Error).message);
    }
  }));
  return { sent, failed };
}
