import { describe, expect, it } from "vitest";
import { createThresholdSchema } from "./analytics";
import {
  channelInputSchema,
  digestWindowEnd,
  befianaLocalNumber,
  fillTemplate,
  httpJsonSettingsSchema,
  isEmailRecipient,
  localParts,
  monthStart,
  nextFallback,
  normalizePhone,
  phoneHint,
  pickPath,
  PROVIDER_SETTINGS,
  providerChannel,
  quietWindow,
  recipientLabel,
  smsSegments,
  thresholdRecipientSchema,
  whatsappSettingsSchema,
} from "./notifications";

describe("quiet hours", () => {
  const qh = { start: "21:00", end: "07:00", tz: "UTC" };
  it("covers a window crossing midnight and says when it ends", () => {
    const at = new Date("2026-10-14T23:30:00Z");
    const w = quietWindow(at, qh);
    expect(w).toEqual({ quiet: true, endsAt: new Date("2026-10-15T07:00:00Z") });
    expect(quietWindow(new Date("2026-10-14T06:59:00Z"), qh)).toEqual({ quiet: true, endsAt: new Date("2026-10-14T07:00:00Z") });
    expect(quietWindow(new Date("2026-10-14T07:00:00Z"), qh)).toEqual({ quiet: false });
    expect(quietWindow(new Date("2026-10-14T12:00:00Z"), qh)).toEqual({ quiet: false });
  });
  it("follows the time zone (Antananarivo is UTC+3) and ignores an empty window", () => {
    const mg = { start: "21:00", end: "07:00", tz: "Indian/Antananarivo" };
    expect(quietWindow(new Date("2026-10-14T19:00:00Z"), mg)).toEqual({ quiet: true, endsAt: new Date("2026-10-15T04:00:00Z") });
    expect(quietWindow(new Date("2026-10-14T17:00:00Z"), mg)).toEqual({ quiet: false });
    expect(quietWindow(new Date(), { start: "08:00", end: "08:00", tz: "UTC" })).toEqual({ quiet: false });
    expect(quietWindow(new Date(), null)).toEqual({ quiet: false });
  });
});

describe("digests and caps", () => {
  it("ends hourly windows on the next full hour and daily windows at the configured local hour", () => {
    expect(digestWindowEnd(new Date("2026-10-14T10:20:00Z"), "hourly", "UTC")).toEqual(new Date("2026-10-14T11:00:00Z"));
    expect(digestWindowEnd(new Date("2026-10-14T23:59:00Z"), "hourly", "UTC")).toEqual(new Date("2026-10-15T00:00:00Z"));
    // 07:00 in Antananarivo is 04:00 UTC.
    expect(digestWindowEnd(new Date("2026-10-14T02:00:00Z"), "daily", "Indian/Antananarivo", 7)).toEqual(new Date("2026-10-14T04:00:00Z"));
    expect(digestWindowEnd(new Date("2026-10-14T05:00:00Z"), "daily", "Indian/Antananarivo", 7)).toEqual(new Date("2026-10-15T04:00:00Z"));
  });
  it("computes the start of the month in the country's time zone", () => {
    expect(monthStart(new Date("2026-10-14T10:20:00Z"), "UTC")).toEqual(new Date("2026-10-01T00:00:00Z"));
    expect(monthStart(new Date("2026-10-31T22:30:00Z"), "Indian/Antananarivo")).toEqual(new Date("2026-10-31T21:00:00Z"));
    expect(localParts(new Date("2026-10-31T22:30:00Z"), "Indian/Antananarivo")).toMatchObject({ month: 11, day: 1, hour: 1 });
  });
});

describe("fallback chain", () => {
  it("goes WhatsApp, SMS, e-mail", () => {
    expect(nextFallback("whatsapp")).toBe("sms");
    expect(nextFallback("sms")).toBe("email");
    expect(nextFallback("email")).toBeNull();
    expect(nextFallback("teams")).toBeNull();
  });
});

describe("phone numbers and SMS", () => {
  it("normalises to E.164 and never shows the number", () => {
    expect(normalizePhone("+261 32 72 336 43")).toBe("+261327233643");
    expect(normalizePhone("00261 (32) 72-336.43")).toBe("+261327233643");
    expect(normalizePhone("0327233643")).toBeNull();
    expect(normalizePhone("+0123")).toBeNull();
    expect(phoneHint("+261327233643")).toBe("•••• 43");
  });
  it("counts GSM-7 and UCS-2 segments", () => {
    expect(smsSegments("a".repeat(160))).toBe(1);
    expect(smsSegments("a".repeat(161))).toBe(2);
    expect(smsSegments("é".repeat(160))).toBe(1); // é is in GSM-7
    expect(smsSegments("ő".repeat(71))).toBe(2);
  });
});

