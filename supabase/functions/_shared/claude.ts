// Every Claude call goes through here. The API key never leaves the server.
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { sql } from "./db.ts";
import { HttpError } from "./http.ts";
import { toOutputSchema } from "./schemas.ts";

/** The one place the model is configured. Override with the CLAUDE_MODEL secret. */
export const CLAUDE_MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";

/** Daily caps per kind of call, to keep costs bounded. */
const DAILY_CAP: Record<string, number> = { plan: 12, daily: 6, meal: 40, chat: 80 };

let client: Anthropic | null = null;
export function anthropic(): Anthropic {
  if (!client) {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) throw new HttpError(503, "ANTHROPIC_API_KEY secret is not set on the server.");
    client = new Anthropic({ apiKey, maxRetries: 2, timeout: 140_000 });
  }
  return client;
}

export async function countUsage(kind: string): Promise<void> {
  const [row] = await sql`
    insert into ai_usage (day, kind, count) values (current_date, ${kind}, 1)
    on conflict (day, kind) do update set count = ai_usage.count + 1
    returning count`;
  if (row.count > (DAILY_CAP[kind] ?? 20)) {
    throw new HttpError(429, `Daily limit for ${kind} requests reached. Try again tomorrow.`);
  }
}

export interface AskOptions<T> {
  kind: "plan" | "daily" | "meal";
  system: string;
  content: Anthropic.Beta.BetaContentBlockParam[];
  schema: z.ZodType<T>;
  check?: (value: T) => string | null;
  effort: "low" | "medium" | "high";
  maxTokens: number;
}

/**
 * Asks Claude for JSON matching `schema` (structured outputs), then validates it with Zod
 * and `check`. One corrective retry if validation fails; otherwise throws 502.
 */
export async function askJson<T>(o: AskOptions<T>): Promise<T> {
  await countUsage(o.kind);
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: o.content }];
  const outputSchema = toOutputSchema(o.schema);
  let lastError = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Anthropic.Beta.BetaMessage;
    try {
      res = await anthropic().beta.messages.create({
        model: CLAUDE_MODEL,
        max_tokens: o.maxTokens,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: o.system,
        messages,
        output_config: { effort: o.effort, format: { type: "json_schema", schema: outputSchema } },
      });
    } catch (err) {
      if (err instanceof Anthropic.RateLimitError) throw new HttpError(503, "Claude is busy right now. Try again in a minute.");
      if (err instanceof Anthropic.AuthenticationError) throw new HttpError(503, "The server's Anthropic API key is invalid.");
      if (err instanceof Anthropic.APIConnectionError) throw new HttpError(503, "Could not reach Claude. Try again.");
      if (err instanceof Anthropic.APIError) throw new HttpError(502, `Claude API error (${err.status}).`);
      throw err;
    }

    if (res.stop_reason === "refusal") {
      throw new HttpError(422, "Claude declined this request. Try rephrasing it.");
    }
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    if (res.stop_reason === "max_tokens") {
      lastError = "The answer was cut off (too long).";
    } else {
      try {
        const parsed = o.schema.safeParse(JSON.parse(text));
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
    // Append-only retry: keep Claude's answer, then ask for a corrected version.
    messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
    messages.push({ role: "user", content: `That JSON failed validation: ${lastError}\nReturn the complete corrected JSON.` });
  }
  throw new HttpError(502, `Claude's answer failed validation twice: ${lastError}`);
}
