import path from "node:path";
import { defineConfig } from "vitest/config";

// Suites run at the same time, so each gets its own Redis database.
const REDIS_DB = ["gateway", "user-service", "complaint-service", "admin-service", "notification-service", "shared-redis", "media-service"]
    .indexOf(path.basename(process.cwd())) + 1;

// Test-only values; the ports match docker-compose.test.yml.
export default defineConfig({
    test: {
        include: ["test/**/*.test.ts"],
        testTimeout: 15_000,
        fileParallelism: false,
        env: {
            NODE_ENV: "test",
            LOG_LEVEL: "error",
            REDIS_URL: `redis://127.0.0.1:56379/${REDIS_DB}`,
            JWT_SECRET: "test-jwt-secret-0123456789abcdef",
            INTERNAL_AUTH_SECRET: "test-internal-secret-0123456789abcdef",
            S3_ENDPOINT: "http://127.0.0.1:59000",
            S3_PUBLIC_URL: "http://localhost:59000",
            S3_BUCKET: "media-tests",
            S3_ACCESS_KEY: "test",
            S3_SECRET_KEY: "test-storage-secret",
            COMPLAINT_SERVICE_URL: "http://127.0.0.1:1",
            USER_SERVICE_URL: "http://127.0.0.1:1",
            ADMIN_SERVICE_URL: "http://127.0.0.1:1",
            NOTIFICATION_SERVICE_URL: "http://127.0.0.1:1",
            MEDIA_SERVICE_URL: "http://127.0.0.1:1",
        },
    },
});
