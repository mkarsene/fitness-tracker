// Gemini through Google's generateContent API.
import type { Part, Provider, Turn } from "./ai.ts";
import { call, refused } from "./ai-http.ts";

const LABEL = "Gemini";
const url = (p: string) => `${Deno.env.get("GEMINI_BASE_URL") ?? "https://generativelanguage.googleapis.com"}/v1beta${p}`;
const auth = (key: string) => ({ "x-goog-api-key": key });

interface GPart { text?: string; thought?: boolean; functionCall?: { id?: string; name: string; args?: Record<string, unknown> } }
interface Reply { candidates?: { content?: { role?: string; parts?: GPart[] }; finishReason?: string }[]; promptFeedback?: { blockReason?: string } }

const part = (p: Part) => (p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.media_type, data: p.data } });
const contents = (turns: Turn[]): unknown[] => turns.map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: t.parts.map(part) }));
const BLOCKED = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);

async function create(r: { key: string; model: string; system: string; maxTokens: number }, items: unknown[], config: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const res = await call<Reply>(LABEL, url(`/models/${encodeURIComponent(r.model)}:generateContent`), auth(r.key), {
    systemInstruction: { parts: [{ text: r.system }] }, contents: items,
    generationConfig: { maxOutputTokens: r.maxTokens + 8000, ...config }, // includes thinking
    ...extra,
  });
  const c = res.candidates?.[0];
  if (res.promptFeedback?.blockReason || BLOCKED.has(c?.finishReason ?? "")) throw refused(LABEL);
  return { parts: c?.content?.parts ?? [], finish: c?.finishReason };
}
const textOf = (parts: GPart[]) => parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("");

export const gemini: Provider = {
  label: LABEL,
  envKey: "GEMINI_API_KEY",
  defaultModel: () => "gemini-3.8-flash",

  async models(key) {
    const r = await call<{ models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] }>(LABEL, url("/models?pageSize=1000"), auth(key));
    return (r.models ?? [])
      .filter((m) => /^models\/gemini-([3-9]|[a-z])/.test(m.name) && m.supportedGenerationMethods?.includes("generateContent")
        && !/tts|image|audio|live|embedding|robotics|computer/.test(m.name))
      .map((m) => ({ id: m.name.replace("models/", ""), name: m.displayName ?? m.name.replace("models/", "") }));
  },

  async json(r) {
    const res = await create(r, contents(r.turns), { responseMimeType: "application/json", responseJsonSchema: r.schema });
    return { text: textOf(res.parts), truncated: res.finish === "MAX_TOKENS" };
  },

  async tools(r) {
    const items = contents(r.turns);
    const tools = [{ functionDeclarations: r.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }];
    for (let round = 0; round < r.maxRounds; round++) {
      const res = await create(r, items, {}, { tools });
      const calls = res.parts.flatMap((p) => (p.functionCall ? [p.functionCall] : []));
      if (!calls.length) return textOf(res.parts).trim();
      items.push({ role: "model", parts: res.parts }); // unchanged: Gemini checks the thought signatures in it
      items.push({
        role: "user",
        parts: await Promise.all(calls.map(async (c) => {
          const out = await r.exec(c.name, c.args ?? {});
          return { functionResponse: { ...(c.id ? { id: c.id } : {}), name: c.name, response: out.is_error ? { error: out.content } : { result: out.content } } };
        })),
      });
    }
    return "";
  },
};
