import nodemailer, { type Transporter } from "nodemailer";
import type { NotificationMessage, NotificationSender } from "@mdp/shared";
import { renderNotification } from "./templates";

/**
 * Notification channels. A channel is a NotificationSender (see @mdp/shared); the worker registers the
 * ones that are configured. WhatsApp is not implemented: adding it means a class implementing
 * NotificationSender, "whatsapp" in WORKFLOW_CHANNELS and a phone number on the user.
 */

export interface SmtpConfig {
  host: string;
  port: number;
  user?: string;
  password?: string;
  from: string;
  /** Implicit TLS (port 465). Otherwise STARTTLS is required when the server offers it. */
  secure: boolean;
}

/** Reads SMTP_* from the environment; null when SMTP_HOST is empty (notifications then stay queued). */
export function smtpConfigFromEnv(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  if (!env.SMTP_HOST?.trim()) return null;
  const port = Number(env.SMTP_PORT || 587);
  return {
    host: env.SMTP_HOST.trim(),
    port,
    user: env.SMTP_USER || undefined,
    password: env.SMTP_PASSWORD || undefined,
    from: env.SMTP_FROM || env.SMTP_USER || `no-reply@${env.SMTP_HOST.trim()}`,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465,
  };
}

export class EmailSender implements NotificationSender {
  readonly channel = "email" as const;
  private readonly transport: Pick<Transporter, "sendMail">;

  constructor(
    private readonly config: SmtpConfig,
    private readonly baseUrl: string,
    transport?: Pick<Transporter, "sendMail">,
  ) {
    this.transport =
      transport ??
      nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: config.user ? { user: config.user, pass: config.password } : undefined,
      });
  }

  /** Plain e-mail already rendered by its producer (ingestion failure alerts, queue `notifications.email`). */
  async sendRaw(mail: { to: string[]; subject: string; text: string }): Promise<void> {
    if (!mail.to.length) return;
    await this.transport.sendMail({ from: this.config.from, to: mail.to.join(", "), subject: mail.subject, text: mail.text });
  }

  async send(message: NotificationMessage): Promise<void> {
    const { subject, text } = renderNotification(message, this.baseUrl);
    await this.transport.sendMail({
      from: this.config.from,
      to: message.recipient.email,
      subject,
      text,
    });
  }
}
