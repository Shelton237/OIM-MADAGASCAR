import type { FetchLike } from "../urls";
import { assertOutboundUrl } from "../urls";
import type { AiPayload } from "./payload";

/** Provider-agnostic text completion (R-RP-6). Implementations only differ by wire format. */
export interface AiClientRequest {
  endpoint: string;
  model: string;
  apiKey: string | null;
  timeoutSeconds: number;
  payload: AiPayload;
}
export interface AiClient {
  complete(req: AiClientRequest): Promise<string>;
}

export function systemPrompt(locale: "fr" | "en", keys: string[]): string {
  return locale === "fr"
    ? `Tu aides à rédiger un rapport sur la mobilité. Réponds uniquement par un objet JSON dont les clés sont exactement : ${keys.join(", ")}. Chaque valeur est un texte court en français, basé uniquement sur les chiffres fournis.`
    : `You help draft a mobility report. Reply with a JSON object only, whose keys are exactly: ${keys.join(", ")}. Each value is a short text based only on the figures provided.`;
}

/** OpenAI-compatible "chat completions" servers. */
export function createChatCompletionsClient(fetchImpl: FetchLike = (u, i) => fetch(u, i)): AiClient {
  return {
    async complete(req) {
      const url = assertOutboundUrl(req.endpoint, "AI endpoint").toString();
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(req.apiKey ? { authorization: `Bearer ${req.apiKey}` } : {}) },
        body: JSON.stringify({
          model: req.model,
          temperature: 0.2,
          messages: [
            { role: "system", content: systemPrompt(req.payload.locale, req.payload.sections.map((s) => s.key)) },
            { role: "user", content: JSON.stringify(req.payload) },
          ],
        }),
        signal: AbortSignal.timeout(req.timeoutSeconds * 1000),
      });
      if (!res.ok) throw new Error(`Provider answered HTTP ${res.status}`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content;
      if (!text) throw new Error("Provider returned no text");
      return text;
    },
  };
}

/** Extracts { key: text } from a model answer; tolerates code fences and, for a single section, plain text. */
export function parseDrafts(answer: string, keys: string[]): Record<string, string> {
  const cleaned = answer.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const obj = JSON.parse(cleaned) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const k of keys) if (typeof obj[k] === "string" && (obj[k] as string).trim()) out[k] = (obj[k] as string).trim();
    if (Object.keys(out).length) return out;
  } catch {
    /* not JSON */
  }
  if (keys.length === 1 && cleaned) return { [keys[0] as string]: cleaned };
  return {};
}
