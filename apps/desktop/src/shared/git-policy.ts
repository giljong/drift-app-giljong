/** Ordered maximum operations. "stop" is the fail-closed option for untrusted runtimes. */
export const GIT_LEVELS = ["stop", "edit", "commit", "push", "request", "merge"] as const;
export type GitLevel = typeof GIT_LEVELS[number];
export type GitAction = "commit" | "push" | "request" | "merge" | "protected";
export const gitLevel = (v: unknown, fallback: GitLevel = "commit"): GitLevel => GIT_LEVELS.find(x => x === v) ?? fallback;
export function capGit(parent: GitLevel, wanted?: GitLevel): GitLevel {
  return GIT_LEVELS[Math.min(GIT_LEVELS.indexOf(parent), GIT_LEVELS.indexOf(gitLevel(wanted, parent)))]!;
}
export const looserGit = (a: GitLevel, b: GitLevel): boolean => GIT_LEVELS.indexOf(a) > GIT_LEVELS.indexOf(b);
/** Said to the AI. */
export const gitRule = (level: GitLevel, changed = false): string =>
  `${changed ? "The user changed how far you may go with Git in this task. This is a limit, not a request. " : ""}Drift Git maximum: ${level} (edit < commit < push < request < merge). Never force push or change protection. If blocked, do not retry; complete the allowed scope and report remaining manual steps.`;
export function gitDenied(level: GitLevel, action: GitAction): boolean {
  return action === "protected" || GIT_LEVELS.indexOf(action) > GIT_LEVELS.indexOf(level);
}

/** Classify the full input before display truncation. No command or credential goes into policy history. */
export function gitAction(tool: string, input: unknown): GitAction | undefined {
  const obj = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const name = tool.toLowerCase();
  const hosted = /github|gitlab|gitea|bitbucket/.test(name);
  const raw = typeof input === "string" || Array.isArray(input) ? input : obj.command ?? obj.cmd ?? obj.script ?? obj.argv ?? obj.input;
  // For the process wrapper the OS has already separated arguments. Never interpret a commit message as a command.
  if (Array.isArray(input) && input[0] === "git") {
    let i = 1, hooksOverride = false;
    for (; i < input.length && input[i].startsWith("-"); i++) {
      if (input[i] === "-c" || /^--config-env|^-c.+/.test(input[i])) {
        const value = input[i] === "-c" ? input[++i] : input[i];
        if (/alias\.|receivepack/i.test(value)) return "protected";
        if (/hooksPath/i.test(value)) hooksOverride = true;
      } else if (["-C", "--git-dir", "--work-tree", "--namespace"].includes(input[i])) i++;
    }
    const sub = input[i];
    const args = input.slice(i + 1);
    if (sub === "remote" && ["get-url", "-v", "--verbose"].includes(args[0])) return;
    if (["status", "log", "diff", "show", "rev-parse", "ls-files", "grep", "blame"].includes(sub)) return;
    if (hooksOverride) return "protected";
    if (["push", "send-pack", "receive-pack", "dcommit"].includes(sub))
      return args.some((v: string) => /^(?:\+|:|-[a-z]*d|--(?:delete|prune|force|mirror|no-verify|receive-pack)|-[a-z]*f)/.test(v)) ? "protected" : "push";
    if (["commit", "commit-tree", "merge", "rebase", "revert", "am", "cherry-pick", "update-ref", "fast-import"].includes(sub))
      return args.includes("--no-verify") ? "protected" : "commit";
    if (sub === "add") return;
  }
  if (!hosted && raw === undefined && !/git|push|merge|shell|bash|command|execute/.test(name)) return;
  const text = (name + " " + (Array.isArray(raw) ? raw.join(" ") : typeof raw === "string" ? raw : JSON.stringify(input)))
    .toLowerCase().replace(/\\\r?\n|[\x22\x27\x60^]/g, "").replace(/\\+/g, "/").replace(/\s+/g, " ")
    // A URL query can precede a separate push. Remove only the query flag.
    .replace(/\bremote get-url (?:--all )?--push\b/g, "remote get-url");
  const git = /(?:^|[\s/&|;($])git(?:\.exe)?\s/.test(text);
  const cli = /(?:^|[\s/&|;($])(?:gh|glab)(?:\.exe)?\s/.test(text);
  const api = hosted || /\b(?:api\.github\.com|github\.com\/[^ ]*\/git-receive-pack|api\/v[34]\/projects|\/repos\/|graphql)\b/.test(text) || (cli && /\bapi\b/.test(text));
  if (cli && /\b(?:pr|mr)\b.*\s(?:--delete-branch|--remove-source-branch|-d)(?=\s|=|$)/.test(text)) return "protected";
  if ((git && /\bpush\b.*\s(?:--delete|--prune|-d|:\S+)/.test(text)) ||
      (cli && /\b(?:repo delete|release (?:create|delete|upload)|workflow run|api graphql)\b/.test(text)) ||
      (api && /\bforce\s*[:=]\s*true/.test(text))) return "protected";
  if ((git || cli || api) && /(?:\s(?:--force(?:-\S+)?|--mirror)(?:\s|$)|\s\+refs\/|\s\+\w+:\S+|branch[_/-]?protection|protected_branches|--admin\b|--no-verify\b|hooksPath\s*=|alias\.\w+\s*=|(?:^| )(?:gh|glab) alias set )/i.test(text)) return "protected";
  if (git && /\bpush\b.*\s-[a-z]*f\b/.test(text)) return "protected";
  if (git && /\b(?:push|send-pack|receive-pack|dcommit|gh|pr create|mr create)\b/.test(text) && /\bpush\b.*\s\+\S+/.test(text)) return "protected";
  if ((cli || api || /git[_-]/.test(name)) && /(?:\b(?:pr|mr) merge\b|merge[_-]?(?:pull|merge|branch)|\/merge\b|auto[_-]?merge|mergepullrequest|accept_merge_request)/.test(text)) return "merge";
  if ((cli || api) && /(?:\b(?:pr|mr) (?:update-branch|update|close|reopen|rebase|lock|unlock|comment|note|revoke|create|new|edit|ready|review|approve)\b|create[_-]?(?:pull|merge)|\/(?:pulls|merge_requests)\b.*\bpost\b|\bpost\b.*\/(?:pulls|merge_requests)\b)/.test(text)) return "request";
  const read = hosted ? /(?:__|^)(?:get|list|search|read|fetch|compare)_/.test(name) :
    !/(?:\b(?:post|put|patch|delete|mutation)\b|\s(?:-f|-d|--(?:field|raw-field|input|data\S*))(?:\s|=))/.test(text) &&
    (cli || /\s(?:-x|--method)[ =]+(?:get|head)\b/.test(text));
  if (api && !read) {
    if (/push_files|create_or_update_file|create_branch|create_commit/.test(name)) return "push";
    return "protected"; // Unknown hosted mutations require an explicit manual path.
  }
  if ((git && /\b(?:push|send-pack|receive-pack|dcommit|publish)\b/.test(text)) ||
      (cli && /\b(?:repo (?:sync|create|fork)|release create)\b/.test(text)) ||
      /\bgit-receive-pack\b|git[_-]push\b/.test(text)) return "push";
  if ((git && /\b(?:commit(?:-tree)?|merge|cherry-pick|rebase|revert|am|update-ref|tag|fast-import)\b/.test(text)) || /git[_-]commit\b/.test(name)) return "commit";
}

export function gitMessage(level: GitLevel, action: GitAction): string {
  return "Drift Git policy (" + level + ") blocked " + action + ". Do not retry or use another route. Finish allowed work and report the remaining manual step.";
}
