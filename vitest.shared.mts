import { defineConfig } from "vitest/config";

// Test-only values; the ports match docker-compose.test.yml.
export default defineConfig({
    test: {
        include: ["test/**/*.test.ts"],
        testTimeout: 15_000,
        fileParallelism: false,
        env: {
            NODE_ENV: "test",
            LOG_LEVEL: "error",
            REDIS_URL: "redis://127.0.0.1:56379",
            JWT_SECRET: "test-jwt-secret-0123456789abcdef",
            INTERNAL_AUTH_SECRET: "test-internal-secret-0123456789abcdef",
            COMPLAINT_SERVICE_URL: "http://127.0.0.1:1",
            USER_SERVICE_URL: "http://127.0.0.1:1",
            ADMIN_SERVICE_URL: "http://127.0.0.1:1",
            NOTIFICATION_SERVICE_URL: "http://127.0.0.1:1",
            MEDIA_SERVICE_URL: "http://127.0.0.1:1",
        },
    },
});
