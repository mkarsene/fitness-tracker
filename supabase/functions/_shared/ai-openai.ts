// ChatGPT models through OpenAI's Responses API (their newest models only support tools there).
import type { Part, Provider, Turn } from "./ai.ts";
import { call, refused } from "./ai-http.ts";

const LABEL = "ChatGPT";
const url = (p: string) => `${Deno.env.get("OPENAI_BASE_URL") ?? "https://api.openai.com"}/v1${p}`;
const auth = (key: string) => ({ authorization: `Bearer ${key}` });

interface Item { type: string; name?: string; call_id?: string; arguments?: string; content?: { type: string; text?: string }[] }
interface Reply { status: string; output: Item[]; incomplete_details?: { reason?: string } | null }

const part = (role: Turn["role"], p: Part) => p.type === "image"
  ? { type: "input_image", image_url: `data:${p.media_type};base64,${p.data}`, detail: "auto" }
  : { type: role === "assistant" ? "output_text" : "input_text", text: p.text };
const input = (turns: Turn[]): unknown[] => turns.map((t) => ({ role: t.role, content: t.parts.map((p) => part(t.role, p)) }));

function textOf(r: Reply): string {
  const parts = r.output.filter((i) => i.type === "message").flatMap((i) => i.content ?? []);
  if (parts.some((p) => p.type === "refusal") || r.incomplete_details?.reason === "content_filter") throw refused(LABEL);
  return parts.map((p) => p.text ?? "").join("");
}

const create = (r: { key: string; model: string; system: string; effort: string; maxTokens: number }, items: unknown[], extra: Record<string, unknown>) =>
  call<Reply>(LABEL, url("/responses"), auth(r.key), {
    model: r.model, instructions: r.system, input: items, store: false, // nothing is kept at OpenAI for later retrieval
    reasoning: { effort: r.effort }, max_output_tokens: r.maxTokens + 8000, // includes thinking
    ...extra,
  });

export const openai: Provider = {
  label: LABEL,
  envKey: "OPENAI_API_KEY",
  defaultModel: () => "gpt-6.2-sol",

  async models(key) {
    const r = await call<{ data: { id: string; created: number }[] }>(LABEL, url("/models"), auth(key));
    return r.data
      // Chat models that can reason and see photos; not audio/image/search variants or dated copies.
      .filter((m) => /^gpt-([5-9]|\d\d)/.test(m.id) && !/audio|image|realtime|transcribe|tts|search|codex|chat|\d{4}-\d{2}-\d{2}/.test(m.id))
      .sort((a, b) => b.created - a.created).slice(0, 15).map((m) => ({ id: m.id, name: m.id }));
  },

  async json(r) {
    const res = await create(r, input(r.turns), { text: { format: { type: "json_schema", name: "answer", schema: r.schema, strict: true } } });
    return { text: textOf(res), truncated: res.status === "incomplete" };
  },

  async tools(r) {
    const items = input(r.turns);
    const tools = r.tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.input_schema, strict: true }));
    for (let round = 0; round < r.maxRounds; round++) {
      const res = await create(r, items, { tools });
      const calls = res.output.filter((i) => i.type === "function_call");
      if (!calls.length) return textOf(res).trim();
      items.push(...res.output); // reasoning items must go back with the calls
      items.push(...await Promise.all(calls.map(async (c) => {
        let args: Record<string, unknown> | null = null;
        try {
          args = JSON.parse(c.arguments ?? "{}");
        } catch { /* cut off: tell the model */ }
        const out = args ? await r.exec(c.name ?? "", args) : { content: "Arguments were not valid JSON." };
        return { type: "function_call_output", call_id: c.call_id, output: out.content };
      })));
    }
    return "";
  },
};
