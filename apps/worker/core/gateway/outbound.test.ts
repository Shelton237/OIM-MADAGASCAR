import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuardedFetch, DeliveryError, type DispatchChannelConfig, type FetchFn, type LookupAll, type OutboundMessage } from "@mdp/db";
import { buildChannelAdapters } from "../index";
import { HttpJsonSmsAdapter, TeamsAdapter, WebhookAdapter } from "./adapters";

/**
 * Server-side request forgery guard of the notification gateway (ADR-0022, audit finding SEC-01): every channel URL is
 * set by an administrator, so the adapters only reach public HTTPS addresses and never follow a redirect.
 */

const LABEL = "Notification channel URL";

const message = (over: Partial<OutboundMessage> = {}): OutboundMessage => ({
  outboxIds: [7],
  source: "system",
  event: "channel_test",
  channel: "webhook",
  priority: "normal",
  locale: "fr",
  recipient: { userId: "u1", name: "Ana", email: "ana@example.test", phone: "+261320000043" },
  payload: { link: "/admin/notifications" },
  link: "https://mdp.example.test/admin/notifications",
  ackLink: null,
  digest: null,
  code: null,
  ...over,
});

const config = (over: Partial<DispatchChannelConfig>): DispatchChannelConfig => ({
  id: "11111111-1111-4111-8111-111111111111",
  channel: "webhook",
  provider: "webhook_hmac",
  name: "Hook",
  settings: {},
  secrets: {},
  monthlyCapUnits: null,
  quietHours: null,
  ...over,
});

const webhookConfig = (url: string) => config({ settings: { url }, secrets: { signingSecret: "s3cret-s3cret" } });

const httpJsonConfig = (url: string, headers: Record<string, string> = { Authorization: "Bearer {{secret}}" }) =>
  config({
    channel: "sms",
    provider: "http_json",
    name: "SMS",
    settings: { url, method: "POST", headers, bodyTemplate: '{"to":"{{to}}","message":"{{text}}"}', unitCost: 1 },
    secrets: { secret: "agg-key" },
  });

/** Inner fetch recording every call (URL and init as the guard passes them). */
function recorder(status = 200, headers: Record<string, string> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const inner: FetchFn = async (input, init) => {
    calls.push({ url: String(input), init });
    return new Response(status >= 300 && status < 400 ? null : "{}", { status, headers });
  };
  return { inner, calls };
}

const lookupTo =
  (address: string): LookupAll =>
  async () => [{ address, family: address.includes(":") ? 6 : 4 }];

/** Guarded fetch as the gateway builds it, with an injected inner fetch and resolver. */
const guarded = (inner: FetchFn, lookup: LookupAll = lookupTo("93.184.216.34")) => createGuardedFetch({ label: LABEL, inner, lookup, env: {} });

async function refusal(p: Promise<unknown>): Promise<DeliveryError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DeliveryError);
  return err as DeliveryError;
}

describe("notification channels behind the outbound guard", () => {
  it.each(["https://127.0.0.1/hook", "https://10.0.0.5/hook", "https://169.254.169.254/latest/meta-data/", "https://[::1]/hook", "https://localhost/hook"])(
    "refuses the literal non-public address %s permanently, without any call",
    async (url) => {
      const r = recorder();
      const err = await refusal(new WebhookAdapter(guarded(r.inner)).send(message(), webhookConfig(url)));
      expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
      expect(err.message).toMatch(/^outbound_refused/);
      expect(r.calls).toHaveLength(0);
    },
  );

  it("refuses a host name that resolves to a private address (injected resolver), without any call", async () => {
    const r = recorder();
    const err = await refusal(new HttpJsonSmsAdapter(guarded(r.inner, lookupTo("10.0.0.5"))).send(message({ channel: "sms" }), httpJsonConfig("https://sms.aggregator.test/v1/send")));
    expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
    expect(err.message).toContain("private_address");
    expect(r.calls).toHaveLength(0);
  });

  it("refuses a Teams URL that resolves to the Docker host gateway", async () => {
    const r = recorder();
    const cfg = config({ channel: "teams", provider: "teams_workflow", secrets: { url: "https://teams.example.test/workflow" } });
    const err = await refusal(new TeamsAdapter(guarded(r.inner, lookupTo("172.17.0.1"))).send(message({ channel: "teams" }), cfg));
    expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
    expect(r.calls).toHaveLength(0);
  });

  it("fails on a 307 answer without a second call (method, body and headers are never replayed)", async () => {
    const r = recorder(307, { location: "http://172.17.0.1/internal" });
    const err = await refusal(new HttpJsonSmsAdapter(guarded(r.inner)).send(message({ channel: "sms" }), httpJsonConfig("https://sms.aggregator.test/v1/send")));
    expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
    expect(err.message).toContain("redirect");
    expect(err.message).not.toContain("agg-key");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.init?.redirect).toBe("manual");
  });

  it("sends to a public HTTPS address with redirects disabled", async () => {
    const r = recorder(200);
    await new WebhookAdapter(guarded(r.inner)).send(message(), webhookConfig("https://hooks.example.test/mdp"));
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.url).toBe("https://hooks.example.test/mdp");
    expect(r.calls[0]!.init).toMatchObject({ method: "POST", redirect: "manual" });
  });
});

describe("HTTP JSON SMS adapter: forbidden headers", () => {
  it.each(["Host", "cookie", "X-Forwarded-For", "x-forwarded-host", "X-Forwarded-Proto"])("refuses the header %s permanently, without any call", async (name) => {
    const r = recorder();
    const cfg = httpJsonConfig("https://sms.aggregator.test/v1/send", { Authorization: "Bearer {{secret}}", [name]: "x" });
    expect(() => HttpJsonSmsAdapter.build(message({ channel: "sms" }), cfg)).toThrow(DeliveryError);
    const err = await refusal(new HttpJsonSmsAdapter(guarded(r.inner)).send(message({ channel: "sms" }), cfg));
    expect(err).toMatchObject({ permanent: true, code: "http_json_forbidden_header" });
    expect(err.message).toContain(name.toLowerCase());
    expect(r.calls).toHaveLength(0);
  });

  it("keeps ordinary headers", () => {
    const req = HttpJsonSmsAdapter.build(message({ channel: "sms" }), httpJsonConfig("https://sms.aggregator.test/v1/send", { Authorization: "Bearer {{secret}}", "X-Api-Version": "2" }));
    expect(req.headers).toMatchObject({ authorization: "Bearer agg-key", "x-api-version": "2", "content-type": "application/json" });
  });
});

describe("buildChannelAdapters() never uses the unguarded global fetch", () => {
  afterEach(() => vi.restoreAllMocks());

  const webhookOf = (lookup?: LookupAll) => buildChannelAdapters({}, { lookup }).find((a) => a.channel === "webhook")!;

  it("does not reach globalThis.fetch for a literal private address", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const err = await refusal(webhookOf().send(message(), webhookConfig("https://127.0.0.1:3001/health/details")));
    expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not reach globalThis.fetch for a name that resolves to a private address", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const err = await refusal(webhookOf(lookupTo("10.0.0.5")).send(message(), webhookConfig("https://hooks.example.test/mdp")));
    expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("reaches globalThis.fetch only through the guard: redirects disabled, a 307 is not followed", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 307, headers: { location: "http://169.254.169.254/" } }));
    const err = await refusal(webhookOf(lookupTo("93.184.216.34")).send(message(), webhookConfig("https://hooks.example.test/mdp")));
    expect(err).toMatchObject({ permanent: true, code: "outbound_refused" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
  });
});
