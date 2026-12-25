import nodemailer, { type Transporter } from "nodemailer";
import { createLogger } from "@civicpulse/shared-middleware";
import { env } from "../config/env";

const logger = createLogger("notification-email");

let transporter: Transporter | null = null;

// Well below the time a delivery is reserved for one instance
const TIMEOUTS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 };

async function getTransporter(): Promise<Transporter> {
    if (transporter) return transporter;

    if (env.NODE_ENV !== "production") {
        const testAccount = await nodemailer.createTestAccount();
        transporter = nodemailer.createTransport({
            ...TIMEOUTS,
            host: "smtp.ethereal.email",
            port: 587,
            auth: { user: testAccount.user, pass: testAccount.pass },
        });
        return transporter;
    }

    transporter = nodemailer.createTransport({
        ...TIMEOUTS,
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT),
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    });
    return transporter;
}

export interface Email {
    /** The same for every attempt, so a mail server can recognise a repeat */
    messageId: string;
    to: string;
    subject: string;
    text: string;
}

export async function sendEmail(email: Email): Promise<void> {
    const info = await (await getTransporter()).sendMail({ from: env.FROM_EMAIL, ...email });
    const previewUrl = nodemailer.getTestMessageUrl(info);
    if (previewUrl) logger.info("Email preview URL generated", { preview_url: previewUrl });
}
