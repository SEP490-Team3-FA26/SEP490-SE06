import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { Resend } from 'resend';

/**
 * Một "email job" gửi trực tiếp qua Resend hoặc Gmail SMTP.
 */
export interface EmailJob {
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  from?: string;
  replyTo?: string;
}

/**
 * Service gửi Email đa tầng (đã gỡ bỏ hoàn toàn AWS SQS):
 * 1. Resend API (ưu tiên cao nhất nếu có RESEND_API_KEY).
 * 2. Gmail SMTP (fallback nếu có SMTP_USER và SMTP_PASS).
 */
@Injectable()
export class SqsEmailService {
  private readonly logger = new Logger(SqsEmailService.name);

  private readonly resend = process.env.RESEND_API_KEY
    ? new Resend(process.env.RESEND_API_KEY)
    : null;
  private readonly resendFrom = process.env.RESEND_FROM_EMAIL || 'no-reply@abcpharmacy.store';

  private readonly transporter = process.env.SMTP_USER && process.env.SMTP_PASS
    ? nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      })
    : null;

  /** Có cấu hình Resend hoặc Gmail SMTP hay chưa. */
  get isEnabled(): boolean {
    return !!this.resend || !!this.transporter;
  }

  async sendEmail(job: EmailJob): Promise<void> {
    const errors: string[] = [];

    // 1. Ưu tiên Resend (Gửi trực tiếp đến đúng danh sách người nhận)
    if (this.resend) {
      try {
        const { data, error } = await this.resend.emails.send({
          from: this.resendFrom,
          to: job.to,
          subject: job.subject,
          html: job.html || job.text,
          text: job.text,
        });

        if (error) {
          throw new Error(error.message);
        }

        const recipients = Array.isArray(job.to) ? job.to.join(', ') : job.to;
        this.logger.log(`Đã gửi email thành công tới ${recipients} qua Resend (ID: ${data?.id})`);
        return;
      } catch (err: any) {
        this.logger.error(`Lỗi gửi Resend tới ${JSON.stringify(job.to)}: ${err.message}`);
        errors.push(`Resend: ${err.message}`);
      }
    }

    // 2. Fallback sang Gmail SMTP
    if (this.transporter) {
      try {
        const mailOptions = {
          from: process.env.SMTP_USER,
          to: Array.isArray(job.to) ? job.to.join(', ') : job.to,
          subject: job.subject,
          html: job.html,
          text: job.text,
        };

        await this.transporter.sendMail(mailOptions);
        this.logger.log(
          `Đã gửi email trực tiếp tới ${mailOptions.to} qua Gmail SMTP (Fallback)`,
        );
        return;
      } catch (err: any) {
        this.logger.error(`Lỗi gửi Gmail SMTP tới ${JSON.stringify(job.to)}: ${err.message}`);
        errors.push(`SMTP: ${err.message}`);
      }
    }

    if (errors.length > 0) {
      throw new Error(`Không thể gửi email qua bất kỳ kênh nào (${errors.join(' | ')})`);
    }

    this.logger.warn(
      `Chưa cấu hình dịch vụ gửi email nào khả dụng — bỏ qua gửi mail tới ${JSON.stringify(job.to)}`,
    );
  }
}
