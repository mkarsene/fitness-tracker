// Every AI call goes through here: picks the provider and model chosen in Settings, caps daily use,
// and validates JSON answers. API keys never leave the server.
import type { z } from "zod";
import { claude } from "./ai-claude.ts";
import { gemini } from "./ai-gemini.ts";
import { openai } from "./ai-openai.ts";
import { sql } from "./db.ts";
import { HttpError } from "./http.ts";
import { AiChoice, toOutputSchema } from "./schemas.ts";

export type Part = { type: "text"; text: string } | { type: "image"; media_type: string; data: string };
export interface Turn { role: "user" | "assistant"; parts: Part[] }
export interface ToolDef { name: string; description: string; input_schema: Record<string, unknown> }
export type ToolExec = (name: string, input: Record<string, unknown>) => Promise<{ content: string; is_error?: boolean }>;
interface Base { key: string; model: string; system: string; turns: Turn[]; maxTokens: number; effort: "low" | "medium" | "high" }

export interface Provider {
  label: string;
  envKey: string;
  defaultModel: () => string;
  /** Lists usable models. Also used to check a new key. */
  models(key: string): Promise<{ id: string; name: string }[]>;
  json(r: Base & { schema: Record<string, unknown> }): Promise<{ text: string; truncated: boolean }>;
  /** Runs the tool loop and returns the final answer ("" if there is none). */
  tools(r: Base & { tools: ToolDef[]; exec: ToolExec; maxRounds: number }): Promise<string>;
}
export type ProviderId = AiChoice["provider"];
export const PROVIDERS: Record<ProviderId, Provider> = { claude, openai, gemini };
const IDS = Object.keys(PROVIDERS) as ProviderId[];

// ---------- Keys: Supabase Vault (encrypted), set in the app; a server secret is the fallback ----------
const vaultName = (p: ProviderId) => `ai_key_${p}`;
async function storedKey(p: ProviderId): Promise<string | null> {
  const [row] = await sql`select decrypted_secret as k from vault.decrypted_secrets where name = ${vaultName(p)}`;
  return (row?.k as string | undefined) ?? null;
}
async function keyFor(p: ProviderId): Promise<string | null> {
  return (await storedKey(p)) ?? Deno.env.get(PROVIDERS[p].envKey) ?? null;
}

export async function saveKey(p: ProviderId, key: string): Promise<void> {
  try {
    await PROVIDERS[p].models(key);
  } catch (e) {
    if (e instanceof HttpError && e.extra?.bad_key) throw new HttpError(400, `${PROVIDERS[p].label} did not accept this key. Check that you copied all of it.`);
    throw e;
  }
  const name = vaultName(p);
  await sql.begin(async (tx) => {
    const [old] = await tx`select id from vault.secrets where name = ${name}`;
    if (old) await tx`select vault.update_secret(${old.id}, ${key})`;
    else await tx`select vault.create_secret(${key}, ${name})`;
  });
}
export async function removeKey(p: ProviderId): Promise<void> {
  await sql`delete from vault.secrets where name = ${vaultName(p)}`;
}

export async function getChoice(): Promise<AiChoice> {
  const [row] = await sql`select ai from settings where id = 1`;
  const r = AiChoice.safeParse(row?.ai);
  return r.success ? r.data : { provider: "claude", model: null };
}
export async function saveChoice(c: AiChoice): Promise<void> {
  if (!(await keyFor(c.provider))) throw new HttpError(400, `Add your ${PROVIDERS[c.provider].label} API key first.`);
  await sql`update settings set ai = ${sql.json(c)}, updated_at = now() where id = 1`;
}

/** For the Settings page. Never includes a key, only its last 4 characters. */
export async function aiOptions() {
  const choice = await getChoice();
  const providers = await Promise.all(IDS.map(async (id) => {
    const p = PROVIDERS[id];
    const stored = await storedKey(id);
    const key = stored ?? Deno.env.get(p.envKey) ?? null;
    let models: { id: string; name: string }[] = [], error: string | null = null;
    if (key) {
      try {
        models = await p.models(key);
      } catch (e) {
        error = e instanceof HttpError ? e.message : `Could not list ${p.label} models.`;
      }
    }
    return { id, label: p.label, key: stored ? "app" : key ? "server" : null, key_hint: stored ? stored.slice(-4) : null, default_model: p.defaultModel(), models, error };
  }));
  return { choice, providers };
}

async function current() {
  const c = await getChoice();
  const provider = PROVIDERS[c.provider];
  const key = await keyFor(c.provider);
  if (!key) throw new HttpError(503, `No ${provider.label} API key. Add it in Settings → AI model.`);
  return { provider, key, model: c.model ?? provider.defaultModel() };
}

// ---------- Limits ----------
/** Daily caps per kind of call, to keep costs bounded. */
const DAILY_CAP: Record<string, number> = { plan: 12, daily: 15, meal: 40, chat: 80 };
export async function countUsage(kind: string): Promise<void> {
  const [row] = await sql`
    insert into ai_usage (day, kind, count) values (current_date, ${kind}, 1)
    on conflict (day, kind) do update set count = ai_usage.count + 1
    returning count`;
  if (row.count > (DAILY_CAP[kind] ?? 20)) {
    throw new HttpError(429, `Daily limit for ${kind} requests reached. Try again tomorrow.`);
  }
}

// ---------- Calls ----------
export interface AskOptions<T> {
  kind: "plan" | "daily" | "meal";
  system: string;
  content: Part[];
  schema: z.ZodType<T>;
  check?: (value: T) => string | null;
  effort: "low" | "medium" | "high";
  maxTokens: number;
}

/**
 * Asks for JSON matching `schema` (structured outputs), then validates it with Zod and `check`.
 * One corrective retry if validation fails; otherwise throws 502.
 */
export async function askJson<T>(o: AskOptions<T>): Promise<T> {
  const { provider, key, model } = await current();
  await countUsage(o.kind);
  const turns: Turn[] = [{ role: "user", parts: o.content }];
  const schema = toOutputSchema(o.schema);
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await provider.json({ key, model, system: o.system, turns, schema, effort: o.effort, maxTokens: o.maxTokens });
    if (res.truncated) lastError = "The answer was cut off (too long).";
    else {
      try {
        const parsed = o.schema.safeParse(JSON.parse(res.text));
        if (!parsed.success) {
          lastError = parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        } else {
          const problem = o.check?.(parsed.data) ?? null;
          if (!problem) return parsed.data;
          lastError = problem;
        }
      } catch {
        lastError = "Output was not valid JSON.";
      }
    }
    console.warn(`askJson(${o.kind}) attempt ${attempt + 1} failed: ${lastError}`);
    turns.push({ role: "assistant", parts: [{ type: "text", text: res.text || "(empty)" }] });
    turns.push({ role: "user", parts: [{ type: "text", text: `That JSON failed validation: ${lastError}\nReturn the complete corrected JSON.` }] });
  }
  throw new HttpError(502, `${provider.label}'s answer failed validation twice: ${lastError}`);
}

export async function runTools(o: { system: string; turns: Turn[]; tools: ToolDef[]; exec: ToolExec; maxRounds: number }): Promise<string> {
  const { provider, key, model } = await current();
  return await provider.tools({ ...o, key, model, effort: "medium", maxTokens: 8000 });
}
