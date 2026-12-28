import { defineConfig } from "vitest/config";

// All but rules.test.ts talk to a real PostgreSQL and are skipped without TEST_DATABASE_URL.
// `npm test` (scripts/test.mjs) starts one for the run when it can, and says so when it cannot.

export default defineConfig({ test: { include: ["test/**/*.test.ts"], hookTimeout: 30_000, testTimeout: 15_000 } });
