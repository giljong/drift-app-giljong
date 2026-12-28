import { defineConfig } from "vitest/config";

/**
 * Tests that start real processes (git, node, cmd). Windows creates processes one
 * at a time for the whole machine, so running these next to each other makes every
 * git call several times slower than it is in the app. They run after the rest,
 * one file at a time.
 */
const PROCESS_TESTS = [
  "test/acp.test.ts",
  "test/desktop-ai.test.ts",
  "test/env-runner.test.ts",
  "test/git-changes.test.ts",
  "test/git-policy.test.ts",
  "test/next-step-host.test.ts",
  "test/place.test.ts",
  "test/place-edges.test.ts",
  "test/place-recovery.test.ts",
  "test/task-git-tree.test.ts",
  "test/task-project-of.test.ts",
  "test/task-review-bounds.test.ts",
  "test/task-economy.test.ts",
  "test/verify-runner.test.ts",
];

const shared = { environment: "node" as const, setupFiles: ["test/setup-git.ts"] };

// Separate from vite.config.ts so the Electron plugins don't load for unit tests.
export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: "unit", include: ["test/**/*.test.ts"], exclude: PROCESS_TESTS, sequence: { groupOrder: 0 } } },
      { test: { ...shared, name: "process", include: PROCESS_TESTS, pool: "forks", poolOptions: { forks: { singleFork: true } }, sequence: { groupOrder: 1 } } },
    ],
  },
});
