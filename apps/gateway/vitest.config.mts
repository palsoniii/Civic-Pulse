import { mergeConfig } from "vitest/config";
import shared from "../../vitest.shared.mts";

// Own Redis database, because these tests empty it.
export default mergeConfig(shared, { test: { env: { REDIS_URL: "redis://127.0.0.1:56379/1" } } });
