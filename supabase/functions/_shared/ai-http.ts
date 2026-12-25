import { HttpError } from "./http.ts";

/** Same wording for every provider. `bad_key` lets the key form explain itself. */
export function aiError(label: string, status: number): HttpError {
  if (status === 401 || status === 403) return new HttpError(503, `The ${label} API key is not valid. Update it in Settings → AI model.`, { bad_key: true });
  if (status === 429) return new HttpError(503, `${label} is busy or out of credit. Try again in a minute, or check your ${label} billing.`);
  if (status === 404) return new HttpError(502, `${label} does not know this model. Pick another one in Settings → AI model.`);
  return new HttpError(502, `${label} API error (${status}).`);
}
export const refused = (label: string) => new HttpError(422, `${label} declined this request. Try rephrasing it.`);

/** JSON over HTTP with a timeout. Never logs headers (they hold the key). */
export async function call<T>(label: string, url: string, headers: Record<string, string>, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(140_000),
    });
  } catch {
    throw new HttpError(503, `Could not reach ${label}. Try again.`);
  }
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 500);
    if (res.status !== 401) console.error(`${label} ${res.status}: ${detail}`); // a 401 body can echo part of the key
    // Gemini answers 400 for a wrong key.
    throw aiError(label, res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(detail) ? 401 : res.status);
  }
  return await res.json() as T;
}
