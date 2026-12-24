import { defineConfig } from "vitest/config";

// These tests talk to a real PostgreSQL. Without TEST_DATABASE_URL they are reported as skipped.
if (!process.env.TEST_DATABASE_URL) console.warn("server tests skipped: set TEST_DATABASE_URL (see apps/server/README.md)");

export default defineConfig({ test: { include: ["test/**/*.test.ts"], hookTimeout: 30_000, testTimeout: 15_000 } });
