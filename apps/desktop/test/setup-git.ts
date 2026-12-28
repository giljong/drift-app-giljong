/**
 * Test repositories must not depend on the developer's own git settings: with
 * `core.autocrlf=true` (the Git for Windows default) every checked-out file
 * comes back with CRLF, commit signing asks for a key, and so on.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitBin } from "../electron/git-bin";

const dir = path.join(os.tmpdir(), "drift-test-git");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, "gitconfig");
writeFileSync(
  file,
  "[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n"
);
process.env.GIT_CONFIG_GLOBAL = file;
process.env.GIT_CONFIG_NOSYSTEM = "1";

// In test workers only, avoid Git for Windows' extra cmd/git.exe process.
// Preserve the first Git installation on PATH and any earlier command wrappers.
if (process.platform === "win32") {
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const first = dirs.findIndex(d => ["git.exe", "git.cmd", "git.bat"].some(f => existsSync(path.join(d, f))));
  if (first >= 0 && /[\\/]Git[\\/]cmd$/i.test(dirs[first]!)) {
    const bin = path.resolve(dirs[first]!, "../mingw64/bin");
    if (existsSync(path.join(bin, "git.exe"))) {
      dirs.splice(first, 0, bin);
      process.env.PATH = dirs.join(path.delimiter);
    }
  }
}

// On a Mac every `git` of a test goes through a stand-in that takes longer than git itself (electron/git-bin.ts).
const real = gitBin();
if (real !== "git") {
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const own = path.join(bin, "git");
  const text = `#!/bin/sh\nexec '${real}' "$@"\n`;
  if (!existsSync(own)) writeFileSync(own, text);
  chmodSync(own, 0o755);
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;
}