describe("HTTP body templates", () => {
  it("escapes values for JSON so a message cannot break out of its field", () => {
    const body = fillTemplate('{"to":"{{to}}","text":"{{ text }}","x":"{{unknown}}"}', { to: "+261", text: 'say "hi"\n\\ ok' }, { json: true });
    expect(JSON.parse(body)).toEqual({ to: "+261", text: 'say "hi"\n\\ ok', x: "" });
    expect(fillTemplate("Bearer {{secret}}", { secret: "k" })).toBe("Bearer k");
  });
  it("reads a provider message id at a dotted path", () => {
    expect(pickPath({ data: { messages: [{ id: "m1" }] } }, "data.messages.0.id")).toBe("m1");
    expect(pickPath({ data: null }, "data.id")).toBeNull();
    expect(pickPath({ id: 5 }, undefined)).toBeNull();
  });
});

describe("threshold recipients", () => {
  it("accepts the historical e-mail entries unchanged next to users and roles", () => {
    expect(thresholdRecipientSchema.parse({ channel: "email", address: "a@b.test" })).toEqual({ channel: "email", address: "a@b.test" });
    expect(thresholdRecipientSchema.parse({ address: "a@b.test" })).toEqual({ channel: "email", address: "a@b.test" });
    const u = thresholdRecipientSchema.parse({ kind: "user", userId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4d" });
    expect(isEmailRecipient(u)).toBe(false);
    expect(recipientLabel(u, { users: { "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4d": "Ana" } })).toBe("Ana");
    expect(thresholdRecipientSchema.safeParse({ kind: "role", role: "administrator" }).success).toBe(false);
    expect(thresholdRecipientSchema.safeParse({ channel: "whatsapp", address: "+261" }).success).toBe(false);
    const t = createThresholdSchema.parse({
      projectId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b",
      name: "t",
      indicatorId: "6f1a2b3c-4d5e-4f60-8a7b-9c0d1e2f3a4c",
      rule: { type: "absolute", value: 1 },
      targetLevel: "district",
      recipients: [{ channel: "email", address: "ops@example.test" }, { kind: "role", role: "project_manager" }],
    });
    expect(t.recipients).toHaveLength(2);
  });
});

describe("channel configuration schemas", () => {
  it("maps providers to channels and validates their settings", () => {
    expect(providerChannel("twilio")).toBe("sms");
    expect(providerChannel("http_json")).toBe("sms");
    expect(providerChannel("befiana")).toBe("sms");
    expect(PROVIDER_SETTINGS.befiana.parse({})).toEqual({ baseUrl: "https://api.befiana.cloud", unitCost: 1 });
    expect(PROVIDER_SETTINGS.befiana.safeParse({ baseUrl: "http://api.befiana.cloud" }).success).toBe(false);
    expect(providerChannel("meta_cloud")).toBe("whatsapp");
    expect(providerChannel("teams_workflow")).toBe("teams");
    expect(PROVIDER_SETTINGS.webhook_hmac.safeParse({ url: "http://insecure.test" }).success).toBe(false);
    expect(httpJsonSettingsSchema.parse({ url: "https://sms.test/send", bodyTemplate: "{}" })).toMatchObject({ method: "POST", headers: {}, unitCost: 1 });
    const wa = whatsappSettingsSchema.parse({ phoneNumberId: "1234567", templates: { alert_raised: { name: "mdp_alert", params: ["title", "link"] } } });
    expect(wa.templates.alert_raised).toEqual({ name: "mdp_alert", language: "auto", params: ["title", "link"], codeButton: false });
    expect(whatsappSettingsSchema.safeParse({ phoneNumberId: "1234567", templates: { alert_raised: { name: "Bad Name" } } }).success).toBe(false);
    expect(channelInputSchema.parse({ provider: "twilio", name: "SMS" })).toMatchObject({ enabled: false, secrets: {}, monthlyCapUnits: null, quietHours: null });
  });
});

describe("BEFIANA national number", () => {
  it("keeps the nine national digits of a Malagasy number, whatever the way it was typed", () => {
    expect(befianaLocalNumber("+261321234567")).toBe("321234567");
    expect(befianaLocalNumber("+261 32 12 345 67")).toBe("321234567");
    expect(befianaLocalNumber("261341234567")).toBe("341234567");
    expect(befianaLocalNumber("0321234567")).toBe("321234567");
    expect(befianaLocalNumber("321234567")).toBe("321234567");
  });
  it("refuses any number BEFIANA does not route", () => {
    expect(befianaLocalNumber("+33612345678")).toBeNull();
    expect(befianaLocalNumber("+237677000000")).toBeNull();
    expect(befianaLocalNumber("0033321234567")).toBeNull();
    expect(befianaLocalNumber("+26132123456")).toBeNull();
    expect(befianaLocalNumber("+261201234567")).toBeNull();
    expect(befianaLocalNumber("")).toBeNull();
    expect(befianaLocalNumber(null)).toBeNull();
  });
});
