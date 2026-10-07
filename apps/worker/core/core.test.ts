import { describe, expect, it, vi } from "vitest";
import type { NotificationMessage } from "@mdp/shared";
import { EmailSender, smtpConfigFromEnv } from "./channels";
import { renderNotification } from "./templates";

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
  it("reads SMTP settings from the environment", () => {
    expect(smtpConfigFromEnv({})).toBeNull();
    expect(smtpConfigFromEnv({ SMTP_HOST: "smtp.example.test", SMTP_PORT: "465" })).toMatchObject({ port: 465, secure: true });
  });
});
