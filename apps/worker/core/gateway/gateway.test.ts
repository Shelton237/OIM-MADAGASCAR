import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DeliveryError,
  parseMetaStatuses,
  twilioSignature,
  verifyMetaSignature,
  verifyTwilioSignature,
  verifyWebhookSignature,
  type DispatchChannelConfig,
  type OutboundMessage,
} from "@mdp/db";
import { BefianaSmsAdapter, EmailAdapter, HttpJsonSmsAdapter, TeamsAdapter, TwilioSmsAdapter, WebhookAdapter, WhatsAppCloudAdapter, whatsappPayload } from "./adapters";
import type { FetchLike } from "./http";
import { renderEmail, shortText, templateVariables } from "./render";

/** Fake fetch recording every request. */
function fakeFetch(status = 200, body: unknown = {}) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    return { status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
  };
  return { fn, calls };
}

const alertPayload = {
  thresholdName: "Hausse",
  indicatorName: { fr: "Cas suspects", en: "Suspected cases" },
  unit: null,
  targetName: "Mahajanga I",
  targetLevel: "district",
  ruleType: "absolute",
  value: 12,
  baseline: null,
  changePct: null,
  windowStart: "2026-10-10",
  windowEnd: "2026-10-12",
  severity: "critical",
  link: "/?alert=a1",
};

const message = (over: Partial<OutboundMessage> = {}): OutboundMessage => ({
  outboxIds: [7],
  source: "alert",
  event: "alert_raised",
  channel: "sms",
  priority: "critical",
  locale: "fr",
  recipient: { userId: "u1", name: "Ana", email: "ana@example.test", phone: "+261320000043" },
  payload: alertPayload,
  link: "https://mdp.example.test/?alert=a1",
  ackLink: "https://mdp.example.test/a/tok123",
  digest: null,
  code: null,
  ...over,
});

const config = (over: Partial<DispatchChannelConfig>): DispatchChannelConfig => ({
  id: "11111111-1111-4111-8111-111111111111",
  channel: "sms",
  provider: "twilio",
  name: "SMS",
  settings: {},
  secrets: {},
  monthlyCapUnits: null,
  quietHours: null,
  ...over,
});

describe("message wording", () => {
  it("short texts carry one line and the acknowledgement link, no respondent data", () => {
    const t = shortText(message());
    expect(t).toContain("CRITIQUE");
    expect(t).toContain("Mahajanga I");
    expect(t).toContain("https://mdp.example.test/a/tok123");
    expect(t).not.toMatch(/\n/);
  });
  it("renders the verification code and digests", () => {
    expect(shortText(message({ event: "contact_verification", source: "system", code: "123456", payload: { link: "/" } }))).toContain("123456");
    const digest = message({
      digest: [
        { event: "dataset_validated", payload: { datasetCode: "S1", projectName: "P", link: "/validation?lot=1" }, link: "https://x/1" },
        { event: "comment_added", payload: { datasetCode: "S2", projectName: "P", link: "/validation?lot=2" }, link: "https://x/2" },
      ],
    });
    expect(shortText(digest)).toContain("2 notifications");
    const mail = renderEmail({ ...digest, channel: "email" }, "https://x");
    expect(mail.subject).toContain("2 notifications");
    expect(mail.text).toContain("https://x/2");
  });
  it("alert e-mails keep the historical bilingual text and add the acknowledgement link", () => {
    const mail = renderEmail(message({ channel: "email" }), "https://mdp.example.test");
    expect(mail.subject).toContain("CRITIQUE / CRITICAL");
    expect(mail.text).toContain("Suspected cases");
    expect(mail.text).toContain("Acknowledge: https://mdp.example.test/a/tok123");
  });
  it("strips line breaks from template variables", () => {
    const v = templateVariables(message({ payload: { ...alertPayload, targetName: "A\nB\tC" } }));
    expect(v.title).not.toMatch(/[\n\t]/);
  });
});

