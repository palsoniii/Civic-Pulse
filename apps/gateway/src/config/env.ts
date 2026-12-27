import dotenv from "dotenv";
dotenv.config();
import { z } from "zod";

const EnvSchema = z.object({
    PORT: z.string().default("3000"),
    REDIS_URL: z.string().url(),
    INTERNAL_AUTH_SECRET: z.string().min(32),
    JWT_SECRET: z.string().min(16),
    // How many reverse proxies or load balancers sit in front of the gateway
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    USER_SERVICE_URL: z.string().url(),
    COMPLAINT_SERVICE_URL: z.string().url(),
    ADMIN_SERVICE_URL: z.string().url(),
    NOTIFICATION_SERVICE_URL: z.string().url(),
    MEDIA_SERVICE_URL: z.string().url(),
    ALLOWED_ORIGINS: z.string().default("http://localhost:5173"),
    // A public demo with shared accounts, see middleware/demo.middleware.ts
    DEMO_MODE: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
    LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]).default("info"),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

export type Env = z.infer<typeof EnvSchema>;

const _parsed = EnvSchema.safeParse(process.env);

if (!_parsed.success) {
    console.error("[gateway] Invalid environment variables:");
    for (const issue of _parsed.error.issues) {
        console.error(`  ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exit(1);
}

export const env: Env = _parsed.data;
