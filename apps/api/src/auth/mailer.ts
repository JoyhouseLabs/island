import nodemailer, { type Transporter } from "nodemailer";
import type { EmailAuthConfig } from "../core/config.js";

type Smtp = NonNullable<EmailAuthConfig["smtp"]>;

/** The account mails, sent over SMTP. Nothing connects until a mail is sent,
 *  so a mail server that is down fails that one mail and never the start-up. */
export class Mailer {
  private readonly transport: Transporter;
  constructor(smtp: Smtp, readonly from: string) {
    this.transport = nodemailer.createTransport({
      ...smtp,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }
  /** Resolves once the server has taken the mail; rejects if it has not. */
  async send(to: string, mail: { subject: string; text: string; html: string }) {
    await this.transport.sendMail({
      from: this.from,
      to,
      ...mail,
      signal: AbortSignal.timeout(30_000),
    });
  }
  close() {
    this.transport.close();
  }
}
