import type { IpcMain } from "electron";
import { accessSync, constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  EXTERNAL, feedbackText, readExternalOff, type ToolPathResult,
  type AiTool, type ExternalId, type Feedback, type FeedbackApp, type FeedbackInput, type FeedbackState, type Health, type HealthItem,
} from "../../src/shared/support";
import { CLI_AGENTS, type TaskAgent } from "../../src/shared/task-core";
import type { TeamTask } from "../../src/shared/team-sync";
import type { Edition } from "../edition";
import type { TeamService } from "../team/service";
import { resolveWindowsCli } from "../agent-cli";
import { setCliPaths } from "../cli-paths";
import { answerOf, aiTools, loginOf, versionOf } from "./health";
import { createFeedback } from "./feedback";
import type { AppLog } from "./log";

/** First-run guide, state of this computer, outside connections and feedback. */

type Saved = { guide?: "open" | "done"; off?: ExternalId[]; paths?: Partial<Record<TaskAgent, string>> };
export type SupportState = {
  app: { name: string; version: string; custom: boolean; updates: Edition["updates"]["kind"] };
  /** The guide opens by itself: a new installation that has not been through it. */
  guide: boolean;
  /** Data of the original Drift on this computer that can be copied into this build. */
  canImport: boolean;
  external: Record<ExternalId, { on: boolean; locked: boolean }>;
};
export type FeedbackView = Feedback & { teamState?: TeamTask["status"] | "waiting" };

/** Stays behind on import: bound to the other app's encryption, its account, or only a cache of it. */
const NOT_IMPORTED = new Set(["secrets", "ssh-secrets", "team", "logs", "feedback", "support.json", "update-dismissed.json", "mobile"]);

export type SupportDeps = {
  dataDir: () => string;
  edition: Edition;
  originalDir: string | null;
  version: string;
  os: string;
  locale: () => string;
  log: AppLog;
  findTool: (agent: TaskAgent) => string | null;
  /** The user picks the program of an AI tool. */
  pickTool: () => Promise<string | null>;
  /** The PATH may have changed since the app started. */
  forgetPath: () => void;
  /** Tools or sign-ins may be others than before. */
  toolsChanged: () => void;
  env: () => NodeJS.ProcessEnv;
  secretsAvailable: () => Promise<boolean>;
  workFolder: () => string;
  team: TeamService;
  /** Counts only. */
  taskCounts: () => Record<string, number>;
  capture: () => Promise<Buffer | null>;
  savePath: (name: string) => Promise<string | null>;
  reveal: (file: string) => void;
  openLicenses: () => void;
  relaunch: () => void;
};

