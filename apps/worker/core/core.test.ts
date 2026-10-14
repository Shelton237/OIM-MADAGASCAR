import { describe, expect, it, vi } from "vitest";
import type { PgBoss } from "pg-boss";
import type { Db } from "@mdp/db";
import type { NotificationMessage } from "@mdp/shared";
import { createReportMailer, EmailSender, smtpConfigFromEnv } from "./channels";
import { BATCHING_QUEUE, batchingCron, batchingJobOptions, DEFAULT_BATCHING_CRON, deliverIngestionAlert, INGESTION_ALERT_QUEUE, NOTIFICATION_QUEUE, registerCoreJobs } from "./index";
import { renderNotification } from "./templates";

describe("batching job", () => {
  it("runs every 15 minutes unless configured otherwise", () => {
    expect(DEFAULT_BATCHING_CRON).toBe("*/15 * * * *");
    expect(batchingCron({})).toBe("*/15 * * * *");
    expect(batchingCron({ DATASET_BATCHING_CRON: "0 * * * *" })).toBe("0 * * * *");
    expect(batchingCron({ DATASET_BATCHING_CRON: "off" })).toBeNull();
  });

  it("keeps only well-formed on-demand job data", () => {
    const id = "0b9e7d4e-1c2f-4a5b-8c6d-7e8f9a0b1c2d";
    expect(batchingJobOptions({ projectId: id, force: true })).toEqual({ projectId: id, force: true });
    expect(batchingJobOptions({ projectId: "x'; drop", force: "yes" })).toEqual({});
    expect(batchingJobOptions(undefined)).toEqual({});
  });

  it("registers the queue, its worker and its schedule next to the notification job", async () => {
    const boss = { createQueue: vi.fn(), work: vi.fn(), schedule: vi.fn(), unschedule: vi.fn() };
    await registerCoreJobs(boss as unknown as PgBoss, {} as Db, () => undefined, [], {});
    expect(boss.createQueue).toHaveBeenCalledWith(BATCHING_QUEUE);
    expect(boss.work).toHaveBeenCalledWith(BATCHING_QUEUE, expect.any(Function));
    expect(boss.schedule).toHaveBeenCalledWith(NOTIFICATION_QUEUE, "* * * * *");
    expect(boss.schedule).toHaveBeenCalledWith(BATCHING_QUEUE, "*/15 * * * *");
    expect(boss.work).toHaveBeenCalledWith(INGESTION_ALERT_QUEUE, expect.any(Function));

    const off = { createQueue: vi.fn(), work: vi.fn(), schedule: vi.fn(), unschedule: vi.fn() };
    await registerCoreJobs(off as unknown as PgBoss, {} as Db, () => undefined, [], { DATASET_BATCHING_CRON: "off" });
    expect(off.schedule).not.toHaveBeenCalledWith(BATCHING_QUEUE, expect.anything());
    expect(off.unschedule).toHaveBeenCalledWith(BATCHING_QUEUE);
  });
});

const message = (over: Partial<NotificationMessage> = {}): NotificationMessage => ({
  outboxId: 1,
  event: "dataset_rejected",
  channel: "email",
  recipient: { userId: "u", email: "a@example.test", name: "A", locale: "fr" },
  payload: {
    datasetId: "d1",
    datasetCode: "S11\r\nBcc: x@example.test",
    datasetName: "Semaine 11",
    projectName: "Projet",
    actorName: "Reviewer",
    reason: "periode erronee",
    link: "/validation?lot=d1",
  },
  ...over,
});

describe("renderNotification", () => {
  it("renders French with a deep link and no header injection", () => {
    const r = renderNotification(message(), "https://mdp.example.test");
    expect(r.subject).not.toMatch(/[\r\n]/);
    expect(r.subject).toContain("rejeté");
    expect(r.text).toContain("https://mdp.example.test/validation?lot=d1");
    expect(r.text).toContain("periode erronee");
  });
  it("renders English", () => {
    const r = renderNotification(message({ event: "comment_added", recipient: { userId: "u", email: "a@example.test", name: "A", locale: "en" } }), "https://x.test");
    expect(r.subject).toContain("New comment");
  });
});

describe("EmailSender", () => {
  it("sends through the transport", async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const sender = new EmailSender({ host: "h", port: 587, from: "mdp@example.test", secure: false }, "https://x.test", { sendMail });
    await sender.send(message());
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: "a@example.test", from: "mdp@example.test" }));
  });
  it("sends a scheduled report with its attachments to blind copies only", async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const mailer = createReportMailer({ host: "h", port: 587, from: "mdp@example.test", secure: false }, { sendMail });
    const content = Buffer.from("PK synthetic");
    await mailer.send({ bcc: ["a@example.test", "b@example.test"], subject: "Bulletin - 2026-W02", text: "Bonjour", attachments: [{ filename: "b.docx", content, contentType: "application/octet-stream" }] });
    expect(sendMail).toHaveBeenCalledWith({
      from: "mdp@example.test",
      to: "mdp@example.test",
      bcc: ["a@example.test", "b@example.test"],
      subject: "Bulletin - 2026-W02",
      text: "Bonjour",
      attachments: [{ filename: "b.docx", content, contentType: "application/octet-stream" }],
    });
  });
  it("reads SMTP settings from the environment", () => {
    expect(smtpConfigFromEnv({})).toBeNull();
    expect(smtpConfigFromEnv({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "465" })).toMatchObject({ port: 465, secure: true });
  });
});

describe("ingestion failure alerts", () => {
  const job = { kind: "ingestion.failure" as const, countryId: "c1", to: ["admin@demo.mdp.test"], subject: "[MDP] KoBo ingestion", text: "failed 3 times", formId: null, consecutiveFailures: 3 };

  it("consumes the queue the ingestion domain writes to", () => {
    expect(INGESTION_ALERT_QUEUE).toBe("notifications.email");
  });

  it("sends the rendered alert by e-mail", async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    const sender = new EmailSender({ host: "smtp.test", port: 587, from: "mdp@demo.mdp.test", secure: false }, "https://mdp.test", { sendMail });
    await deliverIngestionAlert(job, [sender]);
    expect(sendMail).toHaveBeenCalledWith({ from: "mdp@demo.mdp.test", to: "admin@demo.mdp.test", subject: job.subject, text: job.text });
  });

  it("keeps the job for retry when no e-mail channel is configured", async () => {
    await expect(deliverIngestionAlert(job, [])).rejects.toThrow(/no e-mail channel/);
  });
});
