import dotenv from "dotenv";
dotenv.config();
import { z } from "zod";

const EnvSchema = z.object({
    PORT: z.string().default("3005"),
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),
    INTERNAL_AUTH_SECRET: z.string().min(32),
    COMPLAINT_SERVICE_URL: z.string().url(),
    // Any S3-compatible storage. This service uses the first address, browsers the second: a signed link only
    // works for the host name it was made for
    S3_ENDPOINT: z.string().url(),
    S3_PUBLIC_URL: z.string().url(),
    S3_REGION: z.string().default("us-east-1"),
    S3_BUCKET: z.string().min(3),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]).default("info"),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
    console.error("[media-service] Invalid environment variables:");
    for (const issue of parsed.error.issues) {
        console.error(`  ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exit(1);
}

export const env = parsed.data;
