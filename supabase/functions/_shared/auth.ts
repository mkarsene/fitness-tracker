// PIN auth: PBKDF2-SHA256 hash in the DB, lockout after failed tries,
// random bearer session token (only its SHA-256 is stored).
import type { Sql } from "postgres";
import { sql } from "./db.ts";
import { HttpError } from "./http.ts";

const ITERATIONS = 600_000;
const MAX_TRIES = 5;
const BASE_LOCK_MIN = 15;
const MAX_LOCK_MIN = 24 * 60;
const SESSION_DAYS = 30;
export const PIN_RE = /^\d{6}$/;

const enc = new TextEncoder();
const hex = (b: ArrayBuffer | Uint8Array) =>
  Array.from(b instanceof Uint8Array ? b : new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return hex(bits);
}

export function timingSafeEqual(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function sha256(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

async function newSession(db: Sql, userAgent: string | null): Promise<string> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const token = b64(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await db`insert into sessions (token_hash, expires_at, user_agent)
            values (${await sha256(token)}, now() + ${SESSION_DAYS + " days"}::interval, ${userAgent?.slice(0, 200) ?? null})`;
  await db`delete from sessions where expires_at < now()`;
  return token;
}

type PinRow = { pin_hash: string | null; salt: string | null; iterations: number | null; failed_count: number; lockouts: number; locked_until: Date | null };

function lockedError(until: Date): HttpError {
  const secs = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000));
  return new HttpError(429, `Too many wrong tries. Try again in ${Math.ceil(secs / 60)} min.`, { retry_after: secs });
}

/** Runs `check` under a row lock; counts a failure (and locks) when it returns false. */
async function guarded(check: (row: PinRow) => Promise<boolean>, onSuccess: (tx: Sql) => Promise<void>): Promise<void> {
  // Short transaction: lock row, verify, update counters.
  const failure = await sql.begin(async (tx) => {
    const [row] = await tx<PinRow[]>`select * from auth_pin where id = 1 for update`;
    if (row.locked_until && row.locked_until.getTime() > Date.now()) return lockedError(row.locked_until);
    if (await check(row)) {
      await tx`update auth_pin set failed_count = 0, lockouts = 0, locked_until = null, updated_at = now() where id = 1`;
      await onSuccess(tx as unknown as Sql);
      return null;
    }
    const failed = row.failed_count + 1;
    if (failed >= MAX_TRIES) {
      const lockouts = row.lockouts + 1;
      const mins = Math.min(BASE_LOCK_MIN * 2 ** (lockouts - 1), MAX_LOCK_MIN);
      const until = new Date(Date.now() + mins * 60_000);
      await tx`update auth_pin set failed_count = 0, lockouts = ${lockouts}, locked_until = ${until}, updated_at = now() where id = 1`;
      return lockedError(until);
    }
    await tx`update auth_pin set failed_count = ${failed}, updated_at = now() where id = 1`;
    return new HttpError(401, "Wrong code.", { attempts_left: MAX_TRIES - failed });
  });
  if (failure) throw failure;
}

/** Optional: when the SETUP_CODE secret is set, choosing the first PIN also needs that code. */
const setupCodeSecret = () => Deno.env.get("SETUP_CODE")?.trim() || null;

export async function authStatus(): Promise<{ setup_needed: boolean; setup_code_required: boolean }> {
  const [row] = await sql`select pin_hash is null as setup_needed from auth_pin where id = 1`;
  return { setup_needed: row.setup_needed, setup_code_required: !!setupCodeSecret() };
}

export async function setupPin(setupCode: string, pin: string, ua: string | null): Promise<string> {
  const expected = setupCodeSecret();
  if (!PIN_RE.test(pin)) throw new HttpError(400, "PIN must be exactly 6 digits.");
  let token = "";
  await guarded(
    (row) => {
      if (row.pin_hash) throw new HttpError(409, "PIN already set. Log in instead.");
      return Promise.resolve(expected ? timingSafeEqual(setupCode, expected) : true);
    },
    async (tx) => {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const hash = await pbkdf2(pin, salt, ITERATIONS);
      await tx`update auth_pin set pin_hash = ${hash}, salt = ${b64(salt)}, iterations = ${ITERATIONS} where id = 1`;
      token = await newSession(tx, ua);
    },
  );
  return token;
}

export async function login(pin: string, ua: string | null): Promise<string> {
  if (!PIN_RE.test(pin)) throw new HttpError(400, "PIN must be exactly 6 digits.");
  let token = "";
  await guarded(
    async (row) => {
      if (!row.pin_hash || !row.salt || !row.iterations) throw new HttpError(409, "PIN not set up yet.");
      const hash = await pbkdf2(pin, unb64(row.salt), row.iterations);
      return timingSafeEqual(hash, row.pin_hash);
    },
    async (tx) => {
      token = await newSession(tx, ua);
    },
  );
  return token;
}

export async function changePin(oldPin: string, newPin: string): Promise<void> {
  if (!PIN_RE.test(newPin)) throw new HttpError(400, "New PIN must be exactly 6 digits.");
  await guarded(
    async (row) => {
      const hash = await pbkdf2(oldPin, unb64(row.salt!), row.iterations!);
      return timingSafeEqual(hash, row.pin_hash!);
    },
    async (tx) => {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const hash = await pbkdf2(newPin, salt, ITERATIONS);
      await tx`update auth_pin set pin_hash = ${hash}, salt = ${b64(salt)}, iterations = ${ITERATIONS} where id = 1`;
    },
  );
}

/** Returns the session token hash, or throws 401. Sliding 30-day expiry. */
export async function requireSession(req: Request): Promise<string> {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.get("authorization") ?? "");
  if (!m) throw new HttpError(401, "Not logged in.");
  const h = await sha256(m[1]);
  const rows = await sql`
    update sessions set last_seen = now(),
      expires_at = greatest(expires_at, now() + ${SESSION_DAYS + " days"}::interval)
    where token_hash = ${h} and expires_at > now()
    returning token_hash`;
  if (!rows.length) throw new HttpError(401, "Session expired. Log in again.");
  return h;
}

export async function logout(tokenHash: string, all: boolean): Promise<void> {
  if (all) await sql`delete from sessions`;
  else await sql`delete from sessions where token_hash = ${tokenHash}`;
}
