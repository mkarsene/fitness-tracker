import Anthropic from "@anthropic-ai/sdk";
import type { Part, Provider, Turn } from "./ai.ts";
import { aiError, refused } from "./ai-http.ts";
import { HttpError } from "./http.ts";

const LABEL = "Claude";
const client = (apiKey: string) => new Anthropic({ apiKey, maxRetries: 2, timeout: 140_000 });
const COMMON = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };

const part = (p: Part): Anthropic.Beta.BetaContentBlockParam => p.type === "text"
  ? { type: "text", text: p.text }
  : { type: "image", source: { type: "base64", media_type: p.media_type as "image/jpeg", data: p.data } };
const messages = (turns: Turn[]): Anthropic.Beta.BetaMessageParam[] => turns.map((t) => ({ role: t.role, content: t.parts.map(part) }));
const textOf = (r: Anthropic.Beta.BetaMessage) => r.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");

async function guard<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionError) throw new HttpError(503, "Could not reach Claude. Try again.");
    if (err instanceof Anthropic.APIError) throw aiError(LABEL, err.status ?? 500);
    throw err;
  }
}

export const claude: Provider = {
  label: LABEL,
  envKey: "ANTHROPIC_API_KEY",
  /** Override with the CLAUDE_MODEL secret, or pick a model in Settings. */
  defaultModel: () => Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5",

  models: (key) => guard(async () => (await client(key).models.list({ limit: 100 })).data.map((m) => ({ id: m.id, name: m.display_name }))),

  async json(r) {
    const res = await guard(() => client(r.key).beta.messages.create({
      ...COMMON, model: r.model, max_tokens: r.maxTokens, system: r.system, messages: messages(r.turns),
      output_config: { effort: r.effort, format: { type: "json_schema", schema: r.schema } },
    }));
    if (res.stop_reason === "refusal") throw refused(LABEL);
    return { text: textOf(res), truncated: res.stop_reason === "max_tokens" };
  },

  async tools(r) {
    const msgs = messages(r.turns);
    const tools = r.tools.map((t) => ({ ...t, strict: true })) as Anthropic.Beta.BetaToolUnion[];
    for (let round = 0; round < r.maxRounds; round++) {
      const res = await guard(() => client(r.key).beta.messages.create({
        ...COMMON, model: r.model, max_tokens: r.maxTokens,
        system: [{ type: "text", text: r.system, cache_control: { type: "ephemeral" } }],
        tools, tool_choice: { type: "auto" }, output_config: { effort: r.effort }, messages: msgs,
      }));
      if (res.stop_reason === "refusal") throw refused(LABEL);
      const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (res.stop_reason !== "tool_use" || !calls.length) return textOf(res).trim();
      msgs.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
      // Run every tool call, return all results in ONE user message.
      msgs.push({
        role: "user",
        content: await Promise.all(calls.map(async (c) => ({
          type: "tool_result" as const, tool_use_id: c.id, ...(await r.exec(c.name, c.input as Record<string, unknown>)),
        }))),
      });
    }
    return "";
  },
};
