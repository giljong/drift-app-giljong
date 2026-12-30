import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gitAction, GIT_LEVELS, type GitLevel } from "../../src/shared/git-policy";

export function gitRestrictions(level: GitLevel): Record<string, string> {
  const vars: Record<string, string> = {};
  // A non-matching protocol allowlist also affects fetch/clone. Don't replace any repository hooks.
  if (["edit", "commit", "stop"].includes(level)) vars.GIT_ALLOW_PROTOCOL = "drift-disabled";
  if (level === "edit" || level === "stop") vars.GIT_COMMITTER_NAME = " ";
  return vars;
}

/** Task processes only. Never install into a repository, global PATH or a user's hooks. */
export function gitGuard(home: string, level: GitLevel, base: Record<string, string>, find: (name: string) => string | null) {
  const bins = Object.fromEntries(["git", "gh", "glab"].map(name => [name, find(name)]));
  // Self-contained classifier shared with the pre-tool and permission handlers.
  const source = `"use strict";
const classify = (${gitAction.toString()});
const bins = ${JSON.stringify(bins)};
const levels = ${JSON.stringify(GIT_LEVELS)};
const level = ${JSON.stringify(level)};
const [bin,...args] = process.argv.slice(2);
const env = process.env;
delete env.ELECTRON_RUN_AS_NODE;
const action = classify("shell", [bin,...args]);
const deny = action && (action === "protected" || levels.indexOf(action) > levels.indexOf(level));
function record(ok) {
  if (!action || !env.DRIFT_HOOK_PORT || !env.DRIFT_RUN_ID || !env.DRIFT_CARD_ID) return;
  const req = require("node:http").request({host:"127.0.0.1",port:Number(env.DRIFT_HOOK_PORT),method:"POST",
    path:"/hook/"+encodeURIComponent(env.DRIFT_CARD_ID)+"?run="+encodeURIComponent(env.DRIFT_RUN_ID),timeout:1000},
    res=>res.resume());
  req.on("timeout",()=>req.destroy()).on("error",()=>{});
  req.end(JSON.stringify({hook_event_name:"DriftGit",action,ok}));
}
if (deny) {
  console.error("Drift Git policy ("+level+") blocked "+action+". Stop here and report the remaining manual step.");
  record(false);
  process.exitCode = 77;
} else if (!Object.hasOwn(bins,bin) || !bins[bin]) {
  console.error("Program unavailable.");
  process.exitCode = 127;
} else {
  // Electron has no console to share, so Windows opens one for each program it starts. Nobody looks at it when the
  // output is captured; typed in a terminal it stays, because an editor or a password prompt may need it.
  const tty = require("node:tty");
  const windowsHide = !tty.isatty(1) && !tty.isatty(2);
  const result = require("node:child_process").spawnSync(bins[bin],args,{stdio:"inherit",env,windowsHide});
  process.exitCode = result.status ?? 1;
  if (result.status === 0 && !args.some(a=>a==="--dry-run" || a==="-n")) record(true);
}`;
  const key = createHash("sha256").update(source).update(process.execPath).digest("hex").slice(0, 20);
  const root = path.join(home, "git-guard", key);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(root, "guard.cjs"), source, { mode: 0o600 });
  const quoted = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  for (const name of Object.keys(bins)) {
    if (!bins[name]) continue;
    const file = path.join(root, name);
    if (process.platform === "win32") {
      writeFileSync(file + ".cmd", '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%DRIFT_GIT_NODE%" "%~dp0guard.cjs" ' + name + ' %*\r\n');
    }
    writeFileSync(file, '#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ' +
      quoted(process.execPath.replace(/\\/g, "/")) + ' "$(dirname "$0")/guard.cjs" ' + name + ' "$@"\n', { mode: 0o700 });
  }
  const search = [root, base.PATH || base.Path || process.env.PATH].join(path.delimiter);
  return { ...gitRestrictions(level), DRIFT_GIT_NODE: process.execPath, DRIFT_PATH_FIRST: root, PATH: search };
}