describe("e-mail adapter", () => {
  it("sends through the single SMTP sender", async () => {
    const sendRaw = vi.fn().mockResolvedValue(undefined);
    await new EmailAdapter({ sendRaw }, "https://x").send(message({ channel: "email" }));
    expect(sendRaw).toHaveBeenCalledWith(expect.objectContaining({ to: ["ana@example.test"] }));
  });
});

describe("Teams adapter", () => {
  it("posts an Adaptive Card to the workflow URL kept as a secret", async () => {
    const f = fakeFetch(202);
    await new TeamsAdapter(f.fn).send(message({ channel: "teams", ackLink: null }), config({ channel: "teams", provider: "teams_workflow", secrets: { url: "https://prod.westeurope.logic.azure.com/workflows/x?sig=abc" } }));
    expect(f.calls[0]?.url).toContain("logic.azure.com");
    const body = JSON.parse(f.calls[0]!.body!);
    expect(body.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(body.attachments[0].content.actions[0].url).toBe("https://mdp.example.test/?alert=a1");
  });
  it("refuses a missing URL permanently", async () => {
    await expect(new TeamsAdapter(fakeFetch().fn).send(message(), config({ channel: "teams", provider: "teams_workflow" }))).rejects.toMatchObject({ permanent: true });
  });
});

describe("webhook adapter", () => {
  it("signs the body with HMAC-SHA256 over timestamp and body", async () => {
    const f = fakeFetch(200);
    const now = new Date("2026-10-14T08:00:00Z");
    await new WebhookAdapter(f.fn, () => now).send(message({ channel: "webhook" }), config({ channel: "webhook", provider: "webhook_hmac", settings: { url: "https://hooks.example.test/mdp" }, secrets: { signingSecret: "s3cret-s3cret" } }));
    const call = f.calls[0]!;
    expect(call.url).toBe("https://hooks.example.test/mdp");
    const ts = call.headers["x-mdp-timestamp"]!;
    expect(call.headers["x-mdp-signature"]).toBe(`sha256=${createHmac("sha256", "s3cret-s3cret").update(`${ts}.${call.body}`).digest("hex")}`);
    expect(verifyWebhookSignature("s3cret-s3cret", ts, call.body!, call.headers["x-mdp-signature"]!, { now })).toBe(true);
    expect(verifyWebhookSignature("other", ts, call.body!, call.headers["x-mdp-signature"]!, { now })).toBe(false);
    expect(JSON.parse(call.body!)).toMatchObject({ event: "alert_raised", priority: "critical", link: "https://mdp.example.test/?alert=a1" });
  });
});

describe("Twilio-compatible SMS adapter", () => {
  const cfg = config({ settings: { baseUrl: "https://api.twilio.com", accountSid: "AC0123456789abcdef", from: "+15005550006", unitCost: 2, statusCallback: true }, secrets: { authToken: "tok-tok-tok-tok" } });
  it("posts a form with basic auth and records sid, status and cost", async () => {
    const f = fakeFetch(201, { sid: "SM123", status: "queued", num_segments: "2" });
    const r = await new TwilioSmsAdapter(f.fn, "https://mdp.example.test").send(message(), cfg);
    const call = f.calls[0]!;
    expect(call.url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC0123456789abcdef/Messages.json");
    expect(call.headers.authorization).toBe(`Basic ${Buffer.from("AC0123456789abcdef:tok-tok-tok-tok").toString("base64")}`);
    const form = new URLSearchParams(call.body);
    expect(form.get("To")).toBe("+261320000043");
    expect(form.get("From")).toBe("+15005550006");
    expect(form.get("StatusCallback")).toBe(`https://mdp.example.test/api/core/notifications/webhooks/twilio/${cfg.id}`);
    expect(r).toEqual({ providerMessageId: "SM123", providerStatus: "queued", costUnits: 4 });
  });
  it("classifies errors without echoing the provider message (it may contain the number)", async () => {
    const f = fakeFetch(400, { code: 21211, message: "The 'To' number +261320000043 is not a valid phone number." });
    const err = await new TwilioSmsAdapter(f.fn, "https://x").send(message(), cfg).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DeliveryError);
    expect(err).toMatchObject({ permanent: true, code: "21211" });
    expect((err as Error).message).not.toContain("+261");
    const busy = await new TwilioSmsAdapter(fakeFetch(429).fn, "https://x").send(message(), cfg).catch((e: unknown) => e);
    expect(busy).toMatchObject({ permanent: false });
  });
});

describe("HTTP JSON SMS adapter (local aggregator)", () => {
  const cfg = config({
    provider: "http_json",
    settings: {
      url: "https://sms.aggregator.test/v1/send",
      method: "POST",
      headers: { Authorization: "Bearer {{secret}}" },
      bodyTemplate: '{"to":"{{to}}","from":"{{from}}","message":"{{text}}"}',
      from: "MDP",
      messageIdPath: "data.id",
      unitCost: 1,
    },
    secrets: { secret: "agg-key" },
  });
  it("fills the template with JSON-escaped values and reads the message id", async () => {
    const f = fakeFetch(200, { data: { id: "m-9" } });
    const m = message({ payload: { ...alertPayload, targetName: 'Quote " and \\ backslash' } });
    const r = await new HttpJsonSmsAdapter(f.fn).send(m, cfg);
    const call = f.calls[0]!;
    expect(call.headers.authorization).toBe("Bearer agg-key");
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({ to: "+261320000043", from: "MDP" });
    expect(body.message).toContain('Quote " and \\ backslash');
    expect(r.providerMessageId).toBe("m-9");
  });
});

describe("BEFIANA SMS adapter", () => {
  const cfg = config({ provider: "befiana", settings: { baseUrl: "https://api.befiana.cloud", unitCost: 1 }, secrets: { apiKey: "bef-key" } });
  it("posts the national number and the text with the raw key, and reads the message id", async () => {
    const f = fakeFetch(200, { id: "befiana-123" });
    const r = await new BefianaSmsAdapter(f.fn).send(message(), cfg);
    const call = f.calls[0]!;
    expect(call.url).toBe("https://api.befiana.cloud/api/smsko/v1/send/");
    expect(call.headers.authorization).toBe("bef-key");
    const body = JSON.parse(call.body!);
    expect(body.phone_number).toBe("320000043");
    expect(typeof body.message).toBe("string");
    expect(body.message.length).toBeGreaterThan(0);
    expect(r.providerMessageId).toBe("befiana-123");
  });
  it("refuses a number outside Madagascar before calling the provider", async () => {
    const f = fakeFetch(200, {});
    const m = message();
    const err = await new BefianaSmsAdapter(f.fn).send({ ...m, recipient: { ...m.recipient, phone: "+33612345678" } }, cfg).catch((e: unknown) => e);
    expect(err).toMatchObject({ permanent: true, code: "befiana_unsupported_number" });
    expect(f.calls).toHaveLength(0);
  });
  it("treats an error member or a missing key as a permanent failure, without echoing the provider text", async () => {
    const rejected = await new BefianaSmsAdapter(fakeFetch(200, { error: "Failed to send SMS.", meta: "0320000043" }).fn).send(message(), cfg).catch((e: unknown) => e);
    expect(rejected).toMatchObject({ permanent: true, code: "befiana_rejected" });
    expect((rejected as Error).message).not.toContain("0320000043");
    const noKey = await new BefianaSmsAdapter(fakeFetch(200).fn).send(message(), config({ provider: "befiana", settings: {}, secrets: {} })).catch((e: unknown) => e);
    expect(noKey).toMatchObject({ permanent: true });
    const unauthorised = await new BefianaSmsAdapter(fakeFetch(401, { error: "Invalid API key." }).fn).send(message(), cfg).catch((e: unknown) => e);
    expect(unauthorised).toBeInstanceOf(DeliveryError);
    expect(unauthorised).toMatchObject({ permanent: true });
  });
});

describe("provider callbacks", () => {
  it("checks the WhatsApp X-Hub-Signature-256 and reads delivery statuses only", () => {
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            { value: { statuses: [{ id: "wamid.1", status: "failed", timestamp: "1760430000", errors: [{ code: 131026 }] }], messages: [{ from: "261320000043", text: { body: "OK" } }] } },
          ],
        },
      ],
    });
    const sig = `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}`;
    expect(verifyMetaSignature("app-secret", body, sig)).toBe(true);
    expect(verifyMetaSignature("app-secret", `${body} `, sig)).toBe(false);
    expect(verifyMetaSignature("app-secret", body, null)).toBe(false);
    expect(parseMetaStatuses(JSON.parse(body))).toEqual([{ providerMessageId: "wamid.1", status: "failed", errorCode: "131026", occurredAt: new Date(1760430000 * 1000) }]);
  });
  it("checks the Twilio signature over the public URL and the sorted parameters", () => {
    const params = { MessageSid: "SM1", MessageStatus: "delivered", AccountSid: "AC1" };
    const url = "https://mdp.example.test/api/core/notifications/webhooks/twilio/abc";
    const expected = createHmac("sha1", "tok").update(`${url}AccountSidAC1MessageSidSM1MessageStatusdelivered`).digest("base64");
    expect(twilioSignature("tok", url, params)).toBe(expected);
    expect(verifyTwilioSignature("tok", url, params, expected)).toBe(true);
    expect(verifyTwilioSignature("tok", `${url}x`, params, expected)).toBe(false);
  });
});

