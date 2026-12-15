// Generates the random secrets the app needs. Run on YOUR computer:
//   npm run secrets:generate
// Then paste each value into GitHub → Settings → Secrets and variables → Actions → New repository secret.
// Nothing is sent anywhere; values are only printed here.
import crypto from "node:crypto";

const b64url = (b) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// VAPID key pair (P-256) for Web Push.
const ecdh = crypto.createECDH("prime256v1");
ecdh.generateKeys();

const out = {
  SETUP_CODE: crypto.randomBytes(12).toString("hex"), // optional: if set, needed once on the phone to set your PIN
  CRON_SECRET: crypto.randomBytes(32).toString("hex"),
  VAPID_PUBLIC_KEY: b64url(ecdh.getPublicKey()),
  VAPID_PRIVATE_KEY: b64url(ecdh.getPrivateKey()),
};

console.log("\nAdd these as GitHub repository SECRETS (keep them private):\n");
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
console.log("\nAlso add ANTHROPIC_API_KEY (from console.anthropic.com), SUPABASE_ACCESS_TOKEN,");
console.log("SUPABASE_DB_PASSWORD and CLOUDFLARE_API_TOKEN. See README → Automatic deploys.\n");
