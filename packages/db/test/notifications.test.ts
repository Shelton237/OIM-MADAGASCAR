import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acknowledgeWithToken,
  claimNotifications,
  createChannel,
  DeliveryError,
  enqueueNotification,
  escalateAlerts,
  listContacts,
  listDeliveries,
  openSecret,
  peekAckToken,
  recordProviderStatus,
  revokeContact,
  runNotificationDispatch,
  setNotificationPreferences,
  updateChannel,
  updateNotificationSettings,
  upsertContact,
  verifyContact,
  deleteContact,
  type ChannelAdapter,
  type OutboundMessage,
  type SendResult,
} from "../src";
import { auditEvents } from "../src/schema";
import { notificationOutbox, userContacts } from "../src/schema-core";
import { closeDb, ctxOf, describeDb, ensureCountry, makeProject, makeUser, openDb, TEST_URL } from "./helpers";
import type { Db } from "../src/client";
import type { SessionUser } from "../src/context";

/**
 * Notification gateway (ADR-0021): outbox, dispatcher policies, contacts and consent, channel secrets, escalation,
 * acknowledgement links, provider callbacks. Adapters are fakes: no network.
 */

type Row = typeof notificationOutbox.$inferSelect;

describeDb("notification gateway", () => {
  let db: Db;
  let countryId: string;
  let project: Awaited<ReturnType<typeof makeProject>>;
  let admin: SessionUser;
  let manager: SessionUser;
  let analyst: SessionUser;

  beforeAll(async () => {
    db = openDb();
    countryId = await ensureCountry(db, "NG");
    project = await makeProject(db, countryId);
    admin = (await makeUser(db, countryId, { roles: [{ role: "administrator" }] })).user;
    manager = (await makeUser(db, countryId, { roles: [{ role: "project_manager", projectId: project.id }] })).user;
    analyst = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
  });
  afterAll(async () => closeDb(db));

  const rowsOf = (key: string): Promise<Row[]> =>
    db.select().from(notificationOutbox).where(sql`${notificationOutbox.dedupeKey} LIKE ${`${key}%`}`).orderBy(notificationOutbox.id);
  /** Verification codes queued by the contact tests would otherwise be sent (and counted) by the phone adapters below. */
  const cancelCodes = () => db.execute(sql`UPDATE notification_outbox SET status = 'cancelled' WHERE event = 'contact_verification' AND status = 'pending'`);
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

  /** Fake adapter recording the messages of this test file only (rows of other files are acknowledged silently). */
  function fake(channel: ChannelAdapter["channel"], providers: string[], behaviour: (m: OutboundMessage) => SendResult | Promise<SendResult> = () => ({})) {
    const sent: OutboundMessage[] = [];
    const adapter: ChannelAdapter = {
      channel,
      providers,
      async send(m) {
        const r = await behaviour(m);
        sent.push(m);
        return r;
      },
      estimateCost: () => 1,
    };
    return { adapter, sent };
  }

  /** Verified contact without the code flow (the flow itself is tested below). */
  async function verifiedContact(user: SessionUser, channel: "sms" | "whatsapp", phone = "+261320000043") {
    await upsertContact(db, ctxOf(user), { channel, phone, consent: true });
    await db.update(userContacts).set({ verifiedAt: new Date(), codeHash: null }).where(eq(userContacts.userId, user.id));
    await cancelCodes();
  }

  async function makeAlert(severity: "warning" | "critical" = "critical", raisedMinutesAgo = 0): Promise<string> {
    const [ind] = (await db.execute(sql`INSERT INTO indicators (country_id, project_id, code, name, kind, definition)
      VALUES (${countryId}::uuid, ${project.id}::uuid, ${`i_${randomUUID().slice(0, 8)}`}, '{"fr":"Cas suspects","en":"Suspected cases"}'::jsonb, 'count', '{}'::jsonb) RETURNING id`)).rows as { id: string }[];
    const [thr] = (await db.execute(sql`INSERT INTO thresholds (country_id, project_id, indicator_id, name, rule, target_level, severity)
      VALUES (${countryId}::uuid, ${project.id}::uuid, ${ind!.id}::uuid, 'Seuil', '{"type":"absolute","value":1}'::jsonb, 'country', ${severity}) RETURNING id`)).rows as { id: string }[];
    const [a] = (await db.execute(sql`INSERT INTO alerts (country_id, project_id, threshold_id, indicator_id, severity, unit_level, rule_type, window_start, window_end, raised_at, value)
      VALUES (${countryId}::uuid, ${project.id}::uuid, ${thr!.id}::uuid, ${ind!.id}::uuid, ${severity}, 'country', 'absolute', '2026-10-01', '2026-10-02',
              now() - make_interval(mins => ${raisedMinutesAgo}), 7) RETURNING id`)).rows as { id: string }[];
    return a!.id;
  }

  const alertPayload = (alertId: string) => ({
    thresholdName: "Seuil",
    indicatorName: { fr: "Cas suspects" },
    unit: null,
    targetName: null,
    targetLevel: "country",
    ruleType: "absolute",
    value: 7,
    baseline: null,
    changePct: null,
    windowStart: "2026-10-01",
    windowEnd: "2026-10-02",
    severity: "critical",
    link: `/?alert=${alertId}`,
  });

  describe("channel configuration", () => {
    it("keeps secrets write-only, encrypted, and bound to the endpoint origin", async () => {
      const ch = await createChannel(db, ctxOf(admin), {
        provider: "webhook_hmac",
        name: `hook-${randomUUID().slice(0, 6)}`,
        enabled: true,
        settings: { url: "https://hooks.example.test/a", events: ["alert_raised"] },
        secrets: { signingSecret: "super-secret-signing-key-123" },
        monthlyCapUnits: null,
        quietHours: null,
      });
      expect(ch.secrets).toEqual({ signingSecret: "-123" });
      expect(JSON.stringify(ch)).not.toContain("super-secret");
      const raw = (await db.execute(sql`SELECT secret_encrypted FROM notification_channels WHERE id = ${ch.id}::uuid`)).rows[0] as { secret_encrypted: string };
      expect(raw.secret_encrypted).not.toContain("super-secret");
      expect(JSON.parse(openSecret(raw.secret_encrypted))).toEqual({ signingSecret: "super-secret-signing-key-123" });

      // Another host without re-entering the secret: refused, so a console change cannot send the secret elsewhere.
      await expect(updateChannel(db, ctxOf(admin), ch.id, { settings: { url: "https://evil.example.test/x" } })).rejects.toMatchObject({ code: "validation_failed", message: "credentials_required" });
      // Same host, other path: the secret is kept.
      const same = await updateChannel(db, ctxOf(admin), ch.id, { settings: { url: "https://hooks.example.test/b" } });
      expect(same.secrets).toEqual({ signingSecret: "-123" });
      const moved = await updateChannel(db, ctxOf(admin), ch.id, { settings: { url: "https://new.example.test/x" }, secrets: { signingSecret: "another-signing-secret-456" } });
      expect(moved.secrets).toEqual({ signingSecret: "-456" });

      const audit = await db.select().from(auditEvents).where(eq(auditEvents.entityId, ch.id));
      expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["notification_channel.create", "notification_channel.update"]));
      expect(JSON.stringify(audit)).not.toContain("signing-key");
      expect(JSON.stringify(audit)).not.toContain("another-signing-secret");
      // Keep the other tests free of webhook rows.
      await updateChannel(db, ctxOf(admin), ch.id, { enabled: false });
    });

    it("refuses to enable a provider without its secrets, and a second active SMS provider", async () => {
      await expect(
        createChannel(db, ctxOf(admin), { provider: "twilio", name: "no-secret", enabled: true, settings: { accountSid: "AC0123456789", from: "+15005550006" }, secrets: {}, monthlyCapUnits: null, quietHours: null }),
      ).rejects.toMatchObject({ message: "credentials_required" });
      await expect(
        createChannel(db, ctxOf(admin), { provider: "http_json", name: "bad-json", enabled: false, settings: { url: "https://sms.example.test", bodyTemplate: "{not json" }, secrets: {}, monthlyCapUnits: null, quietHours: null }),
      ).rejects.toMatchObject({ code: "validation_failed" });
    });

    it("accepts BEFIANA as an SMS provider (migration 0088), with its default API address and write-only key", async () => {
      await expect(
        createChannel(db, ctxOf(admin), { provider: "befiana", name: "befiana-no-key", enabled: true, settings: {}, secrets: {}, monthlyCapUnits: null, quietHours: null }),
      ).rejects.toMatchObject({ message: "credentials_required" });
      const ch = await createChannel(db, ctxOf(admin), { provider: "befiana", name: "befiana", enabled: false, settings: {}, secrets: { apiKey: "befiana-api-key-0001" }, monthlyCapUnits: null, quietHours: null });
      expect(ch).toMatchObject({ channel: "sms", provider: "befiana", enabled: false });
      expect(ch.settings).toMatchObject({ baseUrl: "https://api.befiana.cloud", unitCost: 1 });
      expect(JSON.stringify(ch)).not.toContain("befiana-api-key-0001");
    });
  });

  describe("contacts, consent and verification", () => {
    it("stores the number encrypted, sends an encrypted code, verifies it, never logs the number", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      const v = await upsertContact(db, ctxOf(u), { channel: "sms", phone: "+261 32 00 000 43", consent: true });
      expect(v).toMatchObject({ channel: "sms", hint: "•••• 43", verified: false, pendingVerification: true, consentSource: "profile" });
      const [c] = await db.select().from(userContacts).where(eq(userContacts.userId, u.id));
      expect(c!.addressEncrypted).not.toContain("261");
      expect(openSecret(c!.addressEncrypted!)).toBe("+261320000043");

      const [code] = (await db.execute(sql`SELECT payload FROM notification_outbox WHERE user_id = ${u.id}::uuid AND event = 'contact_verification'`)).rows as { payload: { codeEncrypted: string } }[];
      expect(JSON.stringify(code)).not.toMatch(/"\d{6}"/);
      const plain = openSecret(code!.payload.codeEncrypted);
      expect(plain).toMatch(/^\d{6}$/);

      const wrong = plain === "000000" ? "111111" : "000000";
      await expect(verifyContact(db, ctxOf(u), "sms", wrong)).rejects.toMatchObject({ message: "invalid_code", details: { remaining: 4 } });
      const ok = await verifyContact(db, ctxOf(u), "sms", plain);
      expect(ok).toMatchObject({ verified: true, pendingVerification: false });

      const audit = await db.select().from(auditEvents).where(eq(auditEvents.entityId, u.id));
      expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["notification_contact.add", "notification_contact.verify"]));
      expect(JSON.stringify(audit)).not.toContain("320000043");
      expect(JSON.stringify(await listContacts(db, u.id))).not.toContain("320000043");
    });

    it("locks the code after 5 wrong attempts and expires it after 10 minutes", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await upsertContact(db, ctxOf(u), { channel: "whatsapp", phone: "+261340000001", consent: true });
      for (let i = 0; i < 4; i++) await expect(verifyContact(db, ctxOf(u), "whatsapp", "999999")).rejects.toMatchObject({ message: expect.stringMatching(/invalid_code|too_many/) });
      await expect(verifyContact(db, ctxOf(u), "whatsapp", "999999")).rejects.toMatchObject({ message: "too_many_attempts" });
      await expect(verifyContact(db, ctxOf(u), "whatsapp", "123456")).rejects.toMatchObject({ message: "code_required" });

      const u2 = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await upsertContact(db, ctxOf(u2), { channel: "sms", phone: "+261340000002", consent: true });
      await expect(verifyContact(db, ctxOf(u2), "sms", "123456", later(11))).rejects.toMatchObject({ message: "code_expired" });
    });

    it("rejects an invalid number, revokes (number erased, dates kept, queue cancelled) and deletes", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await expect(upsertContact(db, ctxOf(u), { channel: "sms", phone: "12", consent: true })).rejects.toMatchObject({ message: "invalid_phone" });
      await verifiedContact(u, "sms");
      await setNotificationPreferences(db, ctxOf(u), [{ event: "dataset_validated", channel: "sms", enabled: true }]);
      const key = `revoke-${randomUUID()}`;
      await enqueueNotification(db, { source: "workflow", event: "dataset_validated", countryId, projectId: project.id, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: key });
      expect((await rowsOf(key)).map((r) => r.channel).sort()).toEqual(["email", "sms"]);
      const r = await revokeContact(db, ctxOf(u), "sms");
      expect(r).toMatchObject({ hint: null, verified: false, revokedAt: expect.any(String), consentAt: expect.any(String) });
      const [c] = await db.select().from(userContacts).where(eq(userContacts.userId, u.id));
      expect(c!.addressEncrypted).toBeNull();
      expect((await rowsOf(key)).find((x) => x.channel === "sms")).toMatchObject({ status: "cancelled", lastError: "consent_revoked" });
      await deleteContact(db, ctxOf(u), "sms");
      expect(await db.select().from(userContacts).where(eq(userContacts.userId, u.id))).toEqual([]);
    });
  });

  describe("producers", () => {
    it("applies preferences: e-mail by default, phone channels opt-in with a verified number, critical always reaches", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      const k1 = `p1-${randomUUID()}`;
      await enqueueNotification(db, { source: "workflow", event: "dataset_validated", countryId, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: k1 });
      expect((await rowsOf(k1)).map((r) => r.channel)).toEqual(["email"]);
      // Same key again: nothing is queued twice.
      expect(await enqueueNotification(db, { source: "workflow", event: "dataset_validated", countryId, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: k1 })).toBe(0);

      // WhatsApp chosen without a number: skipped.
      await setNotificationPreferences(db, ctxOf(u), [{ event: "alert_raised", channel: "whatsapp", enabled: true }, { event: "alert_raised", channel: "email", enabled: false }]);
      const k2 = `p2-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, priority: "normal", recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: k2 });
      expect(await rowsOf(k2)).toEqual([]);
      // Critical: e-mail although every channel is off for the user.
      const k3 = `p3-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, priority: "critical", recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: k3 });
      expect((await rowsOf(k3)).map((r) => [r.channel, r.priority])).toEqual([["email", "critical"]]);
    });

    it("expands roles and keeps external addresses as e-mail recipients (historical threshold entries)", async () => {
      const key = `roles-${randomUUID()}`;
      await enqueueNotification(db, {
        source: "alert",
        event: "alert_raised",
        countryId,
        projectId: project.id,
        recipients: [{ kind: "role", role: "project_manager" }, { kind: "email", address: "ops@partner.test" }, { kind: "email", address: "OPS@partner.test" }],
        payload: { link: "/" },
        dedupeKey: key,
      });
      const rows = await rowsOf(key);
      expect(rows.filter((r) => r.userId === manager.id)).toHaveLength(1);
      expect(rows.filter((r) => r.userId === null).map((r) => r.recipientContact)).toEqual([{ kind: "email", address: "ops@partner.test" }]);
    });
  });

  describe("dispatcher", () => {
    beforeAll(async () => {
      await cancelCodes();
    });

    it("releases row locks before the network call and records the outcome", async () => {
      const key = `lock-${randomUUID()}`;
      await enqueueNotification(db, { source: "system", event: "channel_test", countryId, recipients: [{ kind: "user", userId: analyst.id }], channels: ["email"], forceChannels: true, payload: { link: "/" }, dedupeKey: key });
      const [row] = await rowsOf(key);
      const probe = new pg.Client({ connectionString: TEST_URL });
      await probe.connect();
      let lockedDuringSend: boolean | null = null;
      let statusDuringSend: string | null = null;
      const email = fake("email", ["smtp"], async (m) => {
        if (m.outboxIds.includes(row!.id)) {
          // Another connection can lock the row at once: no transaction of the dispatcher holds it.
          const r = await probe.query("SELECT status FROM notification_outbox WHERE id = $1 FOR UPDATE NOWAIT", [row!.id]).then(
            (x) => ({ ok: true, status: x.rows[0]?.status as string }),
            () => ({ ok: false, status: null }),
          );
          lockedDuringSend = !r.ok;
          statusDuringSend = r.status;
        }
        return { providerMessageId: "mail-1" };
      });
      try {
        await runNotificationDispatch(db, [email.adapter], { batchSize: 500 });
      } finally {
        await probe.end();
      }
      expect(lockedDuringSend).toBe(false);
      expect(statusDuringSend).toBe("sending");
      expect((await rowsOf(key))[0]).toMatchObject({ status: "sent", providerMessageId: "mail-1", leaseUntil: null, attempts: 1 });
    });

    it("reclaims a row whose lease expired and fences the stale worker", async () => {
      const key = `lease-${randomUUID()}`;
      await enqueueNotification(db, { source: "system", event: "channel_test", countryId, recipients: [{ kind: "user", userId: analyst.id }], channels: ["email"], forceChannels: true, payload: { link: "/" }, dedupeKey: key });
      const first = (await claimNotifications(db, new Date(), 500, ["email"])).find((r) => r.dedupe_key?.startsWith(key));
      expect(first).toBeDefined();
      // The first worker died; after the lease another pass takes the row over.
      const email = fake("email", ["smtp"]);
      await runNotificationDispatch(db, [email.adapter], { batchSize: 500, now: later(6) });
      const [after] = await rowsOf(key);
      expect(after).toMatchObject({ status: "sent", attempts: 2 });
      // A late update from the first worker (attempts = 1) no longer applies.
      const stale = await db.execute(sql`UPDATE notification_outbox SET status = 'failed' WHERE id = ${after!.id} AND status = 'sending' AND attempts = 1`);
      expect(stale.rowCount).toBe(0);
    });

    it("defers non-critical SMS during quiet hours; critical messages go through", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await verifiedContact(u, "sms");
      await setNotificationPreferences(db, ctxOf(u), [
        { event: "dataset_validated", channel: "sms", enabled: true },
        { event: "dataset_validated", channel: "email", enabled: false },
        { event: "alert_raised", channel: "sms", enabled: true },
        { event: "alert_raised", channel: "email", enabled: false },
      ]);
      const h = new Date().getUTCHours();
      const pad = (n: number) => String((n + 24) % 24).padStart(2, "0");
      await createChannel(db, ctxOf(admin), {
        provider: "twilio",
        name: `sms-quiet-${randomUUID().slice(0, 4)}`,
        enabled: true,
        settings: { accountSid: "AC0123456789", from: "+15005550006" },
        secrets: { authToken: "token-token-token" },
        monthlyCapUnits: null,
        quietHours: { start: `${pad(h - 1)}:00`, end: `${pad(h + 2)}:00`, tz: "UTC" },
      });
      const kn = `quiet-n-${randomUUID()}`;
      const kc = `quiet-c-${randomUUID()}`;
      await enqueueNotification(db, { source: "workflow", event: "dataset_validated", countryId, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: kn });
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, priority: "critical", recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: kc });
      const sms = fake("sms", ["twilio"]);
      const now = new Date();
      await runNotificationDispatch(db, [sms.adapter], { batchSize: 500, now });
      const [normal] = await rowsOf(kn);
      expect(normal).toMatchObject({ channel: "sms", status: "pending", attempts: 0, lastError: "quiet_hours" });
      expect(normal!.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
      expect((await rowsOf(kc))[0]).toMatchObject({ channel: "sms", status: "sent" });
      expect(sms.sent.find((m) => m.recipient.userId === u.id)?.recipient.phone).toBe("+261320000043");
      await db.execute(sql`UPDATE notification_channels SET enabled = false WHERE country_id = ${countryId}::uuid AND channel = 'sms'`);
    });

    it("groups digest rows of the same user and channel into one message", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await setNotificationPreferences(db, ctxOf(u), [
        { event: "dataset_validated", channel: "email", enabled: true, digest: "hourly" },
        { event: "comment_added", channel: "email", enabled: true, digest: "hourly" },
      ]);
      const k1 = `dg1-${randomUUID()}`;
      const k2 = `dg2-${randomUUID()}`;
      await enqueueNotification(db, { source: "workflow", event: "dataset_validated", countryId, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/validation?lot=1" }, dedupeKey: k1 });
      await enqueueNotification(db, { source: "workflow", event: "comment_added", countryId, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/validation?lot=2" }, dedupeKey: k2 });
      const [r1] = await rowsOf(k1);
      expect(r1).toMatchObject({ digest: "hourly" });
      expect(r1!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
      const email = fake("email", ["smtp"]);
      await runNotificationDispatch(db, [email.adapter], { batchSize: 500 });
      expect(email.sent.filter((m) => m.recipient.userId === u.id)).toEqual([]);
      await runNotificationDispatch(db, [email.adapter], { batchSize: 500, now: later(61) });
      const mine = email.sent.filter((m) => m.recipient.userId === u.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]!.digest?.map((d) => d.event).sort()).toEqual(["comment_added", "dataset_validated"]);
      expect([...(await rowsOf(k1)), ...(await rowsOf(k2))].every((r) => r.status === "sent")).toBe(true);
    });

    it("stops at the monthly cap and alerts the administrators once by e-mail", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await verifiedContact(u, "whatsapp");
      await setNotificationPreferences(db, ctxOf(u), [{ event: "report_ready", channel: "whatsapp", enabled: true }, { event: "report_ready", channel: "email", enabled: false }]);
      const ch = await createChannel(db, ctxOf(admin), {
        provider: "meta_cloud",
        name: `wa-cap-${randomUUID().slice(0, 4)}`,
        enabled: true,
        settings: { phoneNumberId: "123456789", templates: {} },
        secrets: { accessToken: "EAAG-access-token-0001", appSecret: "app-secret-0001", verifyToken: "verify-0001" },
        monthlyCapUnits: 1,
        quietHours: null,
      });
      const wa = fake("whatsapp", ["meta_cloud"], () => ({ providerMessageId: `wamid.${randomUUID()}`, costUnits: 1 }));
      const keys = [`cap1-${randomUUID()}`, `cap2-${randomUUID()}`, `cap3-${randomUUID()}`];
      for (const k of keys) {
        await enqueueNotification(db, { source: "report", event: "report_ready", countryId, recipients: [{ kind: "user", userId: u.id }], payload: { link: "/reports" }, dedupeKey: k });
        await runNotificationDispatch(db, [wa.adapter], { batchSize: 500 });
      }
      expect((await rowsOf(keys[0]!))[0]).toMatchObject({ status: "sent", channelId: ch.id });
      expect((await rowsOf(keys[1]!))[0]).toMatchObject({ status: "cancelled", lastError: "monthly_cap_reached" });
      expect((await rowsOf(keys[2]!))[0]).toMatchObject({ status: "cancelled", lastError: "monthly_cap_reached" });
      const capAlerts = (await rowsOf(`cap:${ch.id}:`)).filter((r) => r.event === "channel_cap_reached");
      expect(capAlerts.map((r) => [r.userId, r.channel])).toEqual([[admin.id, "email"]]);
      await db.execute(sql`UPDATE notification_channels SET enabled = false WHERE id = ${ch.id}::uuid`);
    });

    it("falls back from WhatsApp to the next usable channel for critical messages only", async () => {
      const u = (await makeUser(db, countryId, { roles: [{ role: "country_analyst", projectId: project.id }] })).user;
      await verifiedContact(u, "whatsapp");
      await setNotificationPreferences(db, ctxOf(u), [{ event: "alert_raised", channel: "whatsapp", enabled: true }, { event: "alert_raised", channel: "email", enabled: false }]);
      const ch = await createChannel(db, ctxOf(admin), {
        provider: "meta_cloud",
        name: `wa-fb-${randomUUID().slice(0, 4)}`,
        enabled: true,
        settings: { phoneNumberId: "123456789", templates: {} },
        secrets: { accessToken: "EAAG-access-token-0002", appSecret: "app-secret-0002", verifyToken: "verify-0002" },
        monthlyCapUnits: null,
        quietHours: null,
      });
      const failing = fake("whatsapp", ["meta_cloud"], (m) => {
        if (m.recipient.userId === u.id) throw new DeliveryError("http_400 (132001)", true, "132001");
        return {};
      });
      const kc = `fb-c-${randomUUID()}`;
      const kn = `fb-n-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, priority: "critical", recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: kc });
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, priority: "normal", recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: kn });
      const res = await runNotificationDispatch(db, [failing.adapter], { batchSize: 500 });
      expect(res.fallbacks).toBeGreaterThanOrEqual(1);
      const [orig] = await rowsOf(kc);
      expect(orig).toMatchObject({ channel: "whatsapp", status: "failed" });
      // No SMS number: the chain goes on to e-mail.
      const fb = await rowsOf(`fallback:${kc}`);
      expect(fb.map((r) => [r.channel, r.priority, r.fallbackOf])).toEqual([["email", "critical", orig!.id]]);
      expect((await rowsOf(kn))[0]).toMatchObject({ status: "failed" });
      expect(await rowsOf(`fallback:${kn}`)).toEqual([]);

      // A provider callback reporting a failure of a sent critical message also hands over.
      const ok = fake("whatsapp", ["meta_cloud"], (m) => ({ providerMessageId: `wamid.${m.outboxIds[0]}-${randomUUID()}` }));
      const kcb = `cb-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, priority: "critical", recipients: [{ kind: "user", userId: u.id }], payload: { link: "/" }, dedupeKey: kcb });
      await runNotificationDispatch(db, [ok.adapter], { batchSize: 500 });
      const wamid = (await rowsOf(kcb))[0]!.providerMessageId!;
      expect(wamid).toMatch(/^wamid\./);
      expect(await recordProviderStatus(db, { channel: "whatsapp", provider: "meta_cloud", providerMessageId: wamid, status: "failed", errorCode: "131026" })).toBe(true);
      expect((await rowsOf(kcb))[0]).toMatchObject({ providerStatus: "failed" });
      expect((await rowsOf(`fallback:${kcb}`)).map((r) => r.channel)).toEqual(["email"]);
      const deliveries = (await db.execute(sql`SELECT d.status, d.error_code FROM notification_deliveries d JOIN notification_outbox o ON o.id = d.outbox_id WHERE o.dedupe_key LIKE ${`${kcb}%`}`)).rows;
      expect(deliveries).toEqual([{ status: "failed", error_code: "131026" }]);
      expect(await recordProviderStatus(db, { channel: "whatsapp", provider: "meta_cloud", providerMessageId: "unknown", status: "delivered" })).toBe(false);
      await db.execute(sql`UPDATE notification_channels SET enabled = false WHERE id = ${ch.id}::uuid`);
    });

    it("creates a single-use acknowledgement link bound to its user", async () => {
      const alertId = await makeAlert("critical");
      const key = `ack-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, projectId: project.id, alertId, priority: "critical", recipients: [{ kind: "user", userId: analyst.id }, { kind: "email", address: "ext@partner.test" }], payload: alertPayload(alertId), dedupeKey: key });
      const email = fake("email", ["smtp"]);
      await runNotificationDispatch(db, [email.adapter], { batchSize: 500, baseUrl: "https://mdp.example.test" });
      const toUser = email.sent.find((m) => m.recipient.userId === analyst.id && m.payload.link === `/?alert=${alertId}`);
      const toExt = email.sent.find((m) => m.recipient.email === "ext@partner.test" && m.payload.link === `/?alert=${alertId}`);
      expect(toExt?.ackLink).toBeNull();
      expect(toUser?.ackLink).toMatch(/^https:\/\/mdp\.example\.test\/a\/[A-Za-z0-9_-]{43}$/);
      const token = toUser!.ackLink!.split("/a/")[1]!;
      const stored = (await db.execute(sql`SELECT count(*)::int AS n FROM notification_ack_tokens WHERE token_hash = ${token}`)).rows[0] as { n: number };
      expect(stored.n).toBe(0); // only the hash is stored

      expect(await peekAckToken(db, manager, token)).toEqual({ error: "other_user" });
      expect(await peekAckToken(db, analyst, token)).toEqual({ alertId, status: "open" });
      await expect(acknowledgeWithToken(db, ctxOf(manager), token)).rejects.toMatchObject({ message: "other_user" });
      expect(await acknowledgeWithToken(db, ctxOf(analyst), token, "en route")).toEqual({ alertId, acknowledged: true });
      const a = (await db.execute(sql`SELECT status, acknowledged_by FROM alerts WHERE id = ${alertId}::uuid`)).rows[0];
      expect(a).toEqual({ status: "acknowledged", acknowledged_by: analyst.id });
      const ev = (await db.execute(sql`SELECT type, data FROM alert_events WHERE alert_id = ${alertId}::uuid`)).rows as { type: string; data: { via?: string } }[];
      expect(ev).toEqual([{ type: "acknowledged", data: { via: "link", note: "en route" } }]);
      expect((await db.select().from(auditEvents).where(eq(auditEvents.entityId, alertId))).map((x) => x.action)).toEqual(["alert.acknowledge"]);
      await expect(acknowledgeWithToken(db, ctxOf(analyst), token)).rejects.toMatchObject({ message: "link_used" });
    });

    it("refuses an expired link", async () => {
      const alertId = await makeAlert("critical");
      const key = `ack-exp-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, projectId: project.id, alertId, priority: "critical", recipients: [{ kind: "user", userId: manager.id }], payload: alertPayload(alertId), dedupeKey: key });
      const email = fake("email", ["smtp"]);
      await runNotificationDispatch(db, [email.adapter], { batchSize: 500 });
      const token = email.sent.find((m) => m.recipient.userId === manager.id && m.payload.link === `/?alert=${alertId}`)!.ackLink!.split("/a/")[1]!;
      await expect(acknowledgeWithToken(db, ctxOf(manager), token, undefined, later(73 * 60))).rejects.toMatchObject({ message: "link_expired" });
    });
  });

  describe("escalation", () => {
    it("escalates an unacknowledged critical alert once to the project managers", async () => {
      await updateNotificationSettings(db, ctxOf(admin), { escalationMinutes: 30, digestHour: 7, timezone: "Indian/Antananarivo" });
      const old = await makeAlert("critical", 31);
      const recent = await makeAlert("critical", 5);
      const warning = await makeAlert("warning", 120);
      const r = await escalateAlerts(db);
      expect(r.escalated).toBeGreaterThanOrEqual(1);
      const rows = await rowsOf(`alert:${old}:escalated`);
      expect(rows.map((x) => [x.userId, x.event, x.priority])).toEqual([[manager.id, "alert_escalated", "critical"]]);
      expect((rows[0]!.payload as { escalatedAfterMinutes: number }).escalatedAfterMinutes).toBe(30);
      expect(await rowsOf(`alert:${recent}:escalated`)).toEqual([]);
      expect(await rowsOf(`alert:${warning}:escalated`)).toEqual([]);
      const ev = (await db.execute(sql`SELECT type FROM alert_events WHERE alert_id = ${old}::uuid`)).rows;
      expect(ev).toEqual([{ type: "escalated" }]);
      await escalateAlerts(db);
      expect(await rowsOf(`alert:${old}:escalated`)).toHaveLength(1);
      await updateNotificationSettings(db, ctxOf(admin), { escalationMinutes: null, digestHour: 7, timezone: "Indian/Antananarivo" });
    });
  });

  describe("broadcast destinations", () => {
    it("posts subscribed events to Teams, never again for a forced or fallback message", async () => {
      const ch = await createChannel(db, ctxOf(admin), {
        provider: "teams_workflow",
        name: `teams-${randomUUID().slice(0, 4)}`,
        enabled: true,
        settings: { events: ["alert_raised"], projectIds: [project.id] },
        secrets: { url: "https://prod.westeurope.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=xyz" },
        monthlyCapUnits: null,
        quietHours: null,
      });
      expect(ch.secrets.url).toBe("=xyz");
      const k1 = `teams-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, projectId: project.id, recipients: [], payload: { link: "/" }, dedupeKey: k1 });
      expect((await rowsOf(k1)).map((r) => [r.channel, r.channelId, r.userId])).toEqual([["teams", ch.id, null]]);
      const k2 = `teams-other-${randomUUID()}`;
      await enqueueNotification(db, { source: "workflow", event: "dataset_validated", countryId, projectId: project.id, recipients: [], payload: { link: "/" }, dedupeKey: k2 });
      expect(await rowsOf(k2)).toEqual([]);
      const k3 = `teams-forced-${randomUUID()}`;
      await enqueueNotification(db, { source: "alert", event: "alert_raised", countryId, projectId: project.id, recipients: [{ kind: "user", userId: analyst.id }], channels: ["email"], forceChannels: true, payload: { link: "/" }, dedupeKey: k3 });
      expect((await rowsOf(k3)).map((r) => r.channel)).toEqual(["email"]);
      const teams = fake("teams", ["teams_workflow"]);
      await runNotificationDispatch(db, [teams.adapter], { batchSize: 500 });
      const [posted] = await rowsOf(k1);
      expect(posted).toMatchObject({ status: "sent" });
      expect(teams.sent.some((m) => m.outboxIds.includes(posted!.id))).toBe(true);
      await db.execute(sql`UPDATE notification_channels SET enabled = false WHERE id = ${ch.id}::uuid`);
    });
  });

  describe("history and log", () => {
    it("keeps alert_notifications read-only (history since 0077)", async () => {
      const alertId = await makeAlert("warning");
      await expect(
        db.execute(sql`INSERT INTO alert_notifications (alert_id, project_id, channel, address, payload) VALUES (${alertId}::uuid, ${project.id}::uuid, 'email', 'x@example.test', '{}'::jsonb)`),
      ).rejects.toThrow();
    });

    it("lists deliveries with metadata only", async () => {
      const log = await listDeliveries(db, countryId, { limit: 200, offset: 0 });
      expect(log.total).toBeGreaterThan(0);
      const text = JSON.stringify(log);
      expect(text).not.toContain("+2613");
      expect(text).not.toContain("codeEncrypted");
      expect(text).not.toContain("ext@partner.test");
      expect(log.items.some((i) => i.recipient === "external")).toBe(true);
    });
  });
});
