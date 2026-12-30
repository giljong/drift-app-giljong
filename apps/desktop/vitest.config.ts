import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Tests that start real processes (git, node, cmd). They run after the rest.
 * Windows creates processes one at a time for the whole machine, so running these
 * next to each other makes every git call several times slower than it is in the
 * app: there it is one file at a time. macOS and Linux run a few files side by side;
 * more than four only make each other slower.
 */
const WINDOWS = process.platform === "win32";
const PROCESS_TESTS = [
  "test/acp.test.ts",
  "test/desktop-ai.test.ts",
  "test/env-runner.test.ts",
  "test/git-changes.test.ts",
  "test/git-policy.test.ts",
  "test/host-core.test.ts",
  "test/host-phone.test.ts",
  "test/host-process.test.ts",
  "test/host-receive.test.ts",
  "test/host-ssh.test.ts",
  "test/next-step-host.test.ts",
  "test/place.test.ts",
  "test/place-edges.test.ts",
  "test/place-recovery.test.ts",
  "test/place-removal.test.ts",
  "test/task-git-tree.test.ts",
  "test/task-project-of.test.ts",
  "test/task-review-bounds.test.ts",
  "test/task-economy.test.ts",
  "test/verify-runner.test.ts",
];

// Vitest related otherwise treats the bare Electron dependency as our
// electron/ source directory when walking the test graph on Windows.
const shared = { environment: "node" as const, setupFiles: ["test/setup-git.ts"],
  ...(process.argv.includes("related") ? { alias: [{ find: /^electron$/, replacement: createRequire(import.meta.url).resolve("electron") }] } : {}),
};
// A nested worktree can resolve this ESM bundle from the parent install.
// Permit only its distribution folder in addition to the test workspace.
const workspace = fileURLToPath(new URL("../../", import.meta.url));
const pptxDist = path.dirname(createRequire(import.meta.url).resolve("pptxgenjs"));
const server = { fs: { allow: [workspace, pptxDist] } };

// Separate from vite.config.ts so the Electron plugins don't load for unit tests.
export default defineConfig({
  test: {
    ...(WINDOWS ? {} : { poolOptions: { forks: { maxForks: Math.max(1, Math.min(4, availableParallelism() - 1)), minForks: 1 } } }),
    projects: [
      { server, test: { ...shared, name: "unit", include: ["test/**/*.test.ts"], exclude: PROCESS_TESTS, sequence: { groupOrder: 0 } } },
      { test: { ...shared, name: "process", include: PROCESS_TESTS, pool: "forks", poolOptions: { forks: { singleFork: WINDOWS } }, sequence: { groupOrder: 1 } } },
    ],
  },
});
