/**
 * Test repositories must not depend on the developer's own git settings: with
 * `core.autocrlf=true` (the Git for Windows default) every checked-out file
 * comes back with CRLF, commit signing asks for a key, and so on.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = path.join(os.tmpdir(), "drift-test-git");
mkdirSync(dir, { recursive: true });
const file = path.join(dir, "gitconfig");
writeFileSync(
  file,
  "[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n"
);
process.env.GIT_CONFIG_GLOBAL = file;
process.env.GIT_CONFIG_NOSYSTEM = "1";
