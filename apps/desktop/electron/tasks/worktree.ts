/** Which of a repository's worktrees is the one that Drift made for a task. */
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { gitOut } from "../git-worker";

/** Lies with git's own data about the worktree: it moves and goes with it, and is in nobody's way. */
const MARK = "drift-task";

const dataOf = async (cwd: string): Promise<string> => (await gitOut(cwd, ["rev-parse", "--absolute-git-dir"]))?.trim() ?? "";

export async function markWorktree(cwd: string, branch: string): Promise<void> {
  const data = await dataOf(cwd);
  if (data) await writeFile(path.join(data, MARK), branch).catch(() => undefined);
}

/** Folders of earlier versions have no mark: those are known by the branch they are on. */
export async function isOwnWorktree(cwd: string, branch: string, repo?: string): Promise<boolean> {
  if ((await lstat(cwd).catch(() => null))?.isDirectory() !== true) return false;
  // Asked in a plain folder, git answers for the one around it.
  if ((await gitOut(cwd, ["rev-parse", "--show-prefix"]))?.trim() !== "") return false;
  const data = await dataOf(cwd);
  if (!data) return false;
  // The same branch name in another repository is another folder.
  const common = async (dir: string): Promise<string> => (await gitOut(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))?.trim() ?? "";
  if (repo && (await common(repo)) !== (await common(cwd))) return false;
  const mark = await readFile(path.join(data, MARK), "utf8").catch(() => "");
  return (mark || (await gitOut(cwd, ["branch", "--show-current"]))?.trim()) === branch;
}

/** The folder a repository was first made in, for one of its other worktrees; null for anything else. */
export async function mainWorktree(dir: string): Promise<string | null> {
  const out = await gitOut(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"]);
  const [top = "", own = "", common = ""] = (out ?? "").trim().split(/\r?\n/);
  // A bare repository has no folder of its own to belong to.
  if (!top || own === common || path.basename(common) !== ".git") return null;
  // A folder within the worktree is the same folder within the main one.
  const real = await realpath(dir).catch(() => dir);
  const inner = path.relative(await realpath(top).catch(() => top), real);
  return path.join(path.dirname(common), inner.startsWith("..") ? "" : inner);
}
