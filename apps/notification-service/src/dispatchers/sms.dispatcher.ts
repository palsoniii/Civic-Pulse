export async function sendSms(phone: string, message: string): Promise<void> {
    console.log(`[SMS STUB] ${message.length} characters to a number ending in ${phone.slice(-2)}`);
}
