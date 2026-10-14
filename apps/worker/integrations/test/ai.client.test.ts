import { describe, expect, it } from "vitest";
import { aiProviderInputSchema } from "@mdp/shared";
import {
  AiProviderError,
  anthropicUrl,
  azureChatUrl,
  buildAiPayload,
  buildSystemPrompt,
  checkDraftNumbers,
  createAiClient,
  extractNumbers,
  openAiChatUrl,
  parseStructuredDrafts,
  retryAfterMs,
  type AiCompletionRequest,
  type AiPayload,
} from "../src";
import { PERIOD } from "./fixtures";

/** Pure unit tests: wire formats, retries, structured output, prompt, small cells, number check. No database. */

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeFetch(answers: (Response | Error | (() => Response))[]) {
  const sent: Sent[] = [];
  const queue = [...answers];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    sent.push({ url, headers: { ...(init?.headers as Record<string, string>) }, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
    const next = queue.shift();
    if (!next) throw new Error("no more answers");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  const waits: number[] = [];
  return { sent, waits, deps: { fetchImpl, sleep: async (ms: number) => void waits.push(ms), random: () => 0, now: () => Date.parse("2026-10-14T10:00:00Z") } };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const chatOk = (content: string) => json({ model: "gpt-x-2026", choices: [{ finish_reason: "stop", message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 30 } });

const KEY = "sk-synthetic-key-000000009999";

function request(over: Partial<AiCompletionRequest> = {}): AiCompletionRequest {
  return {
    protocol: "openai_chat",
    endpoint: "https://ai.example.test/v1",
    model: "model-x",
    apiKey: KEY,
    apiVersion: null,
    timeoutSeconds: 30,
    maxOutputTokens: 2000,
    temperature: 0.2,
    system: "system text",
    user: '{"kind":"aggregate_narrative_request"}',
    sectionKeys: ["summary", "trends"],
    ...over,
  };
}

describe("OpenAI-compatible protocol", () => {
  it("posts to /chat/completions with a bearer key, limits and a strict JSON schema", async () => {
    const f = fakeFetch([chatOk('{"summary":"S","trends":"T"}')]);
    const out = await createAiClient("openai_chat", f.deps).complete(request());
    expect(f.sent[0]!.url).toBe("https://ai.example.test/v1/chat/completions");
    expect(f.sent[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(f.sent[0]!.headers["api-key"]).toBeUndefined();
    expect(f.sent[0]!.body).toMatchObject({
      model: "model-x",
      temperature: 0.2,
      max_tokens: 2000,
      messages: [
        { role: "system", content: "system text" },
        { role: "user", content: '{"kind":"aggregate_narrative_request"}' },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "report_sections",
          strict: true,
          schema: { type: "object", properties: { summary: { type: "string" }, trends: { type: "string" } }, required: ["summary", "trends"], additionalProperties: false },
        },
      },
    });
    expect(out).toEqual({ text: '{"summary":"S","trends":"T"}', usage: { inputTokens: 120, outputTokens: 30 }, model: "gpt-x-2026", attempts: 1, structured: true });
  });

  it("does not double /chat/completions and keeps the query string", () => {
    expect(openAiChatUrl("https://ai.example.test/v1/chat/completions").toString()).toBe("https://ai.example.test/v1/chat/completions");
    expect(openAiChatUrl("https://ai.example.test/v1/").toString()).toBe("https://ai.example.test/v1/chat/completions");
    expect(openAiChatUrl("https://ai.example.test").toString()).toBe("https://ai.example.test/chat/completions");
  });

  it("sends again once without response_format when the server refuses it (400)", async () => {
    const f = fakeFetch([json({ error: { message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model." } }, 400), chatOk('```json\n{"summary":"S"}\n```')]);
    const out = await createAiClient("openai_chat", f.deps).complete(request({ sectionKeys: ["summary"] }));
    expect(f.sent).toHaveLength(2);
    expect("response_format" in f.sent[1]!.body).toBe(false);
    expect(out.structured).toBe(false);
    expect(out.attempts).toBe(2);
  });

  it("renames max_tokens and drops temperature for deployments that refuse them", async () => {
    const f = fakeFetch([
      json({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }, 400),
      json({ error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model." } }, 400),
      chatOk('{"summary":"S","trends":"T"}'),
    ]);
    const out = await createAiClient("openai_chat", f.deps).complete(request());
    expect(f.sent[1]!.body).toMatchObject({ max_completion_tokens: 2000 });
    expect("max_tokens" in f.sent[1]!.body).toBe(false);
    expect("temperature" in f.sent[2]!.body).toBe(false);
    expect(out.structured).toBe(true);
  });

  it("maps refusal and truncation to explicit errors", async () => {
    const refused = fakeFetch([json({ choices: [{ finish_reason: "stop", message: { content: null, refusal: "I can't help with that." } }] })]);
    await expect(createAiClient("openai_chat", refused.deps).complete(request())).rejects.toMatchObject({ code: "provider_refused" });
    const cut = fakeFetch([json({ choices: [{ finish_reason: "length", message: { content: '{"summary":"S' } }] })]);
    await expect(createAiClient("openai_chat", cut.deps).complete(request())).rejects.toMatchObject({ code: "max_tokens" });
  });

  it("never retries 401 and never puts the key in the error", async () => {
    const f = fakeFetch([json({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401)]);
    const err = (await createAiClient("openai_chat", f.deps)
      .complete(request())
      .catch((e: unknown) => e)) as AiProviderError;
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.code).toBe("unauthorized");
    expect(err.message).not.toContain(KEY);
    expect(f.sent).toHaveLength(1);
  });
});

describe("Azure OpenAI protocol", () => {
  it("uses the deployment URL with api-version and the api-key header", async () => {
    const f = fakeFetch([chatOk('{"summary":"S","trends":"T"}')]);
    await createAiClient("azure_openai", f.deps).complete(request({ protocol: "azure_openai", endpoint: "https://res-mdp.openai.azure.com/", model: "gpt4o-reports", apiVersion: "2024-10-21" }));
    expect(f.sent[0]!.url).toBe("https://res-mdp.openai.azure.com/openai/deployments/gpt4o-reports/chat/completions?api-version=2024-10-21");
    expect(f.sent[0]!.headers["api-key"]).toBe(KEY);
    expect(f.sent[0]!.headers.authorization).toBeUndefined();
    expect(f.sent[0]!.body).toMatchObject({ response_format: { type: "json_schema" }, max_tokens: 2000 });
  });

  it("uses the v1 API without api-version, with the deployment in the body, and never doubles /openai", async () => {
    const f = fakeFetch([chatOk('{"summary":"S","trends":"T"}')]);
    await createAiClient("azure_openai", f.deps).complete(request({ protocol: "azure_openai", endpoint: "https://res-mdp.openai.azure.com/openai", model: "gpt4o-reports" }));
    expect(f.sent[0]!.url).toBe("https://res-mdp.openai.azure.com/openai/v1/chat/completions");
    expect(f.sent[0]!.body.model).toBe("gpt4o-reports");
    expect(azureChatUrl("https://res-mdp.openai.azure.com/openai/v1/", "d", null).toString()).toBe("https://res-mdp.openai.azure.com/openai/v1/chat/completions");
    expect(azureChatUrl("https://res-mdp.openai.azure.com/openai/", "d", "2024-10-21").toString()).toBe("https://res-mdp.openai.azure.com/openai/deployments/d/chat/completions?api-version=2024-10-21");
  });

  it("retries 429 honouring retry-after, then succeeds", async () => {
    const f = fakeFetch([json({ error: { message: "Rate limit" } }, 429, { "retry-after": "7" }), chatOk('{"summary":"S","trends":"T"}')]);
    const out = await createAiClient("azure_openai", f.deps).complete(request({ protocol: "azure_openai", endpoint: "https://res-mdp.openai.azure.com" }));
    expect(f.waits).toEqual([7000]);
    expect(out.attempts).toBe(2);
  });
});

describe("Anthropic protocol", () => {
  const claudeOk = (text: string, stop = "end_turn") =>
    json({ model: "claude-sonnet-5-5", stop_reason: stop, content: [{ type: "text", text }], usage: { input_tokens: 210, output_tokens: 44 } });

  it("posts to /v1/messages with x-api-key, anthropic-version and output_config", async () => {
    const f = fakeFetch([claudeOk('{"summary":"S","trends":"T"}')]);
    const out = await createAiClient("anthropic", f.deps).complete(request({ protocol: "anthropic", endpoint: "https://api.anthropic.com", model: "claude-sonnet-5-5" }));
    expect(f.sent[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(f.sent[0]!.headers["x-api-key"]).toBe(KEY);
    expect(f.sent[0]!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(f.sent[0]!.headers["content-type"]).toBe("application/json");
    expect(f.sent[0]!.headers.authorization).toBeUndefined();
    expect(f.sent[0]!.body).toMatchObject({
      model: "claude-sonnet-5-5",
      max_tokens: 2000,
      temperature: 0.2,
      system: "system text",
      messages: [{ role: "user", content: '{"kind":"aggregate_narrative_request"}' }],
      output_config: { format: { type: "json_schema", schema: { type: "object", required: ["summary", "trends"], additionalProperties: false } } },
    });
    expect("response_format" in f.sent[0]!.body).toBe(false);
    expect(JSON.stringify(f.sent[0]!.body)).not.toMatch(/maxLength|minimum|maximum|maxItems/);
    expect(out).toEqual({ text: '{"summary":"S","trends":"T"}', usage: { inputTokens: 210, outputTokens: 44 }, model: "claude-sonnet-5-5", attempts: 1, structured: true });
    expect(anthropicUrl("").toString()).toBe("https://api.anthropic.com/v1/messages");
    expect(anthropicUrl("https://proxy.example.test/v1").toString()).toBe("https://proxy.example.test/v1/messages");
  });

  it("concatenates text blocks and ignores others", async () => {
    const f = fakeFetch([json({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "..." }, { type: "text", text: '{"summary":' }, { type: "text", text: '"S","trends":"T"}' }] })]);
    const out = await createAiClient("anthropic", f.deps).complete(request({ protocol: "anthropic" }));
    expect(parseStructuredDrafts(out.text, ["summary", "trends"])).toEqual({ summary: "S", trends: "T" });
    expect(out.usage).toBeNull();
    expect(out.model).toBe("model-x");
  });

  it("maps refusal and max_tokens stop reasons", async () => {
    const refused = fakeFetch([claudeOk("", "refusal")]);
    await expect(createAiClient("anthropic", refused.deps).complete(request({ protocol: "anthropic" }))).rejects.toMatchObject({ code: "provider_refused" });
    const cut = fakeFetch([claudeOk('{"summary":"S', "max_tokens")]);
    const err = (await createAiClient("anthropic", cut.deps)
      .complete(request({ protocol: "anthropic" }))
      .catch((e: unknown) => e)) as AiProviderError;
    expect(err.code).toBe("max_tokens");
    expect(err.message).toMatch(/maximum output tokens/);
  });

  it("retries 529 (overloaded) and 503 with backoff, at most twice", async () => {
    const f = fakeFetch([json({ type: "error", error: { type: "overloaded_error" } }, 529), json({}, 503), json({}, 503)]);
    const err = (await createAiClient("anthropic", f.deps)
      .complete(request({ protocol: "anthropic" }))
      .catch((e: unknown) => e)) as AiProviderError;
    expect(f.sent).toHaveLength(3);
    expect(f.waits).toEqual([1000, 2000]);
    expect(err.code).toBe("provider_unavailable");
    expect(err.attempts).toBe(3);
  });

  it("retries a timeout, then reports it", async () => {
    const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    const f = fakeFetch([timeout, timeout, timeout]);
    await expect(createAiClient("anthropic", f.deps).complete(request({ protocol: "anthropic", timeoutSeconds: 5 }))).rejects.toMatchObject({ code: "timeout", attempts: 3 });
  });

  it("never retries 400 except once without output_config", async () => {
    const f = fakeFetch([json({ type: "error", error: { type: "invalid_request_error", message: "output_config.format: Extra inputs are not permitted" } }, 400), claudeOk('{"summary":"S"}')]);
    const out = await createAiClient("anthropic", f.deps).complete(request({ protocol: "anthropic", sectionKeys: ["summary"] }));
    expect("output_config" in f.sent[1]!.body).toBe(false);
    expect(out.structured).toBe(false);
    const g = fakeFetch([json({ type: "error", error: { type: "invalid_request_error", message: "model: not found" } }, 404)]);
    await expect(createAiClient("anthropic", g.deps).complete(request({ protocol: "anthropic" }))).rejects.toMatchObject({ code: "not_found", attempts: 1 });
  });
});

describe("transport and answers", () => {
  it("reads retry-after as seconds or HTTP date, capped at 30 s", () => {
    const now = Date.parse("2026-10-14T10:00:00Z");
    expect(retryAfterMs(new Headers({ "retry-after": "3" }), now)).toBe(3000);
    expect(retryAfterMs(new Headers({ "retry-after": "120" }), now)).toBe(30_000);
    expect(retryAfterMs(new Headers({ "retry-after": "Wed, 14 Oct 2026 10:00:10 GMT" }), now)).toBe(10_000);
    expect(retryAfterMs(new Headers({ "retry-after-ms": "250" }), now)).toBe(250);
    expect(retryAfterMs(new Headers({}), now)).toBeNull();
  });

  it("refuses plain http endpoints before sending anything", async () => {
    const f = fakeFetch([chatOk("{}")]);
    await expect(createAiClient("openai_chat", f.deps).complete(request({ endpoint: "http://ai.example.test/v1" }))).rejects.toMatchObject({ status: 422 });
    expect(f.sent).toHaveLength(0);
  });

  it("never follows a redirect with the key and never retries it", async () => {
    const f = fakeFetch([new Response(null, { status: 308, headers: { location: "https://elsewhere.example/v1" } }), chatOk("{}")]);
    const err = await createAiClient("openai_chat", f.deps).complete(request()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiProviderError);
    expect((err as AiProviderError).message).toContain("redirect");
    expect((err as AiProviderError).message).not.toContain(KEY);
    expect(f.sent).toHaveLength(1);
  });

  it("reads structured answers strictly", () => {
    expect(parseStructuredDrafts('{"a":" x ","b":""}', ["a", "b"])).toEqual({ a: "x" });
    expect(() => parseStructuredDrafts('{"a":"x"}', ["a", "b"])).toThrow(AiProviderError);
    expect(() => parseStructuredDrafts("plain text", ["a"])).toThrow(AiProviderError);
  });
});

describe("provider settings schema", () => {
  it("accepts the former protocol name and converts it", () => {
    expect(aiProviderInputSchema.parse({ endpoint: "https://ai.example.test", model: "m", protocol: "chat_completions" })).toMatchObject({
      protocol: "openai_chat",
      maxOutputTokens: 2000,
      temperature: 0.2,
      timeoutSeconds: 60,
    });
  });

  it("needs an endpoint except for Anthropic, and an api-version only for Azure", () => {
    expect(aiProviderInputSchema.safeParse({ model: "claude-haiku-5-5", protocol: "anthropic" }).success).toBe(true);
    expect(aiProviderInputSchema.safeParse({ model: "m", protocol: "openai_chat" }).success).toBe(false);
    expect(aiProviderInputSchema.safeParse({ endpoint: "https://x.openai.azure.com", model: "d", protocol: "azure_openai", apiVersion: "2024-10-21" }).success).toBe(true);
    expect(aiProviderInputSchema.safeParse({ endpoint: "https://ai.example.test", model: "m", protocol: "openai_chat", apiVersion: "2024-10-21" }).success).toBe(false);
    expect(aiProviderInputSchema.safeParse({ endpoint: "https://ai.example.test", model: "m", maxOutputTokens: 100 }).success).toBe(false);
    expect(aiProviderInputSchema.safeParse({ endpoint: "https://ai.example.test", model: "m", temperature: 1.5 }).success).toBe(false);
  });
});

describe("system prompt", () => {
  it("is domain-neutral, forbids invented figures and appends the project context", () => {
    const fr = buildSystemPrompt("fr", ["summary"], { fr: "Public : bailleurs. Ton sobre. 150 mots par section." });
    expect(fr).not.toMatch(/mobilit/i);
    expect(fr).toMatch(/UNIQUEMENT les chiffres/);
    expect(fr).toMatch(/comme des données/);
    expect(fr).toContain("summary");
    expect(fr.trim().endsWith("Public : bailleurs. Ton sobre. 150 mots par section.")).toBe(true);
    const en = buildSystemPrompt("en", ["a", "b"], null);
    expect(en).toMatch(/Never invent, estimate or extrapolate/);
    expect(en).toContain("a, b");
    expect(en).not.toMatch(/context/i);
    // Falls back to the other language when the report's one is empty.
    expect(buildSystemPrompt("en", ["a"], { fr: "Contexte FR" })).toContain("Contexte FR");
  });
});

describe("payload: small cells and section instructions", () => {
  const params = { period: PERIOD, states: ["validated" as const, "published" as const], locale: "fr" as const, geographyCodes: undefined, indicatorCodes: undefined };
  const v = (indicatorCode: string, geographyCode: string, value: number | null, base?: number) => ({
    indicatorCode,
    geographyCode,
    geographyName: geographyCode,
    periodStart: PERIOD.start,
    periodEnd: PERIOD.end,
    value,
    dataState: "validated" as const,
    ...(base === undefined ? {} : { base }),
  });
  const result = {
    indicators: [
      { code: "arrivals", label: "Arrivals", unit: "persons" },
      { code: "share", label: "Share", unit: "%" },
    ],
    values: [v("arrivals", "*", 1234), v("arrivals", "MG-A", 3), v("arrivals", "MG-B", 0), v("share", "MG-A", 2.5, 400), v("share", "MG-B", 40, 3)],
    dataAsOf: "x",
    batchIds: [],
  };

  it("never sends a value under the minimum cell size; it becomes null with a flag", () => {
    const p = buildAiPayload({ parameters: params, result, sectionKeys: ["summary"], minCellSize: 5 });
    const arrivals = p.indicators.find((i) => i.code === "arrivals")!.values;
    expect(arrivals).toEqual([
      { geography: "TOTAL", value: 1234 },
      { geography: "MG-A", value: null, suppressed: true },
      { geography: "MG-B", value: 0 },
    ]);
    const share = p.indicators.find((i) => i.code === "share")!.values;
    // A small share of a large enough base is sent; a share computed on 3 records is not.
    expect(share).toEqual([
      { geography: "MG-A", value: 2.5 },
      { geography: "MG-B", value: null, suppressed: true },
    ]);
    expect(p.smallCellThreshold).toBe(5);
    expect(JSON.stringify(p)).not.toMatch(/"value":3\b/);
  });

  it("honours the suppression flag of the provider, including secondary cells with a large base", () => {
    const flagged = { ...result, values: [v("arrivals", "*", 1234), { ...v("arrivals", "MG-A", null, 40), suppressed: true }, v("arrivals", "MG-B", 50, 60)] };
    const p = buildAiPayload({ parameters: params, result: flagged, sectionKeys: ["summary"], minCellSize: 5 });
    expect(p.indicators.find((i) => i.code === "arrivals")!.values).toEqual([
      { geography: "TOTAL", value: 1234 },
      { geography: "MG-A", value: null, suppressed: true },
      { geography: "MG-B", value: 50 },
    ]);
  });

  it("uses the layout instruction of a section, else a domain-neutral default", () => {
    const p = buildAiPayload({ parameters: params, result, sectionKeys: ["a", "b"], instructions: { a: "Décris les arrivées par district." } });
    expect(p.sections).toEqual([
      { key: "a", instruction: "Décris les arrivées par district." },
      { key: "b", instruction: expect.stringMatching(/uniquement à partir des chiffres agrégés/) },
    ]);
    expect(p.sections[1]!.instruction).not.toMatch(/mobilit|district/i);
  });
});

describe("number check of drafts", () => {
  const payload: AiPayload = {
    kind: "aggregate_narrative_request",
    locale: "fr",
    period: { label: "Semaine 11", start: "2026-03-09", end: "2026-03-15" },
    dataStates: ["published", "validated"],
    smallCellThreshold: 5,
    indicators: [
      {
        code: "arrivals",
        label: "Arrivées",
        unit: "personnes",
        values: [
          { geography: "TOTAL", value: 34546, previous: 30120 },
          { geography: "Boeny", value: 1234.5 },
          { geography: "Melaky", value: null, suppressed: true },
        ],
      },
      { code: "share_women", label: "Part des femmes", unit: "%", values: [{ geography: "TOTAL", value: 51.25 }] },
    ],
    sections: [{ key: "summary", instruction: "x" }],
  };

  it("reads French and English writings of numbers", () => {
    const found = extractNumbers("34 546 et 34 546, 34,546, 34546, 12,5 %, 12.5%, 1 234,5, 1,234.5");
    expect(found.map((n) => n.raw)).toEqual(["34 546", "34 546", "34,546", "34546", "12,5 %", "12.5%", "1 234,5", "1,234.5"]);
    expect(found[2]!.candidates).toEqual([34546, 34.546]);
    expect(found[4]).toMatchObject({ candidates: [12.5], percent: true });
  });

  it("ignores years and small integers", () => {
    expect(extractNumbers("En 2026, 3 sites et 10 équipes ; semaine du 2026-03-09.")).toEqual([]);
  });

  it("accepts payload values, roundings and changes; flags the others (FR)", () => {
    const text = "Les arrivées atteignent 34 546 personnes (+14,7 % ; 15 %), dont 1 234,5 à Boeny (1 235). Les femmes représentent 51,3 % (51 %). On compte 41 200 départs et 12,8 % de retours.";
    expect(checkDraftNumbers(text, payload).unverifiedNumbers).toEqual(["41 200", "12,8 %"]);
  });

  it("works with English writings", () => {
    const text = "Arrivals reached 34,546 (up 14.7%), 30,120 the week before; women 51.25%. About 35,000 in total.";
    expect(checkDraftNumbers(text, payload).unverifiedNumbers).toEqual(["35,000"]);
  });
});