describe("WhatsApp Cloud API adapter", () => {
  const cfg = config({
    channel: "whatsapp",
    provider: "meta_cloud",
    settings: {
      apiVersion: "v21.0",
      phoneNumberId: "1234567890",
      templates: {
        alert_raised: { name: "mdp_alert", language: "auto", params: ["title", "link"] },
        contact_verification: { name: "mdp_code", language: "fr", params: ["code"], codeButton: true },
      },
      unitCost: 1,
    },
    secrets: { accessToken: "EAAG-token", appSecret: "app", verifyToken: "verify" },
  });
  it("sends an approved template with body parameters and a bearer token", async () => {
    const f = fakeFetch(200, { messaging_product: "whatsapp", messages: [{ id: "wamid.ABC" }] });
    const r = await new WhatsAppCloudAdapter(f.fn).send(message({ channel: "whatsapp" }), cfg);
    const call = f.calls[0]!;
    expect(call.url).toBe("https://graph.facebook.com/v21.0/1234567890/messages");
    expect(call.headers.authorization).toBe("Bearer EAAG-token");
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({ messaging_product: "whatsapp", to: "261320000043", type: "template", template: { name: "mdp_alert", language: { code: "fr" } } });
    expect(body.template.components[0].parameters[1].text).toBe("https://mdp.example.test/a/tok123");
    expect(r.providerMessageId).toBe("wamid.ABC");
  });
  it("passes the code to an authentication template's button", () => {
    const body = whatsappPayload(message({ channel: "whatsapp", event: "contact_verification", source: "system", code: "654321", payload: { link: "/" } }), cfg) as { template: { components: { type: string; parameters: { text: string }[] }[] } };
    expect(body.template.components.map((c) => c.type)).toEqual(["body", "button"]);
    expect(body.template.components[1]!.parameters[0]!.text).toBe("654321");
  });
  it("fails permanently without a template for the event (business-initiated messages need one)", async () => {
    await expect(new WhatsAppCloudAdapter(fakeFetch().fn).send(message({ channel: "whatsapp", event: "dataset_validated" }), cfg)).rejects.toMatchObject({ permanent: true, code: "template_missing" });
  });
});
