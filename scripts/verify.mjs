import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

process.chdir(path.resolve(import.meta.dirname, ".."));
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("npm run verify [-- --fast]  타입 검사 → 테스트 → 빌드 (--fast 또는 VERIFY_SKIP_BUILD=1이면 빌드 생략)");
  process.exit(0);
}
if (args.some(arg => arg !== "--fast")) {
  console.error("지원하는 옵션은 --fast, --help입니다.");
  process.exit(2);
}
if (Number(process.versions.node.split(".")[0]) < 22 || !existsSync("node_modules")) {
  console.error("Node.js 22 이상과 npm install이 필요합니다.");
  process.exit(1);
}
const probe = spawnSync(process.execPath, ["apps/server/scripts/test.mjs", "--probe"], { encoding: "utf8" });
const db = probe.status === 0 && probe.stdout.trim();
const status = spawnSync("git", ["status", "--porcelain", "--", "apps/server"], { encoding: "utf8" });
const serverChanged = status.status !== 0 || status.stdout.trim() ||
  spawnSync("git", ["diff", "--quiet", "origin/main...HEAD", "--", "apps/server"]).status !== 0;
const steps = ["typecheck", "test"];
if (!args.includes("--fast") && process.env.VERIFY_SKIP_BUILD !== "1") steps.push("build");
for (const step of steps) {
  console.log("▶", step);
  // npm supplies its JS entry point even on Windows. Direct invocation uses fixed commands.
  const npm = process.env.npm_execpath;
  const result = spawnSync(npm ? process.execPath : "npm", [...(npm ? [npm] : []), "run", step], {
    shell: !npm && process.platform === "win32", stdio: "inherit",
    env: step === "build" ? { ...process.env, DRIFT_VERIFY_BUILD: "1" } : process.env,
  });
  if (result.status !== 0) {
    console.error(step, "실패", result.error ?? result.signal ?? result.status);
    process.exit(result.status ?? 1);
  }
  if (step === "test") console.log("서버 통합 검사", db || "미검증 (PostgreSQL 없음)");
}
if (!db && serverChanged) {
  console.error("서버 변경이 있지만 DB 통합 검사를 실행하지 못했습니다.");
  process.exit(3);
}
console.log(db ? "통과" : "통과 (서버 변경 없음, DB 통합 미검증)");
