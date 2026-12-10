import { defineConfig } from "vitest/config";
import path from "node:path";

// Real PostgreSQL concurrency suite. Needs PG_TEST_URL (see scripts/pg-test.sh and TESTING.md).
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "node",
    include: ["tests/pg-concurrency/**/*.test.ts"],
    testTimeout: 60000,
    hookTimeout: 120000,
    fileParallelism: false,
  },
});
