import { createLogger } from "@civicpulse/shared-middleware";

const logger = createLogger("notification-sms");

export async function sendSms(phone: string, message: string): Promise<void> {
    logger.info("sms_stub", { characters: message.length, number_ends_in: phone.slice(-2) });
}