export function createSupport(deps: SupportDeps) {
  const file = (): string => path.join(deps.dataDir(), "support.json");
  const has = (name: string): boolean => existsSync(path.join(deps.dataDir(), name));
  // Asked once. Not the folder "tasks": the task service of this run is already up and made it. It writes its state later, so that one is from an earlier run.
  const fresh = !has("settings.json") && !has("board.json") && !has("tasks/state.json");
  let saved: Saved = {};
  try {
    saved = JSON.parse(readFileSync(file(), "utf8")) as Saved;
  } catch {
    // Not there yet.
  }
  const save = (change: Saved): void => {
    saved = { ...saved, ...change };
    mkdirSync(deps.dataDir(), { recursive: true });
    writeFileSync(file(), JSON.stringify(saved, null, 2), "utf8");
  };
  if (fresh && !saved.guide) save({ guide: "open" });

  const feedback = createFeedback(() => path.join(deps.dataDir(), "feedback"));
  const appInfo = (): FeedbackApp => ({ name: deps.edition.name, version: deps.version, os: deps.os, locale: deps.locale() });
  const words = (): { screen: string; app: string } => (deps.locale() === "ko" ? { screen: "화면", app: "앱" } : { screen: "Screen", app: "App" });
  const allowed = (id: ExternalId): boolean => !deps.edition.off.includes(id) && !readExternalOff(saved.off).includes(id);

  function state(): SupportState {
    return {
      app: { name: deps.edition.name, version: deps.version, custom: deps.edition.custom, updates: deps.edition.updates.kind },
      guide: saved.guide === "open",
      canImport: saved.guide === "open" && Boolean(deps.originalDir && existsSync(path.join(deps.originalDir, "board.json"))),
      external: Object.fromEntries(EXTERNAL.map((id) => [id, { on: allowed(id), locked: deps.edition.off.includes(id) }])) as SupportState["external"],
    };
  }

  setCliPaths(saved.paths ?? {});
  /** `again`: asked for by the user, who may just have installed something. */
  function tools(again = false): Promise<AiTool[]> {
    if (again && CLI_AGENTS.some((a) => !deps.findTool(a))) deps.forgetPath();
    if (again) deps.toolsChanged();
    return aiTools(deps.findTool, deps.env);
  }
  async function signedIn(agent: TaskAgent): Promise<boolean> {
    const cli = (CLI_AGENTS as readonly TaskAgent[]).includes(agent) ? deps.findTool(agent) : null;
    const yes = Boolean(cli) && (await loginOf(agent, cli!, deps.env())) === "in";
    if (yes) deps.toolsChanged();
    return yes;
  }

  /** A program the user names runs once, only to say its version. */
  async function setTool(agent: TaskAgent, clear: boolean): Promise<ToolPathResult> {
    if (!(CLI_AGENTS as readonly TaskAgent[]).includes(agent)) return { tools: await tools(), error: "bad_request" };
    const { [agent]: _old, ...rest } = saved.paths ?? {};
    if (clear) save({ paths: rest });
    else {
      const picked = await deps.pickTool();
      if (!picked) return { tools: await tools() };
      const file = process.platform === "win32" && /\.cmd$/i.test(picked) ? resolveWindowsCli([picked]) : picked;
      const r = file ? await answerOf(file, ["--version"], deps.env()) : null;
      if (r && r.code !== 0) return {
        tools: await tools(), error: "not_tool", issue: r.issue ?? "process", ...(r.code ? { exitCode: r.code } : {}),
      };
      if (!file || r?.code !== 0 || !versionOf(r.text)) return { tools: await tools(), error: "not_tool" };
      save({ paths: { ...rest, [agent]: file } });
    }
    setCliPaths(saved.paths ?? {});
    deps.toolsChanged();
    return { tools: await tools() };
  }

  async function health(): Promise<Health> {
    // The system may be asking the user about its key store right now: the rest does not wait for that.
    const secrets = Promise.race([deps.secretsAvailable(), new Promise<boolean>((r) => setTimeout(r, 4000, false).unref())]);
    const [found, git, safe] = await Promise.all([tools(), answerOf("git", ["--version"], deps.env(), 6000), secrets]);
    const folder = deps.workFolder();
    const writable = ((): boolean => {
      try {
        accessSync(existsSync(folder) ? folder : path.dirname(folder), constants.W_OK);
        return true;
      } catch {
        return false;
      }
    })();
    const t = deps.team.view();
    const items: HealthItem[] = [
      { id: "folder", ok: writable, detail: folder },
      { id: "secrets", ok: safe, detail: "" },
      { id: "git", ok: git.code === 0, detail: /\d+(\.\d+)+/.exec(git.text)?.[0] ?? "" },
      { id: "team", ok: t.link.state === "online" || !t.server, detail: t.server ? t.link.state : "not set up" },
      { id: "updates", ok: true, detail: allowed("updates") ? deps.edition.updates.kind : "off" },
    ];
    return { tools: found, items };
  }

  async function diagnostics(): Promise<string> {
    const h = await health();
    const a = appInfo();
    return [
      `${a.name} ${a.version}${deps.edition.custom ? "" : " (original build)"}`,
      `${a.os} · Electron ${process.versions.electron ?? "-"} · ${a.locale}`,
      "",
      ...h.tools.map((t) => `${t.agent}: ${t.installed ? `${t.version || "?"}, sign-in ${t.login}` : t.blocked ? "cannot be started" : "not installed"}`),
      // Folder names can say a lot; whether it works is what matters here.
      ...h.items.map((i) => `${i.id}: ${i.ok ? "ok" : "problem"}${i.id === "folder" ? "" : ` ${i.detail}`}`),
      `tasks: ${Object.entries(deps.taskCounts()).map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`,
      "",
      "--- app.log",
      deps.log.tail(),
    ].join("\n");
  }

  function list(): FeedbackView[] {
    const spaces = deps.team.view().workspaces;
    return feedback.list().map((f) => {
      if (!f.team) return f;
      const task = spaces.find((s) => s.id === f.team!.workspaceId)?.tasks.find((x) => x.id === f.team!.taskId);
      return { ...f, teamState: !task ? "waiting" : task.number === 0 ? "waiting" : task.status };
    });
  }

  function sendToTeam(id: string, to: { workspaceId: string; projectId: string | null }): { ok: true } | { error: string } {
    const f = feedback.get(id);
    if (!f || f.team) return { error: "bad_request" };
    const taskId = randomUUID();
    const label = deps.locale() === "ko" ? { bug: "버그", idea: "제안", question: "질문" }[f.kind] : { bug: "Bug", idea: "Idea", question: "Question" }[f.kind];
    const made = deps.team.change({ workspaceId: to.workspaceId, kind: "task", body: { id: taskId, title: `[${label}] ${f.title}`.slice(0, 200), body: feedbackText(f, words()), projectId: to.projectId } });
    if ("error" in made) return { error: made.error };
    if (f.files.length) {
      const sent = deps.team.change({ workspaceId: to.workspaceId, kind: "result", taskId, text: deps.locale() === "ko" ? "첨부 파일" : "Attached files", files: feedback.paths(f), agent: null });
      if ("error" in sent) return { error: sent.error };
    }
    feedback.update(id, { team: { workspaceId: to.workspaceId, taskId } });
    return { ok: true };
  }

  function importOriginal(): { ok: true } | { error: string } {
    const from = deps.originalDir;
    if (!state().canImport || !from) return { error: "not_found" };
    try {
      mkdirSync(deps.dataDir(), { recursive: true });
      for (const name of readdirSync(from)) if (!NOT_IMPORTED.has(name)) cpSync(path.join(from, name), path.join(deps.dataDir(), name), { recursive: true, force: true });
    } catch (err) {
      deps.log.add("import", err);
      return { error: "copy_failed" };
    }
    save({ guide: "open" });
    // The window would write its own, empty board over what was just copied.
    deps.relaunch();
    return { ok: true };
  }

  return {
    allowed,
    registerIpc(ipc: IpcMain): void {
      ipc.handle("support:state", state);
      ipc.handle("support:guide-done", () => { save({ guide: "done" }); });
      ipc.handle("support:import", importOriginal);
      ipc.handle("support:external", (_e, p: { id: ExternalId; on: boolean }) => {
        if (EXTERNAL.includes(p?.id)) save({ off: EXTERNAL.filter((x) => (x === p.id ? p.on !== true : readExternalOff(saved.off).includes(x))) });
        return state();
      });
      ipc.handle("support:tools", (_e, again?: boolean) => tools(again === true));
      ipc.handle("support:signed-in", (_e, agent: TaskAgent) => signedIn(agent));
      ipc.handle("support:tool-path", (_e, p: { agent: TaskAgent; clear?: boolean }) => setTool(p?.agent, p?.clear === true));
      ipc.handle("support:health", health);
      ipc.handle("support:diagnostics", diagnostics);
      ipc.handle("support:capture", async () => (await deps.capture())?.toString("base64") ?? null);
      ipc.handle("support:feedback", list);
      ipc.handle("support:feedback-add", async (_e, p: { input: FeedbackInput; screenshot?: string; diagnostics?: string }) =>
        // Attached is what the user saw before sending, not a fresh copy.
        feedback.add(p?.input, appInfo(), { screenshot: p.screenshot ? Buffer.from(p.screenshot, "base64") : null, diagnostics: p.diagnostics })
      );
      ipc.handle("support:feedback-state", (_e, p: { id: string; state: FeedbackState }) => { feedback.update(String(p?.id), { state: p.state }); return list(); });
      ipc.handle("support:feedback-remove", (_e, id: string) => { feedback.remove(String(id)); return list(); });
      ipc.handle("support:feedback-team", (_e, p: { id: string; workspaceId: string; projectId: string | null }) =>
        sendToTeam(String(p?.id), { workspaceId: String(p?.workspaceId), projectId: p?.projectId ? String(p.projectId) : null })
      );
      ipc.handle("support:feedback-files", (_e, id: string) => { const f = feedback.get(String(id)); return f ? feedback.paths(f) : []; });
      ipc.handle("support:feedback-export", async (_e, id: string) => {
        const f = feedback.get(String(id));
        const to = f && (await deps.savePath(`drift-feedback-${new Date(f.at).toISOString().slice(0, 10)}.zip`));
        if (!f || !to) return false;
        await writeFile(to, feedback.zip(f, words()));
        deps.reveal(to);
        return true;
      });
      ipc.handle("support:licenses", () => deps.openLicenses());
      // Errors of the window; what it was working on is not part of them.
      ipc.on("support:error", (_e, text: unknown) => deps.log.add("window", String(text).slice(0, 2000)));
    },
  };
}
export type Support = ReturnType<typeof createSupport>;
